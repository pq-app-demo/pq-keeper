FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# A new named volume copies this ownership, so the non-root user can write state.
RUN mkdir /data && chown node:node /data
ENV STATE_FILE=/data/state.json
VOLUME /data

USER node

# The state file is rewritten whenever new blocks are scanned. An old file means the keeper is stuck or the RPC is down.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=3s \
  CMD ["node", "-e", "process.exit(Date.now() - require('node:fs').statSync(process.env.STATE_FILE).mtimeMs < 300000 ? 0 : 1)"]

CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.ts"]
