# Step 1 benchmark: which speech model (2026-12-01)

**Answer: faster-whisper `base.en`, int8 on the CPU, with a vocabulary prompt.** On bg-box
(i5-8500T, 6 cores, while it was casting to the venue's TVs) it got **every bingo call
right** at every noise level, about 2-3% of words wrong, and puts a line on screen about
**1.5 s after she stops speaking** (worst 1.9 s), using about half a core of the 3 the app gets.

## What was measured

- **Audio:** a 3-minute bingo caller script (34 lines, 50 calls, chatter such as "table six",
  "two dollars", "their / there / they're") read by Windows TTS (Zira), 16 kHz mono. **Not a
  real voice yet**: a 2-3 minute recording of the host from the mixer, with her OK, is the
  next test. Bar noise was added at 15 dB and 8 dB SNR (pink noise with a crowd-like wobble),
  a stand-in for room bleed into the mic. A pre-fader aux send from the mixer should be
  cleaner than both.
- **Box:** bg-box at the venue on a Tuesday ~17:30 local, broker casting (~12% CPU), in a
  throwaway `python:3.12-slim` container capped at `--cpus 3` (what the app asks for). No TVs
  were touched. The container, image and files were removed afterwards.
- **Delay** = 0.5 s of silence to end the line + the model's time for that line.
  **Calls wrong** = a call missing, extra or with the wrong letter/number, per line, counted
  strictly (the caller says each call twice; dropping one counts as wrong).
- Scripts: `bench/bench.py` (per line), `bench/live_lag.py` (real time, with partials),
  `bench/run.sh`.

## Results (bg-box, 3 CPUs)

| Model | Prompt | Delay median | CPU (cores, avg) | Words wrong (clean / 15 dB / 8 dB) | Calls wrong of 50 (clean / 15 / 8) | Memory |
|---|---|---|---|---|---|---|
| faster-whisper tiny.en | no | 0.9 s | 0.26 | 9.3 / 5.9 / 8.0 % | 5 / 1 / 7 | 330 MB |
| faster-whisper tiny.en | **yes** | 0.9 s | 0.27 | 3.4 / 3.4 / 3.8 % | 1 / 0 / 0 | 310 MB |
| faster-whisper base.en | no | 1.2 s | 0.46 | 10.5 / 9.3 / 8.9 % | 6 / 5 / 5 | 400 MB |
| **faster-whisper base.en** | **yes** | **1.2 s** | **0.47** | **1.7 / 3.4 / 2.5 %** | **0 / 0 / 0** | **400 MB** |
| faster-whisper small.en | no | 2.3 s | 1.12 | 8.4 / 11.4 / 12.2 % | 8 / 10 / 12 | 850 MB+ |
| faster-whisper small.en | yes | 2.3 s | 1.15 | 2.1 / 2.1 / 2.5 % | 0 / 0 / 0 | 850 MB |
| Moonshine tiny (ONNX) | n/a | 0.8 s | 0.34 | 33 / 35 / 27 % | 37 / 39 / 30 | 420 MB |
| Moonshine base (ONNX) | n/a | 1.7 s | 0.78 | 11 / 9.3 / 8.0 % | 11 / 9 / 6 | 710 MB |
| whisper.cpp base.en | no | 1.9 s | 0.87 | 6.3 / 5.9 / - % | 7 / 2 / - | 340 MB |
| whisper.cpp base.en | yes | 1.9 s | 0.91 | 1.7 / 3.8 / - % | 0 / 1 / - | 350 MB |

(whisper.cpp small.en and its 8 dB runs were stopped once the answer was clear, to give the
venue's box its CPU back.)

**Real time on bg-box, as the app runs it** (`live_lag.py`: audio fed at real speed,
partials every 0.8 s while she talks, the fixed decoding below): 65 lines, median **1.46 s**
from the end of her speech to the finished line, p90 1.68 s, worst 1.93 s; 112 partial
updates, so words show while she's still talking. Add ~0.1 s for the network and the TV.

## What we learned

- **The prompt is what makes the calls right.** "Bingo night. Calls like B-12, I-19, N-34,
  G-55, O-71. Blackout." plus the staff's vocabulary hint takes base.en from 5-6 wrong calls
  to none. Moonshine can't take a prompt, which rules it out for this.
- **small.en isn't worth it:** with the prompt it's no more accurate than base.en, at twice
  the delay, 2.5x the CPU and twice the memory.
- **Live decoding must be one greedy pass.** Whisper's default temperature fallback re-decodes
  a doubtful line up to 5 more times: on this PC that showed as 3-6 s spikes and a 15 s
  backlog once. With `temperature=0` and `max_new_tokens` scaled to the line, the worst line
  fell to 1.3 s here and 1.9 s on bg-box. A rare repetition loop ("N-34, N-34, N-34, ...")
  is cut back to two by `collapseRepeats`.
- The model hears "N" as "end" and "O" as "oh" sometimes; `formatBingoCalls` fixes those from
  context ("Under the end, 41" → "Under the N-41"; "Oh, 63" → "O-63" only when it's an O number).
- **The no-GPU 11th-gen Intel box** should do at least as well (faster cores, AVX-512 on some
  models); OpenVINO isn't needed for base.en. The Quadro and OpenVINO runs weren't done: the
  CPU result already fits the budget.
- **A child box at the PA isn't needed** for CPU reasons: the main box keeps 3 cores and the
  broker barely noticed. It's still the answer if the PA is out of reach.

## Still to do

1. Re-run `bench/live_lag.py --show` (and `bench.py`) on a real recording of the host from
   the mixer, with her OK. Show her the captions. Never commit the recording.
2. Repeat on the 11th-gen Intel box when it's set up.
