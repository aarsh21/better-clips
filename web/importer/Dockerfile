FROM node:24.17.0-bookworm-slim AS js
FROM mwader/static-ffmpeg:8.0.1 AS media
FROM python:3.13-slim-bookworm
COPY --from=js /usr/local/bin/node /usr/local/bin/node
COPY --from=media /ffmpeg /ffprobe /usr/local/bin/
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir 'yt-dlp[default]==2026.12.12'

WORKDIR /app
COPY server.py download.py ./
USER 65534:65534
RUN python -IB download.py --ready
EXPOSE 8080
CMD ["python", "-B", "server.py"]
