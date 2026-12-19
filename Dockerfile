# Multi-stage build for linux/arm64 and linux/amd64 install machines.
# Node 24 matches the engines field in package.json.
#
# The dependency and build stages are pinned to BUILDPLATFORM so they run
# natively on whatever host is building. Only the runtime stage is built for the
# target architecture. This matters when cross-building for the install machine from an
# amd64 CI runner: emulating `npm ci` under QEMU is slow and has crashed with
# "uncaught target signal 4 (Illegal instruction)", after which BuildKit hangs
# rather than failing. Nothing shipped needs emulation, because `output:
# standalone` emits JavaScript and the runtime image supplies an arm64 Node.
#
# On the install machine itself, BUILDPLATFORM equals TARGETPLATFORM, so this is a no-op.
#
# Install machines do not build this file. CI builds it for each release tag
# (.github/workflows/release-images.yml) and installs pull the signed images.
# The base image is pinned by digest so that two builds of one commit start
# from the same Node and Alpine; tests/unit/release-images.test.ts fails on a
# floating tag. To move to a newer Node, change the version and the digest
# together (`docker buildx imagetools inspect node:<version>-alpine<release>`).
ARG NODE_IMAGE=node:24.23.0-alpine3.24@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

# --- Dependencies ------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# --- Build -------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Also writes the AI access bridge to .bridge/ (scripts/build-bridge.ts).
RUN npm run build

# --- Tool dependencies ------------------------------------------------------
# Installed natively on the build host, like deps, but for the target
# architecture: drizzle-kit loads its config through esbuild, whose binary is a
# per-platform optional package. --cpu/--os/--libc make npm pick the target's,
# so the arm64 tool image never runs npm under emulation.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS tool-deps
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN case "$TARGETARCH" in \
      amd64) cpu=x64 ;; \
      arm64) cpu=arm64 ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && npm ci --ignore-scripts --os=linux --cpu="$cpu" --libc=musl

# --- Tool (target architecture) ----------------------------------------------
# Migrations and the admin commands (setup, user, shop, category), run by
# ops/statcat-tool on the install's internal network, so the install machine
# never runs npm. The image holds no .env: the tool mounts the install's .env
# read-only at /app/.env at run time.
FROM ${NODE_IMAGE} AS tool
WORKDIR /app
# The release, as for the app below.
ARG STATCAT_VERSION=dev
ENV STATCAT_VERSION=$STATCAT_VERSION
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache tini
COPY --from=tool-deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json drizzle.config.ts ./
COPY drizzle ./drizzle
COPY lib ./lib
COPY scripts ./scripts
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["npx", "drizzle-kit", "--version"]

# --- Runtime (target architecture) -------------------------------------------
# Last, so a build with no --target still produces the app.
FROM ${NODE_IMAGE} AS runner
WORKDIR /app

# The release this image is, e.g. v1.2.3, set by the release workflow. Settings
# compares it with the newest release the weekly check found. Anything that is
# not a release version reads as a development build.
ARG STATCAT_VERSION=dev
ENV STATCAT_VERSION=$STATCAT_VERSION

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Run as an unprivileged user. The node image already provides uid/gid 1000.
RUN apk add --no-cache tini

# `output: standalone` emits a server bundle with only the modules it needs, so
# node_modules is not copied into the runtime image.
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
# The AI access bridge, offered for download on the AI access page.
COPY --from=builder --chown=node:node /app/.bridge ./.bridge

USER node
EXPOSE 3000

# tini reaps zombies and forwards signals, so the container stops cleanly when
# the install machine shuts down on UPS battery.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server.js"]
