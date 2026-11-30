FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM dependencies AS web
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY cloud.html vite.cloud.config.mjs ./
COPY src ./src
COPY desktop ./desktop
COPY shared ./shared
RUN pnpm build:cloud

FROM dependencies AS production
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 QUIRE_DATA_DIR=/var/lib/quire
COPY --from=production /app/node_modules ./node_modules
COPY --from=web /app/dist/cloud ./dist/cloud
COPY server ./server
COPY shared ./shared
RUN install -d -o node -g node -m 0700 /var/lib/quire
USER node
EXPOSE 8787
VOLUME ["/var/lib/quire"]
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s \
  CMD node --input-type=module -e "const r = await fetch('http://127.0.0.1:' + process.env.PORT + '/api/health'); process.exit(r.ok ? 0 : 1)"
CMD ["node", "server/start.mjs"]
