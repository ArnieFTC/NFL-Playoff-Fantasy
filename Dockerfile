FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
ENV PORT=3000 DB_PATH=/data/game.db
EXPOSE 3000
CMD ["node", "src/server.js"]
