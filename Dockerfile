# Stage 1: Build Vite frontend and bundle Express server into pure ESM JavaScript
FROM node:22-slim AS builder
WORKDIR /app

COPY package.json package-lock.json* bun.lock* ./
RUN npm install --include=dev --legacy-peer-deps

COPY . .
RUN npm run build
RUN npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=server.mjs

# Stage 2: Minimal production runtime for fast Cloud Run cold starts
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json* bun.lock* ./
RUN npm install --omit=dev --legacy-peer-deps && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.mjs ./server.mjs
COPY --from=builder /app/src/server/demoRouteData.json ./src/server/demoRouteData.json

EXPOSE 8080

CMD ["node", "server.mjs"]
