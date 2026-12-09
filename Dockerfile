# DogeMine production image. Build and run with Docker Compose (see docs/deploy-digitalocean.md):
#   docker compose up -d --build
# The app has no npm dependencies: only Node.js built-ins (including node:sqlite).
FROM node:24-slim

ENV NODE_ENV=production \
    NODE_OPTIONS=--no-warnings=ExperimentalWarning \
    DATA_DIR=/data \
    PORT=8787 \
    HOST=0.0.0.0
WORKDIR /app

COPY package.json ./
COPY worker ./worker
COPY public ./public
COPY drizzle ./drizzle
COPY scripts ./scripts

# The database and backups live in /data, a Docker volume that survives updates.
RUN mkdir -p /data && chown node:node /data
VOLUME /data
USER node

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Docker sends SIGTERM on stop; the server finishes requests and jobs, then closes the database.
STOPSIGNAL SIGTERM
CMD ["node","scripts/start.mjs"]
