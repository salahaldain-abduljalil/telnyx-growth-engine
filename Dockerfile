# Telnyx Technical Growth Engine: single container, Node 22, SQLite on a mounted volume.
FROM node:22-bookworm-slim
WORKDIR /app

# Dependencies first so the layer is cached. better-sqlite3 ships a prebuilt binary for Node 22 / glibc.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY assets ./assets
# Snapshot restored automatically when the data disk is empty (see src/core/seed.js)
COPY seed ./seed

# All writable state (SQLite, raw benchmark JSON) lives in /data. MOUNT A PERSISTENT VOLUME HERE.
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
RUN mkdir -p /data && chown -R node:node /data /app
USER node

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/cli.js", "serve"]