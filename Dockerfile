FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl python3 python3-cryptography ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY server/research/runtime.py server/research/runtime.json /opt/omni-runtime/
RUN python3 -B /opt/omni-runtime/runtime.py /app/server/research/assets/runtime
COPY index.html ./
COPY css ./css
COPY js ./js
COPY vendor ./vendor
COPY banks ./banks
COPY templates ./templates
COPY server ./server
RUN python3 -B -c 'import sqlite3,cryptography; assert hasattr(sqlite3.Connection,"serialize")' && node --check server/research/service.mjs
ENV DATA_DIR=/data PORT=8787
USER node
RUN node server/research-check.mjs
EXPOSE 8787
CMD ["node","server/main.mjs"]
