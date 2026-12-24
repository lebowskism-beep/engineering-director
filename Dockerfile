# Portable self-hosted Engineering Director application image.
# Build from the repository root: docker build -t engineering-director .
FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    NEXT_TELEMETRY_DISABLED=1

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.34.10 --activate

COPY --chown=node:node . .

# WORKDIR is created by the base image as root. pnpm needs a writable
# project directory for temporary files when installation runs as node.
RUN chown node:node /app

USER node

RUN pnpm install --frozen-lockfile

# Eve's Nitro build and the Next.js application are built in the same
# reproducible Node environment used by the self-hosted CI smoke test.
RUN pnpm exec eve build --skip-sandbox-prewarm
RUN pnpm build

EXPOSE 3000

# The health route is also used by the repository's self-hosted CI smoke test.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/eve/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["pnpm", "start", "--hostname", "0.0.0.0", "--port", "3000"]
