FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY backend/ backend/
COPY frontend/ frontend/
USER node
EXPOSE 8080
CMD ["node", "backend/server.js"]
