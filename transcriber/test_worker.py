"""Tests for worker.py with the echo engine (no model, no numpy needed).
Run: python -m unittest transcriber/test_worker.py
"""
import json, math, os, struct, subprocess, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SR = 16000


def tone(seconds: float, amp: float) -> bytes:
    n = int(seconds * SR)
    return struct.pack(f"<{n}h", *(int(amp * 32767 * math.sin(2 * math.pi * 220 * i / SR)) for i in range(n)))


def noise_floor(seconds: float) -> bytes:
    n = int(seconds * SR)
    return struct.pack(f"<{n}h", *((i * 7919) % 41 - 20 for i in range(n)))  # about -64 dBFS


def frame(kind: bytes, body: bytes) -> bytes:
    return kind + struct.pack("<I", len(body)) + body


def run(chunks: list, extra=()) -> list:
    p = subprocess.run([sys.executable, os.path.join(HERE, "worker.py"), "--engine", "echo", *extra],
                       input=b"".join(chunks), capture_output=True, timeout=60)
    assert p.returncode == 0, p.stderr.decode()
    return [json.loads(l) for l in p.stdout.decode().splitlines() if l.strip()]


class WorkerTest(unittest.TestCase):
    def test_two_utterances_two_finals(self):
        audio = noise_floor(1) + tone(1.5, 0.3) + noise_floor(1) + tone(2.0, 0.3) + noise_floor(1)
        msgs = run([frame(b"A", audio[i:i + 3200]) for i in range(0, len(audio), 3200)])
        self.assertEqual(msgs[0]["type"], "ready")
        finals = [m for m in msgs if m["type"] == "final"]
        self.assertEqual([f["id"] for f in finals], ["u1", "u2"])
        # echo says how long each utterance was: speech + 300 ms preroll + 200 ms tail
        secs = [float(f["text"].split()[2]) for f in finals]
        self.assertAlmostEqual(secs[0], 2.0, delta=0.3)
        self.assertAlmostEqual(secs[1], 2.5, delta=0.3)
        self.assertTrue(any(m["type"] == "level" for m in msgs))

    def test_long_speech_is_cut_and_end_flushes(self):
        audio = noise_floor(0.5) + tone(12, 0.3)  # no silence at the end
        msgs = run([frame(b"A", audio), frame(b"E", b"")])
        finals = [m for m in msgs if m["type"] == "final"]
        self.assertEqual(len(finals), 2)  # cut at 10 s, the rest flushed by E

    def test_config_and_bad_frames(self):
        msgs = run([frame(b"C", json.dumps({"endpointMs": 300, "prompt": "B-12"}).encode()), frame(b"C", b"{not json")])
        self.assertTrue(any(m["type"] == "error" and "settings" in m["message"] for m in msgs))

    def test_silence_says_nothing(self):
        msgs = run([frame(b"A", noise_floor(3))])
        self.assertFalse([m for m in msgs if m["type"] in ("final", "partial")])


if __name__ == "__main__":
    unittest.main()
