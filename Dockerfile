FROM node:27.0.0-alpha.0.1.1-alpine3.23 AS builder
WORKDIR /app

COPY package.json ./
RUN npm install

RUN apk add --no-cache ffmpeg

COPY . .
RUN npm run build \
    && node scripts/generate-companion-thumbnails.mjs \
    && node scripts/generate-companion-animations.mjs

FROM node:27.0.0-alpha.0.1.1-alpine3.23
WORKDIR /app

RUN apk add --no-cache font-dejavu ffmpeg

COPY package.json ./
COPY --from=builder /app/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/private ./private
COPY --from=builder /app/CHANGELOG.md ./CHANGELOG.md
COPY --from=builder /app/src/resources/companion-images ./src/resources/companion-images
COPY --from=builder /app/src/resources/badges ./src/resources/badges

RUN addgroup -S non-root && adduser -S -G non-root non-root \
    && mkdir -p /var/cache/prestigious/companion-animations \
    && chown -R non-root:non-root /app /var/cache/prestigious
USER non-root
CMD ["node", "dist/index.js"]