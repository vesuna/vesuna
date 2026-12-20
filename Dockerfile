# Runs the API and the pages. It expects an external Postgres in DATABASE_URL and applies migrations at start.
FROM node:26-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Production dependencies only. The disposable database and the browser driver are development tools.
RUN npm ci --omit=dev --ignore-scripts

FROM node:26-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json release-manifest.json ./
COPY migrations ./migrations
COPY evidence ./evidence
COPY src ./src
COPY web ./web
# The image has no Git checkout, so the commit it was built from is stamped here.
ARG BUILD_ID=unstamped
ENV BUILD_ID=${BUILD_ID}
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/api/main.ts"]
