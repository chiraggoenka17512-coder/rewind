FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/sdk ./sdk
COPY --from=builder /app/cli ./cli
COPY --from=builder /app/contracts ./contracts
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/rewind.config.json ./rewind.config.json

EXPOSE 3000
VOLUME ["/app/rewind-data", "/app/rewind-workspace"]
CMD ["npx", "tsx", "server.ts"]
