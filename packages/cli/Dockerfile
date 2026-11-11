FROM node:26-alpine AS builder

RUN npm install --global corepack && corepack enable

WORKDIR /app

# Install all dependencies (needed for build)
COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn .yarn
COPY packages/shared/package.json packages/shared/
COPY packages/cli/package.json packages/cli/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/

RUN yarn install --immutable

# Copy source and build
COPY tsconfig.base.json ./
COPY packages/shared/ packages/shared/
COPY packages/cli/ packages/cli/

RUN yarn workspace @zyno-io/dag-shared build
RUN yarn workspace @zyno-io/dag-cli build

# Production stage
FROM node:26-alpine

RUN npm install --global corepack && corepack enable

WORKDIR /app

COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn .yarn
COPY packages/shared/package.json packages/shared/
COPY packages/cli/package.json packages/cli/
COPY packages/server/package.json packages/server/
COPY packages/ui/package.json packages/ui/

# Workspace postinstalls run tsf-install (TypeScript compiler setup). That is dev-only, and the
# binary isn't installed for workspaces that only devDepend on ts-server-foundation, so drop the
# hooks before the production-only install; the runtime image never compiles TypeScript.
RUN node -e "const fs = require('fs'); for (const ws of ['shared', 'server']) { const file = 'packages/' + ws + '/package.json'; const pkg = JSON.parse(fs.readFileSync(file, 'utf8')); delete pkg.scripts.postinstall; fs.writeFileSync(file, JSON.stringify(pkg, null, 4) + '\n'); }"
RUN yarn workspaces focus @zyno-io/dag-cli --production

COPY --from=builder /app/packages/shared/dist packages/shared/dist
COPY --from=builder /app/packages/cli/dist packages/cli/dist

RUN chmod +x packages/cli/dist/index.js packages/cli/dist/get-chart.js packages/cli/dist/get-values.js && \
    ln -s /app/packages/cli/dist/index.js /usr/local/bin/dag-deploy && \
    ln -s /app/packages/cli/dist/get-chart.js /usr/local/bin/dag-get-chart && \
    ln -s /app/packages/cli/dist/get-values.js /usr/local/bin/dag-get-values

CMD ["node", "packages/cli/dist/index.js"]
