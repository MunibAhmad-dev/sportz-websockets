FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY public public
COPY src src
USER node
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD wget -qO- http://127.0.0.1:8000/api/health || exit 1
CMD ["node", "src/index.js"]
