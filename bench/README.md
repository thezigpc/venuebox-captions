# Speech model benchmark (step 1)

Results and conclusions: [docs/BENCHMARK.md](../docs/BENCHMARK.md).

- `script.txt`: the reference text, one line per utterance WAV (`00.wav`, `01.wav`, ...).
- `bench.py`: per-utterance delay, CPU, word error rate and bingo calls wrong, for one
  candidate (`fw-base.en`, `moon-tiny`, `wcpp-base.en`, ...), optionally with bar noise (`--snr`)
  and the vocabulary prompt (`--prompt`).
- `run.sh`: runs every candidate on a box host in a throwaway `python:3.12-slim` container,
  capped at 3 CPUs. Afterwards: `rm -rf ~/captions-bench; docker image rm python:3.12-slim`.
- `live_lag.py`: feeds one WAV to `transcriber/worker.py` in real time and reports how long
  after each line's end its text came out (the app's real path, with partials).

**Audio is never committed** (`*.wav` is gitignored; the repo is public). Make test audio
with Windows TTS from `script.txt`, or use a recording of the host only with her OK, and
keep it out of the repo.
