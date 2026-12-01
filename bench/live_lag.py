"""Feeds a WAV to transcriber/worker.py in real time (as the box's microphone would) and
reports, for each caption line, how long after its end in the audio the text came out.
That's what a guest sees, apart from the network and the TV (~0.1 s).

  python bench/live_lag.py --wav caller.wav --python <venv python> [--model base.en] [--secs 120] [--show]

Prints numbers only, unless --show (synthetic test audio only: it prints the captions).
"""
import argparse, json, os, struct, subprocess, sys, threading, time, wave

HERE = os.path.dirname(os.path.abspath(__file__))
PROMPT = "Bingo night. Calls like B-12, I-19, N-34, G-55, O-71. Blackout."

ap = argparse.ArgumentParser()
ap.add_argument("--wav", required=True); ap.add_argument("--python", default=sys.executable)
ap.add_argument("--model", default="base.en"); ap.add_argument("--threads", default="3")
ap.add_argument("--secs", type=float, default=120); ap.add_argument("--show", action="store_true")
ap.add_argument("--no-partials", action="store_true")
a = ap.parse_args()

with wave.open(a.wav) as w:
    assert w.getframerate() == 16000 and w.getnchannels() == 1 and w.getsampwidth() == 2
    pcm = w.readframes(w.getnframes())
pcm = pcm[: int(a.secs * 32000)]

p = subprocess.Popen([a.python, "-u", os.path.join(HERE, "..", "transcriber", "worker.py"), "--model", a.model, "--threads", a.threads],
                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
fr = lambda k, b: k + struct.pack("<I", len(b)) + b
t0 = [0.0]
lags, partials = [], [0]
ready = threading.Event()


def reader():
    for line in p.stdout:
        m = json.loads(line)
        if m["type"] == "ready":
            ready.set()
        elif m["type"] == "partial":
            partials[0] += 1
        elif m["type"] == "final":
            lag = (time.time() - t0[0]) - m["audioS"] + 0.0
            # audioS is where the endpointer ended the line (after the pause); speech ended
            # endpointMs earlier, so add it back for "speech end → text".
            lag += 0.5
            lags.append(lag)
            if a.show:
                print(f"{m['audioS']:7.1f}s  +{lag:4.2f}s  {m['text']}")


threading.Thread(target=reader, daemon=True).start()
p.stdin.write(fr(b"C", json.dumps({"prompt": PROMPT, "endpointMs": 500, "partials": not a.no_partials}).encode()))
p.stdin.flush()
ready.wait(120)
t0[0] = time.time()
chunk = 640 * 5  # 100 ms
for i in range(0, len(pcm), chunk):
    p.stdin.write(fr(b"A", pcm[i:i + chunk])); p.stdin.flush()
    due = t0[0] + (i + chunk) / 32000 - time.time()
    if due > 0:
        time.sleep(due)
p.stdin.write(fr(b"E", b"")); p.stdin.close(); p.wait(60)
s = sorted(lags)
print(json.dumps({"model": a.model, "partials": not a.no_partials, "lines": len(s), "partial_updates": partials[0],
                  "lag_median_s": round(s[len(s) // 2], 2), "lag_p90_s": round(s[int(len(s) * 0.9)], 2), "lag_max_s": round(s[-1], 2)}))
