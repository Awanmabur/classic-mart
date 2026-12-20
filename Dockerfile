FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts/runtime-package.js ./scripts/
RUN node --input-type=module -e "import { rewriteRuntimePackage } from './scripts/runtime-package.js'; rewriteRuntimePackage('/app', 'production');"
# Optional CA for trusted enterprise/cloud TLS proxies. The mount is build-only;
# normal builds use Node's default certificate trust and verification stays on.
RUN --mount=type=secret,id=build_ca \
  if [ -s /run/secrets/build_ca ]; then \
    NODE_EXTRA_CA_CERTS=/run/secrets/build_ca npm ci --omit=dev; \
  else npm ci --omit=dev; fi

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
# Runtime entry points invoke Node directly. Keep npm's build tooling and its
# bundled dependencies in the installation stage, outside the runtime filesystem.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
# Apply current Debian fixes to packages inherited from the Node base image.
RUN apt-get update \
  && apt-get upgrade -y \
  && apt-get install -y --no-install-recommends clamav clamav-freshclam ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ARG BUILD_SHA=
ENV NODE_ENV=production
ENV BUILD_SHA=$BUILD_SHA
# A new explicit build SHA refreshes definitions; same-SHA refreshes use --no-cache.
RUN freshclam
ENV NPM_CONFIG_CACHE=/tmp/classicmart-npm-cache
WORKDIR /app
RUN groupadd --system --gid 10001 classicmart \
  && useradd --system --uid 10001 --gid classicmart --home-dir /app classicmart \
  && mkdir -p /var/data/classic-mart/uploads /var/data/classic-mart/exports /var/data/classic-mart/privacy /app/scripts \
  && chown -R classicmart:classicmart /var/data/classic-mart
COPY --from=dependencies /app/node_modules ./node_modules
COPY --from=dependencies /app/package.json /app/package-lock.json ./
COPY src ./src
COPY public ./public
COPY views ./views
COPY scripts/run-production.js scripts/bootstrap-production.js scripts/migrate-production.js scripts/pesapal-register-ipn.js scripts/launch-check.js scripts/check-production-data.js scripts/deploy-smoke.js scripts/backup-drill.js scripts/check-r2.js scripts/verify-mail.js scripts/verify-sms.js scripts/launch-evidence.js scripts/staff-access.js scripts/operator-input.js ./scripts/
# Checkouts can have a restrictive umask. Make root-owned code readable to the
# runtime user while keeping only the external storage directories writable.
RUN chmod -R a+rX /app/src /app/public /app/views /app/scripts \
  && chmod -R a-w /app/src /app/public /app/views /app/scripts \
  && chmod 0444 /app/package.json /app/package-lock.json \
  && chmod 0555 /app
USER classicmart
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health/ready').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "scripts/run-production.js"]
