FROM node:24-alpine
WORKDIR /app
COPY server.mjs backend.mjs market.html admin.html schema.sql ./
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/data
EXPOSE 3000
CMD ["node","server.mjs"]
