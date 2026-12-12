FROM node:24-trixie-slim AS dependencies
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

FROM ubuntu:24.04
RUN apt-get update && apt-get upgrade -y \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ffmpeg poppler-utils python3-venv ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
COPY --from=dependencies /app/node_modules ./node_modules
COPY requirements-voice.txt ./
RUN python3 -m venv /opt/piper \
    && /opt/piper/bin/pip install --no-cache-dir --upgrade pip "setuptools==84.2.1" -r requirements-voice.txt \
    && /opt/piper/bin/python -m pip uninstall -y pip
COPY --chown=1000:1000 account.mjs database.mjs events.mjs index-jobs.mjs integrations.mjs library.mjs \
    pdf.mjs providers.mjs server.mjs speech.mjs uploads.mjs worker.mjs workspace.mjs ./
COPY --chown=1000:1000 public/*.html public/*.css public/*.js public/oni.svg ./public/
COPY --chown=1000:1000 scripts/hash-password.mjs scripts/import-legacy.mjs scripts/piper_voice.py ./scripts/
RUN mkdir -p /var/zoro/uploads && chown -R 1000:1000 /var/zoro
USER 1000:1000
ENV HOST=0.0.0.0 ZORO_PIPER_PYTHON=/opt/piper/bin/python ZORO_UPLOAD_DIR=/var/zoro/uploads
EXPOSE 3000
CMD ["node","server.mjs"]
