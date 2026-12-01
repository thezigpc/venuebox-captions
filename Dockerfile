# Venuebox Captions image. Three stages:
#   build  - the Node app (shared, server, client)
#   model  - downloads the speech model once, at build time (the box gives the app no internet)
#   final  - Node 22 + a Python venv with faster-whisper, the model under /models
# Runs as `node` on a read-only root filesystem. Only DATA_DIR (/data) is written, and only
# settings.json: no audio and no captions, ever.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY server/package.json server/package.json
COPY client/package.json client/package.json
# The vendored Bar Games SDK and game kit tarballs (file: dependencies).
COPY vendor ./vendor
RUN npm ci
COPY . .
RUN npm run build

FROM python:3.12-slim AS model
# faster-whisper's CTranslate2 conversion of OpenAI's Whisper (MIT licence).
ARG MODEL=base.en
RUN pip install --no-cache-dir huggingface_hub \
 && python -c "from huggingface_hub import snapshot_download as d; d('Systran/faster-whisper-${MODEL}', local_dir='/models/${MODEL}', allow_patterns=['config.json','model.bin','tokenizer.json','vocabulary.*','preprocessor_config.json'])" \
 && rm -rf /models/${MODEL}/.cache && ls -la /models/${MODEL}

FROM node:22-slim
ARG MODEL=base.en
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir faster-whisper==1.2.1 \
 && find /opt/venv -name "__pycache__" -prune -exec rm -rf {} +

COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY server/package.json server/package.json
COPY client/package.json client/package.json
COPY vendor ./vendor
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/shared/dist shared/dist
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
COPY transcriber/worker.py transcriber/worker.py
COPY --from=model /models /models

# The image runs as uid 1000. A ./data bind mount that root created needs
# `sudo chown -R 1000:1000 ./data` first.
RUN mkdir -p /data && chown node:node /data
USER node

ENV PORT=3014 \
    DATA_DIR=/data \
    CAPTIONS_PYTHON=/opt/venv/bin/python \
    CAPTIONS_WORKER=/app/transcriber/worker.py \
    CAPTIONS_ENGINE=faster-whisper \
    CAPTIONS_MODEL=/models/${MODEL} \
    CAPTIONS_THREADS=3 \
    HF_HUB_OFFLINE=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    OMP_NUM_THREADS=3
EXPOSE 3014

# The healthcheck lives in docker-compose.yml only, so the two can't drift.
CMD ["node", "server/dist/index.js"]
