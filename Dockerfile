FROM node:22.14.0-alpine AS dependencies
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM node:22.14.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN apk add --no-cache su-exec \
    && corepack enable
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.js index.js ./
COPY src ./src
COPY docker-entrypoint.sh /usr/local/bin/molitva-entrypoint
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate
RUN chmod 0555 /usr/local/bin/molitva-entrypoint
USER root
ENTRYPOINT ["/usr/local/bin/molitva-entrypoint"]
EXPOSE 3001
CMD ["sh", "-c", "pnpm db:migrate:deploy && node index.js"]
