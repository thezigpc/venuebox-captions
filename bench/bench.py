"""Step 1 benchmark: on-box speech-to-text candidates for Venuebox Captions.

Run inside a throwaway container (see bench/README.md). Inputs: a folder of per-utterance
16 kHz mono WAVs (00.wav, 01.wav, ...) and script.txt (one reference line per WAV).
Prints a JSON line per candidate and a summary table. Never writes transcripts to disk
unless --show is given (then they go to stdout only).

Delay model (what a guest sees): the app ends an utterance after ENDPOINT_S of silence,
then transcribes it. delay = ENDPOINT_S + compute time for that utterance. Long speech is
cut every MAX_SEG_S, so compute is measured per real utterance here.
"""
from __future__ import annotations

import argparse, glob, json, os, re, resource, sys, time, wave
import numpy as np

ENDPOINT_S = 0.5
SR = 16000

# ---------------------------------------------------------------- text normalising
ONES = {"zero": 0, "oh": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7,
        "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14,
        "fifteen": 15, "sixteen": 16, "seventeen": 17, "eighteen": 18, "nineteen": 19}
TENS = {"twenty": 20, "thirty": 30, "forty": 40, "fourty": 40, "fifty": 50, "sixty": 60, "seventy": 70}
LETTER_WORDS = {"oh": "o", "be": "b", "bee": "b", "eye": "i", "aye": "i", "en": "n", "gee": "g", "jee": "g", "owe": "o"}
RANGES = {"b": (1, 15), "i": (16, 30), "n": (31, 45), "g": (46, 60), "o": (61, 75)}


def words_to_digits(tokens: list[str]) -> list[str]:
    out, i = [], 0
    while i < len(tokens):
        t = tokens[i]
        if t in TENS:
            v = TENS[t]
            if i + 1 < len(tokens) and tokens[i + 1] in ONES and 0 < ONES[tokens[i + 1]] < 10:
                v += ONES[tokens[i + 1]]; i += 1
            out.append(str(v))
        elif t in ONES and t != "oh":
            out.append(str(ONES[t]))
        else:
            out.append(t)
        i += 1
    return out


def norm(text: str) -> list[str]:
    t = text.lower().replace("-", " ")
    t = re.sub(r"\b([bingo])(\d{1,2})\b", r"\1 \2", t)  # b12 -> b 12
    t = re.sub(r"[^a-z0-9' ]", " ", t)
    return words_to_digits(t.split())


def calls(tokens: list[str]) -> list[str]:
    """Bingo calls in order: a column letter (or a word heard for it) followed by a number.
    Written as heard, e.g. "B-12"; a letter that doesn't fit the number stays wrong."""
    found = []
    for i in range(1, len(tokens)):
        if tokens[i].isdigit():
            prev = LETTER_WORDS.get(tokens[i - 1], tokens[i - 1])
            if prev in RANGES:
                found.append(f"{prev.upper()}-{int(tokens[i])}")
    return found


def edits(a: list[str], b: list[str]) -> int:
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        p, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (a[i - 1] != b[j - 1]))
    return d[len(b)]


# ---------------------------------------------------------------- audio
def load(path: str) -> np.ndarray:
    with wave.open(path) as w:
        assert w.getframerate() == SR and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768


def bar_noise(n: int, seed: int) -> np.ndarray:
    """Pink-ish noise plus slow 'crowd' amplitude wobble: a stand-in for room bleed."""
    rng = np.random.default_rng(seed)
    white = rng.standard_normal(n).astype(np.float32)
    pink = np.cumsum(white); pink -= np.convolve(pink, np.ones(400) / 400, "same")
    wob = 0.6 + 0.4 * np.sin(np.linspace(0, 40 * np.pi, n)) ** 2
    x = (pink / (np.std(pink) + 1e-9)) * wob
    return x.astype(np.float32)


def with_noise(x: np.ndarray, snr_db: float, seed: int) -> np.ndarray:
    nz = bar_noise(len(x), seed)
    ps = np.mean(x[np.abs(x) > 0.01] ** 2) if np.any(np.abs(x) > 0.01) else 1e-6
    nz *= np.sqrt(ps / (10 ** (snr_db / 10)))
    return np.clip(x + nz, -1, 1).astype(np.float32)


# ---------------------------------------------------------------- candidates
PROMPT = "Bingo night. Calls like B-12, I-19, N-34, G-55, O-71. Blackout."


def make(name: str, threads: int, prompt: bool):
    if name.startswith("fw-"):
        from faster_whisper import WhisperModel
        size = name[3:]
        m = WhisperModel(size, device="cpu", compute_type="int8", cpu_threads=threads)
        def run(x):
            segs, _ = m.transcribe(x, language="en", beam_size=1, vad_filter=False, without_timestamps=True,
                                   condition_on_previous_text=False, initial_prompt=PROMPT if prompt else None)
            return " ".join(s.text.strip() for s in segs)
        return run
    if name.startswith("wcpp-"):
        from pywhispercpp.model import Model
        m = Model(name[5:], n_threads=threads, print_realtime=False, print_progress=False)
        def run(x):
            kw = {"initial_prompt": PROMPT} if prompt else {}
            return " ".join(s.text.strip() for s in m.transcribe(x, **kw))
        return run
    if name.startswith("moon-"):
        import moonshine_onnx as mo
        model = mo.MoonshineOnnxModel(model_name=f"moonshine/{name[5:]}")
        tok = mo.load_tokenizer()
        def run(x):
            return tok.decode_batch(model.generate(x[None, :]))[0]
        return run
    raise SystemExit(f"unknown candidate {name}")


def cpu_s() -> float:
    r = resource.getrusage(resource.RUSAGE_SELF)
    return r.ru_utime + r.ru_stime


def bench(name, utts, refs, threads, prompt, show):
    t0 = time.time(); run = make(name, threads, prompt); load_s = time.time() - t0
    run(np.zeros(SR, np.float32))  # warm-up
    delays, hyp_all, ref_all, wrong_lines = [], [], [], []
    c0, w0, audio_s = cpu_s(), time.time(), 0.0
    for x, ref in zip(utts, refs):
        t = time.time(); hyp = run(x); comp = time.time() - t
        delays.append(ENDPOINT_S + comp); audio_s += len(x) / SR
        h, r = norm(hyp), norm(ref); hyp_all.append(h); ref_all.append(r)
        if show:
            print(f"  [{comp:4.2f}s] {hyp}", file=sys.stderr)
        if calls(h) != calls(r):
            wrong_lines.append({"ref": calls(r), "got": calls(h)})
    wall = time.time() - w0; cpu = cpu_s() - c0
    ref_words = sum(len(r) for r in ref_all)
    errs = sum(edits(r, h) for r, h in zip(ref_all, hyp_all))
    ref_calls = sum(len(calls(r)) for r in ref_all)
    bad_calls = sum(max(len(calls(r)), len(calls(h))) - sum(1 for a, b in zip(calls(r), calls(h)) if a == b)
                    for r, h in zip(ref_all, hyp_all))
    d = sorted(delays)
    return {"model": name, "prompt": prompt, "threads": threads, "load_s": round(load_s, 1),
            "delay_median_s": round(d[len(d) // 2], 2), "delay_p90_s": round(d[int(len(d) * 0.9)], 2),
            "delay_max_s": round(d[-1], 2), "rtf": round(wall / audio_s, 3),
            "cpu_cores_while_busy": round(cpu / wall, 2),
            "cpu_cores_avg_realtime": round(cpu / audio_s, 2),
            "wer_pct": round(100 * errs / ref_words, 1), "calls": ref_calls, "calls_wrong": bad_calls,
            "rss_mb": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024,
            "wrong": wrong_lines[:6]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True); ap.add_argument("--model", required=True)
    ap.add_argument("--threads", type=int, default=3); ap.add_argument("--snr", type=float, default=None)
    ap.add_argument("--prompt", action="store_true"); ap.add_argument("--show", action="store_true")
    a = ap.parse_args()
    refs = [l.strip() for l in open(os.path.join(a.dir, "script.txt"), encoding="utf-8") if l.strip()]
    utts = [load(p) for p in sorted(glob.glob(os.path.join(a.dir, "[0-9][0-9].wav")))]
    assert len(utts) == len(refs), (len(utts), len(refs))
    # pad each utterance with 200 ms of silence either side, as an endpointer would hand it over
    pad = np.zeros(int(0.2 * SR), np.float32)
    utts = [np.concatenate([pad, u, pad]) for u in utts]
    if a.snr is not None:
        utts = [with_noise(u, a.snr, i) for i, u in enumerate(utts)]
    r = bench(a.model, utts, refs, a.threads, a.prompt, a.show)
    r["snr_db"] = a.snr
    print(json.dumps(r))


if __name__ == "__main__":
    main()
