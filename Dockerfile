FROM node:20-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY tailwind.config.js ./
COPY scripts ./scripts
COPY src ./src
COPY public ./public

RUN npm run build:assets \
  && npm run check:standards \
  && npm prune --omit=dev

FROM node:20-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg libheif-examples ca-certificates \
  && (apt-cache show libheif-plugin-x265 >/dev/null 2>&1 && apt-get install -y --no-install-recommends libheif-plugin-x265 libheif-plugin-libde265 || true) \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/src ./src
COPY --from=builder --chown=node:node /app/public ./public

RUN mkdir -p /var/lib/media-tools/tmp \
  && chown -R node:node /var/lib/media-tools \
  && chmod 0700 /var/lib/media-tools/tmp

ENV NODE_ENV=production \
    PORT=3020 \
    HOST=0.0.0.0 \
    TEMP_DIR=/var/lib/media-tools/tmp \
    TMPDIR=/var/lib/media-tools/tmp \
    MAX_FILE_SIZE_MB=1024 \
    VIDEO_CONCURRENCY=1 \
    MEDIA_CONCURRENCY=2 \
    JOB_TTL_MINUTES=30 \
    FFMPEG_HWACCEL=none \
    VAAPI_DEVICE=/dev/dri/renderD128

USER node

EXPOSE 3020

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3020)+'/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
