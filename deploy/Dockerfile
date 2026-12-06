FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg poppler-utils python3 python3-venv ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json requirements-voice.txt ./
RUN npm ci --omit=dev && python3 -m venv /opt/piper && /opt/piper/bin/pip install --no-cache-dir -r requirements-voice.txt
COPY --chown=node:node . .
RUN mkdir -p /var/zoro/uploads && chown -R node:node /var/zoro
USER node
ENV HOST=0.0.0.0 ZORO_PIPER_PYTHON=/opt/piper/bin/python ZORO_UPLOAD_DIR=/var/zoro/uploads
EXPOSE 3000
CMD ["node","server.mjs"]
