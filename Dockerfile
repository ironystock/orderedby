FROM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY configs ./configs
COPY deploy ./deploy
COPY blueprint.schema.json ./blueprint.schema.json

ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["bot", "--sync-commands"]
