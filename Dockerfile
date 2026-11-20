FROM node:26-alpine AS builder
WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .
RUN npm run build

FROM node:26-alpine
WORKDIR /app

RUN apk add --no-cache font-dejavu

COPY package.json ./
COPY --from=builder /app/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public ./public
COPY --from=builder /app/private ./private

CMD ["node", "dist/index.js"]