FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN apk add --no-cache unzip && npm ci --omit=dev
COPY server ./server
COPY public ./public
COPY archive ./archive
COPY tools ./tools
# the state money and election pages read SQLite files built from the shipped per-state JSON
RUN node --max-old-space-size=1000 tools/state/sqlite.js finance server/congress/data && node --max-old-space-size=1000 tools/state/sqlite.js elections server/congress/data
EXPOSE 8080
CMD ["node", "server/app.js"]
