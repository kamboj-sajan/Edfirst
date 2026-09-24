# The API as a container.
#
# A container rather than a buildpack for one specific reason: frame extraction
# shells out to `ffmpeg`, and no managed Node runtime ships it. Without ffmpeg a
# video lecture stays *partially ready* and says why — honest, but avoidable.
#
# The web client is not in this image. It deploys separately (Vercel), and the
# browser reaches the API through a rewrite, so the two never ship together.
#
# Two stages, because the monorepo's lockfile covers every workspace: the build
# must install the web client's dependencies (Next and its platform binaries,
# the bulk of the tree) even though the API imports none of them. Deleting them
# in a later layer would not help — the earlier layer still carries them — so
# the runtime stage starts clean and copies only what it needs.

# --------------------------------------------------------------- builder
FROM node:22-slim AS builder

WORKDIR /app

# Manifests first so a dependency-only change reuses the install layer.
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/providers-demo/package.json packages/providers-demo/
COPY packages/providers-selfhost/package.json packages/providers-selfhost/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

# The lockfile covers every workspace, so the install must see every manifest.
RUN npm ci

COPY tsconfig.base.json ./
COPY packages/ packages/
COPY apps/api/ apps/api/

RUN npm run build:core && npm run build:api

# Drops TypeScript and the test tooling, then the web client's tree, which
# npm keeps because it belongs to a workspace that is still declared.
RUN npm prune --omit=dev \
  && rm -rf node_modules/next node_modules/@next \
      node_modules/react node_modules/react-dom \
      node_modules/@tanstack node_modules/@clerk \
      node_modules/tailwindcss node_modules/@tailwindcss \
      node_modules/@swc node_modules/lightningcss \
      node_modules/@edfirst/web

# --------------------------------------------------------------- runtime
FROM node:22-slim AS runtime

# pdfjs-dist requires Node >= 22.13; node:22-slim tracks the 22.x line.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api ./apps/api

ENV NODE_ENV=production
# Overridden by the platform. The app reads PORT and binds 0.0.0.0 already.
ENV PORT=4000
EXPOSE 4000

USER node

# Not `npm start` — that launcher also expects the web build to be present.
CMD ["node", "apps/api/dist/server.js"]
