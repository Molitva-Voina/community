FROM node:22.14.0-alpine AS dependencies
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM node:22.14.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml prisma.config.js index.js ./
COPY src ./src
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build pnpm db:generate
USER node
EXPOSE 3001
CMD ["sh", "-c", "pnpm db:migrate:deploy && node index.js"]
