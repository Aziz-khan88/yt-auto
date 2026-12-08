FROM node:20-alpine

WORKDIR /app
COPY dashboard/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY dashboard/ ./dashboard/
COPY infrastructure/queueInterface.js ./infrastructure/queueInterface.js

WORKDIR /app/dashboard
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
