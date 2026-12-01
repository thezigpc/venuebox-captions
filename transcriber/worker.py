"""Venuebox Captions transcriber: audio in, text out.

A standalone process, so the same part runs on the main box (spawned by the app) or on a
child box at the PA later. It never writes audio or text anywhere but stdout, and never
logs what was said: stderr only gets state ("model loaded", errors without text).

stdin, framed: 1 byte type + 4 bytes little-endian length + payload
  A  audio: signed 16-bit little-endian mono PCM at 16 kHz
  C  config: JSON {"prompt": str, "endpointMs": int, "partials": bool}
  E  end: finish the current utterance, then exit
stdout, one JSON object per line:
  {"type":"ready","engine":..,"model":..,"loadMs":..}
  {"type":"partial","id":"u12","text":".."}           while she's still talking
  {"type":"final","id":"u12","text":"..","computeMs":..,"delayMs":..,"audioS":..}
      (audioS: where the line ended in the stream, for measuring lag)
  {"type":"level","db":-23.5,"speech":true}            about 5 a second, for the meter
  {"type":"error","message":".."}

Engines (--engine): "faster-whisper" (default; --model is a CTranslate2 model folder or a
name such as base.en), "echo" (no model: says how long each utterance was; for tests).
"""
from __future__ import annotations

import argparse, json, math, os, queue, struct, sys, threading, time

SR = 16000
FRAME = 320  # 20 ms

try:
    import numpy as np
except ImportError:  # echo engine in tests can run without numpy
    np = None


def out(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def note(msg: str) -> None:
    sys.stderr.write(f"transcriber: {msg}\n")
    sys.stderr.flush()


# ---------------------------------------------------------------- engines
class Echo:
    name, model = "echo", "none"

    def transcribe(self, pcm: bytes, prompt: str) -> str:
        return f"Speech for {len(pcm) / 2 / SR:.1f} seconds."


class FasterWhisper:
    name = "faster-whisper"

    def __init__(self, model: str, threads: int):
        from faster_whisper import WhisperModel
        self.model = os.path.basename(model.rstrip("/")) or model
        self.m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=threads,
                              download_root=os.environ.get("MODEL_CACHE") or None)
        try:
            from faster_whisper.vad import VadOptions, get_speech_timestamps
            self._vad = (VadOptions, get_speech_timestamps)
        except Exception:  # older faster-whisper: skip the silence check
            self._vad = None

    def has_speech(self, x) -> bool:
        if not self._vad:
            return True
        opts, find = self._vad
        try:
            return bool(find(x, opts(min_silence_duration_ms=300, speech_pad_ms=100)))
        except Exception:
            return True

    def transcribe(self, pcm: bytes, prompt: str) -> str:
        x = np.frombuffer(pcm, np.int16).astype(np.float32) / 32768.0
        if not self.has_speech(x):  # whisper invents "Thank you." on noise; don't ask it
            return ""
        # Live captions: one greedy pass. Whisper's default temperature fallback re-decodes a
        # doubtful line up to 5 more times (seconds of lag), and on noise it can run on for
        # hundreds of tokens, so cap tokens by the line's length (speech is ~4 tokens/s).
        secs = len(x) / SR
        segs, _ = self.m.transcribe(x, language="en", beam_size=1, without_timestamps=True,
                                    condition_on_previous_text=False, vad_filter=False,
                                    temperature=0.0, max_new_tokens=min(200, int(secs * 8) + 16),
                                    initial_prompt=prompt or None)
        return " ".join(s.text.strip() for s in segs).strip()


# ---------------------------------------------------------------- endpointing
class Endpointer:
    """Energy-based: speech is louder than the room's floor. Tuned for a mixer feed
    (pre-fader aux, mics only), which is far cleaner than a room mic."""

    def __init__(self, endpoint_ms: int):
        self.endpoint_frames = max(5, endpoint_ms // 20)
        self.floor = -60.0
        self.in_speech = False
        self.loud_run = 0
        self.quiet_run = 0

    def push(self, frame: bytes) -> tuple[float, str | None]:
        """Returns (dBFS, event) where event is "start", "end" or None."""
        n = len(frame) // 2
        if n == 0:
            return -96.0, None
        s = struct.unpack(f"<{n}h", frame) if np is None else np.frombuffer(frame, np.int16)
        if np is None:
            rms = math.sqrt(sum(v * v for v in s) / n)
        else:
            rms = float(np.sqrt(np.mean(s.astype(np.float32) ** 2)))
        db = 20 * math.log10(max(rms, 1.0) / 32768.0)
        # The floor follows quiet quickly and loud slowly (0.5 dB a second).
        self.floor = db if db < self.floor else min(self.floor + 0.01, db)
        loud = db > max(self.floor + 10, -50)
        ev = None
        if loud:
            self.loud_run += 1; self.quiet_run = 0
            if not self.in_speech and self.loud_run >= 3:
                self.in_speech = True; ev = "start"
        else:
            self.loud_run = 0; self.quiet_run += 1
            if self.in_speech and self.quiet_run >= self.endpoint_frames:
                self.in_speech = False; ev = "end"
        return db, ev


# ---------------------------------------------------------------- the loop
class Worker:
    PREROLL = 15        # frames (300 ms) kept from before speech starts
    MAX_FRAMES = 500    # 10 s: cut long speech so captions keep coming
    PARTIAL_EVERY = 0.8  # s

    def __init__(self, engine, cfg: dict):
        self.engine = engine
        self.cfg = {"prompt": "", "endpointMs": 500, "partials": True, **cfg}
        self.ep = Endpointer(self.cfg["endpointMs"])
        self.jobs: queue.Queue = queue.Queue()
        self.pre: list[bytes] = []
        self.utt: list[bytes] | None = None
        self.n = 0
        self.uid = ""
        self.last_partial = 0.0
        self.busy = threading.Event()
        self.level_at = 0.0
        self.pending = b""
        self.frames = 0  # audio clock: frames seen since the start
        self.thread = threading.Thread(target=self.run_jobs, daemon=True)
        self.thread.start()

    def configure(self, cfg: dict) -> None:
        self.cfg.update({k: v for k, v in cfg.items() if k in ("prompt", "endpointMs", "partials")})
        self.ep.endpoint_frames = max(5, int(self.cfg["endpointMs"]) // 20)

    def run_jobs(self) -> None:
        while True:
            job = self.jobs.get()
            if job is None:
                return
            kind, uid, pcm, ended_at, audio_s = job
            if kind == "partial" and self.jobs.qsize() > 0:
                continue  # a newer job is waiting: this partial is stale
            self.busy.set()
            t = time.time()
            try:
                text = self.engine.transcribe(pcm, self.cfg["prompt"])
            except Exception as e:  # never include the audio or text
                out({"type": "error", "message": f"The speech model failed: {type(e).__name__}."})
                text = ""
            finally:
                self.busy.clear()
            done = time.time()
            if kind == "final":
                out({"type": "final", "id": uid, "text": text, "computeMs": round((done - t) * 1000),
                     "delayMs": round((done - ended_at) * 1000) + int(self.cfg["endpointMs"]),
                     "audioS": round(audio_s, 2)})
            elif text:
                out({"type": "partial", "id": uid, "text": text})

    def finish(self, cut_frames: int | None = None) -> None:
        if self.utt is None:
            return
        frames = self.utt if cut_frames is None else self.utt[:cut_frames]
        self.jobs.put(("final", self.uid, b"".join(frames), time.time(), self.frames * 0.02))
        rest = [] if cut_frames is None else self.utt[cut_frames:]
        if cut_frames is None:
            self.utt = None
        else:  # long speech: carry on as a new utterance
            self.n += 1; self.uid = f"u{self.n}"; self.utt = rest; self.last_partial = time.time()

    def frame(self, f: bytes) -> None:
        self.frames += 1
        db, ev = self.ep.push(f)
        now = time.time()
        if now - self.level_at >= 0.2:
            self.level_at = now
            out({"type": "level", "db": round(db, 1), "speech": self.ep.in_speech})
        if ev == "start":
            self.n += 1; self.uid = f"u{self.n}"
            self.utt = self.pre + [f]; self.pre = []; self.last_partial = now
            return
        if self.utt is None:
            self.pre.append(f)
            if len(self.pre) > self.PREROLL:
                self.pre.pop(0)
            return
        self.utt.append(f)
        if ev == "end":
            # keep 200 ms of the silence, drop the rest
            drop = max(0, self.ep.endpoint_frames - 10)
            if drop:
                del self.utt[-drop:]
            self.finish()
            return
        if len(self.utt) >= self.MAX_FRAMES:
            self.finish(cut_frames=len(self.utt) - 25)  # keep the last 0.5 s for the next part
            return
        if (self.cfg["partials"] and now - self.last_partial >= self.PARTIAL_EVERY
                and len(self.utt) >= 40 and not self.busy.is_set() and self.jobs.empty()):
            self.last_partial = now
            self.jobs.put(("partial", self.uid, b"".join(self.utt), now, self.frames * 0.02))

    def audio(self, data: bytes) -> None:
        data = self.pending + data
        whole = len(data) - len(data) % (FRAME * 2)
        for i in range(0, whole, FRAME * 2):
            self.frame(data[i:i + FRAME * 2])
        self.pending = data[whole:]

    def end(self) -> None:
        self.finish()
        self.jobs.put(None)


def read_exact(stream, n: int) -> bytes | None:
    buf = b""
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            return None
        buf += chunk
    return buf


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine", default=os.environ.get("CAPTIONS_ENGINE", "faster-whisper"))
    ap.add_argument("--model", default=os.environ.get("CAPTIONS_MODEL", "base.en"))
    ap.add_argument("--threads", type=int, default=int(os.environ.get("CAPTIONS_THREADS", "3")))
    a = ap.parse_args()
    t = time.time()
    try:
        engine = Echo() if a.engine == "echo" else FasterWhisper(a.model, a.threads)
    except Exception as e:
        out({"type": "error", "message": f"The speech model didn't load: {type(e).__name__}: {e}"})
        sys.exit(2)
    note(f"{engine.name} {engine.model} loaded")
    out({"type": "ready", "engine": engine.name, "model": engine.model, "loadMs": round((time.time() - t) * 1000)})
    w = Worker(engine, {})
    stdin = sys.stdin.buffer
    while True:
        head = read_exact(stdin, 5)
        if head is None:
            break
        kind, length = head[:1], struct.unpack("<I", head[1:])[0]
        if length > 4_000_000:
            out({"type": "error", "message": "Bad frame from the app."}); break
        body = read_exact(stdin, length) if length else b""
        if body is None:
            break
        if kind == b"A":
            w.audio(body)
        elif kind == b"C":
            try:
                w.configure(json.loads(body))
            except ValueError:
                out({"type": "error", "message": "Bad settings from the app."})
        elif kind == b"E":
            break
    w.end()
    w.thread.join(timeout=60)  # let the last final come out


if __name__ == "__main__":
    main()
