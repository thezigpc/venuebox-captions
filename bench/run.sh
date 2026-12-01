#!/bin/sh
# Runs on the box host, from the bench folder (bench.py, script.txt, NN.wav). Throwaway:
# one python container, --cpus 3, a venv and models cached in ./cache. Remove the folder
# afterwards (rm -rf ~/captions-bench; docker image rm python:3.12-slim).
cd "$(dirname "$0")"
mkdir -p cache out
MODELS="${MODELS:-fw-tiny.en fw-base.en fw-small.en moon-tiny moon-base wcpp-base.en wcpp-small.en}"
SNRS="${SNRS:-none 15 8}"
docker run --rm --name captions-bench --cpus 3 --memory 3g \
  -v "$PWD:/b" -v "$PWD/cache:/root/.cache" -w /b -e MODELS="$MODELS" -e SNRS="$SNRS" -e HF_HUB_DISABLE_TELEMETRY=1 \
  python:3.12-slim sh -c '
    V=/root/.cache/venv
    if [ ! -x $V/bin/python ]; then
      python -m venv $V
      $V/bin/pip install -q numpy faster-whisper || echo "pip: faster-whisper failed"
      $V/bin/pip install -q pywhispercpp || echo "pip: pywhispercpp failed"
      $V/bin/pip install -q useful-moonshine-onnx || echo "pip: moonshine failed"
    fi
    for m in $MODELS; do
      for snr in $SNRS; do
        a=""; [ "$snr" != none ] && a="--snr $snr"
        $V/bin/python bench.py --dir /b $a --model $m --threads 3 2>err.txt || { echo "{\"model\":\"$m\",\"snr_db\":\"$snr\",\"error\":true}"; tail -3 err.txt; }
        case $m in fw-*|wcpp-*) $V/bin/python bench.py --dir /b $a --model $m --threads 3 --prompt 2>/dev/null || true;; esac
      done
    done' 2>&1 | grep -v "^\[notice\]" | tee out/results.txt
