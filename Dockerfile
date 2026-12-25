FROM node:24-slim

# 完整版《双人电玩街》容器：2D 机台 + 3D 冒险 + 局域网实时联机
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
ENV PORT=3888
ENV DUO_OPEN=0
EXPOSE 3888
CMD ["node", "server/index.js"]
