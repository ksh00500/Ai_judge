FROM docker.io/library/node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit

COPY --chown=node:node src/shared/ src/shared/
COPY --chown=node:node src/server/public-app.js src/server/
COPY --chown=node:node src/server/public-api/ src/server/public-api/
COPY --chown=node:node src/server/store/postgres/ src/server/store/postgres/
COPY --chown=node:node src/server/judgment/ src/server/judgment/
COPY --chown=node:node src/server/publication/ src/server/publication/
COPY --chown=node:node src/server/session/request-limits.js src/server/session/
COPY --chown=node:node src/server/evaluation/openai.js src/server/evaluation/openai-budget.js src/server/evaluation/worker.js src/server/evaluation/run-public-worker.js src/server/evaluation/
COPY --chown=node:node scripts/staging/database.mjs scripts/staging/web.mjs scripts/staging/worker.mjs scripts/staging/
COPY --chown=node:node scripts/staging/proxy-peer.mjs scripts/staging/
COPY --chown=node:node scripts/staging/audit-access.mjs scripts/staging/audit-read.mjs scripts/staging/
COPY --chown=node:node scripts/staging/retention-access.mjs scripts/staging/retention.mjs scripts/staging/
COPY --chown=node:node scripts/preview/reconcile-openai.js scripts/preview/
COPY --chown=node:node public/index.html public/privacy.html public/
COPY --chown=node:node public/intro/ public/intro/
COPY --chown=node:node public/members/ public/members/
COPY --chown=node:node public/design/ public/design/
COPY --chown=node:node public/assets/*.png public/assets/
COPY --chown=node:node public/assets/faces/ public/assets/faces/
COPY --chown=node:node public/assets/sound/ public/assets/sound/
COPY --chown=node:node public/preparation/public-*.js public/preparation/
COPY --chown=node:node public/debate/public-*.js public/debate/
COPY --chown=node:node public/verdict/public-*.js public/verdict/
COPY --chown=node:node public/publication/ public/publication/
COPY --chown=node:node public/moderation/ public/moderation/
USER node
