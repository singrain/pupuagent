FROM node:24.14.0-bookworm-slim@sha256:d8e448a56fc63242f70026718378bd4b00f8c82e78d20eefb199224a4d8e33d8
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 libseccomp2 util-linux \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/pupu
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
    && npm cache clean --force \
    && install -d -m 0700 -o node -g node /var/lib/pupu
COPY tool/linux-cloudflared.py tool/
RUN python3 -I tool/linux-cloudflared.py bin/cloudflared
COPY . .
ENV NODE_ENV=production PUPU_DATA_DIR=/var/lib/pupu PUPU_BIND=0.0.0.0
USER node
VOLUME ["/var/lib/pupu"]
EXPOSE 39431
HEALTHCHECK --interval=30s --timeout=8s --start-period=20s --retries=3 CMD ["node","linux.mjs","status"]
CMD ["node","server.mjs","--headless"]
