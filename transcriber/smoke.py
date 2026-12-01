"""Image smoke test for the publish workflow (no recordings: a tone stands in for speech).

  python3 smoke.py --frames > in.bin      framed input for worker.py
  python3 smoke.py --check out.jsonl      passes if the model loaded and a line came back
"""
import json, math, struct, sys


def frame(kind: bytes, body: bytes) -> bytes:
    return kind + struct.pack("<I", len(body)) + body


def pcm(seconds: float, loud: bool) -> bytes:
    n = int(seconds * 16000)
    return struct.pack(f"<{n}h", *((int(9000 * math.sin(2 * math.pi * 220 * i / 16000)) if loud else 0) for i in range(n)))


if sys.argv[1:2] == ["--frames"]:
    sys.stdout.buffer.write(frame(b"C", json.dumps({"prompt": "Bingo night.", "endpointMs": 500}).encode())
                            + frame(b"A", pcm(0.5, False) + pcm(1.5, True) + pcm(1.0, False)) + frame(b"E", b""))
elif sys.argv[1:2] == ["--check"]:
    msgs = [json.loads(l) for l in open(sys.argv[2]) if l.strip()]
    kinds = [m["type"] for m in msgs]
    print("messages:", kinds)
    ready = next((m for m in msgs if m["type"] == "ready"), None)
    errors = [m for m in msgs if m["type"] == "error"]
    assert ready and ready["engine"] == "faster-whisper", "the model didn't load"
    assert not errors, errors
    assert "final" in kinds, "no caption line came back"
    print(f"ok: {ready['model']} loaded in {ready['loadMs']} ms")
else:
    sys.exit(__doc__)
