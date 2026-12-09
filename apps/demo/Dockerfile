# syntax=docker/dockerfile:1
#
# The public service: the demo seller with its gate, the facilitator and the owner sponsor, in ONE Node process on ONE port.
# Build context: the REPOSITORY ROOT (Railway: root directory "/", Dockerfile path "apps/demo/Dockerfile").
#
# What it does: a filtered, frozen pnpm install of only what this service needs (the demo app and the packages it depends on),
# a build of those, and a runtime image that runs as a non-root user and keeps all its state under /data.
# There is no VOLUME instruction on purpose: Railway mounts its own volume at /data, and for a local run you mount one yourself
# (docker run -v allegedly-state:/data ...).

FROM node:22-bookworm-slim AS build
WORKDIR /repo
# the package manager the repository pins (package.json "packageManager"), through corepack
RUN corepack enable && corepack prepare pnpm@12.25.1 --activate

# 1. manifests only, so the install layer is reused until a dependency changes. Every workspace project's manifest is present
#    because the lockfile names them all; only the ones the filter selects are installed.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/demo/package.json apps/demo/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/binding/package.json packages/binding/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/gate/package.json packages/gate/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/mcp/package.json packages/mcp/package.json
# the demo app and everything it depends on, plus the workspace root (it holds the TypeScript compiler); frozen: the lockfile
# decides, and its supply-chain policies (minimum release age) are checked again here
RUN pnpm install --frozen-lockfile --filter "@allegedly-autonomous/demo..." --filter "."

# 2. sources and build
COPY packages packages
COPY apps/demo apps/demo
RUN pnpm --filter "@allegedly-autonomous/demo..." build

FROM node:22-bookworm-slim AS run
# gosu: the entry point fixes the ownership of the volume as root, then runs the service as the unprivileged "node" user
RUN apt-get update \
 && apt-get install -y --no-install-recommends gosu ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    AA_DATA_DIR=/data \
    PORT=8080
WORKDIR /repo
COPY --from=build /repo /repo
RUN chmod 0755 /repo/apps/demo/docker-entrypoint.sh \
 && mkdir -p /data \
 && chown node:node /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=45s --retries=3 \
  CMD ["node", "/repo/apps/demo/healthcheck.mjs"]
ENTRYPOINT ["/repo/apps/demo/docker-entrypoint.sh"]
CMD ["node", "/repo/apps/demo/dist/public-main.js"]
