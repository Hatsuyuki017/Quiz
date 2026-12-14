FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY index.html ./
COPY css ./css
COPY js ./js
COPY vendor ./vendor
COPY banks ./banks
COPY templates ./templates
COPY server ./server
ENV DATA_DIR=/data PORT=8787
USER node
EXPOSE 8787
CMD ["node","server/main.mjs"]
