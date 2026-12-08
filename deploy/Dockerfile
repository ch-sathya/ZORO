FROM node:24-trixie-slim
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends ffmpeg poppler-utils python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json requirements-voice.txt ./
RUN npm ci --omit=dev && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    && python3 -m venv /opt/piper \
    && /opt/piper/bin/pip install --no-cache-dir "setuptools==84.2.1" -r requirements-voice.txt
COPY --chown=node:node account.mjs database.mjs events.mjs index-jobs.mjs integrations.mjs library.mjs \
    pdf.mjs providers.mjs server.mjs speech.mjs uploads.mjs worker.mjs workspace.mjs ./
COPY --chown=node:node public/*.html public/*.css public/*.js public/oni.svg ./public/
COPY --chown=node:node scripts/hash-password.mjs scripts/import-legacy.mjs scripts/piper_voice.py ./scripts/
RUN mkdir -p /var/zoro/uploads && chown -R node:node /var/zoro
USER node
ENV HOST=0.0.0.0 ZORO_PIPER_PYTHON=/opt/piper/bin/python ZORO_UPLOAD_DIR=/var/zoro/uploads
EXPOSE 3000
CMD ["node","server.mjs"]
