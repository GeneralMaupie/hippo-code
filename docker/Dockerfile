FROM node:24-trixie-slim AS builder

ARG VP_DOWNLOAD_TIMEOUT=120
ARG APP_VERSION=

ENV CI=true
ENV VP_DOWNLOAD_TIMEOUT=${VP_DOWNLOAD_TIMEOUT}
ENV PATH="/root/.local/share/vite-plus/bin:/root/.vite-plus/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    g++ \
    git \
    jq \
    make \
    python3 \
    unzip \
    xz-utils \
  && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://vite.plus | bash \
  && command -v vp >/dev/null 2>&1

WORKDIR /src

# Copy root manifests, patches, and workspace package manifests for cached dependency installation.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY patches ./patches
COPY apps/web/deps ./apps/web/deps

COPY apps/desktop/package.json ./apps/desktop/package.json
COPY apps/docs/package.json ./apps/docs/package.json
COPY apps/marketing/package.json ./apps/marketing/package.json
COPY apps/mobile/package.json ./apps/mobile/package.json
COPY apps/mobile-nitro/package.json ./apps/mobile-nitro/package.json
COPY apps/mobile-nitro/Modules/T3Clerk/package.json ./apps/mobile-nitro/Modules/T3Clerk/package.json
COPY apps/mobile-nitro/Modules/T3Highlights/package.json ./apps/mobile-nitro/Modules/T3Highlights/package.json
COPY apps/mobile-nitro/Modules/T3Markdown/package.json ./apps/mobile-nitro/Modules/T3Markdown/package.json
COPY apps/mobile-nitro/Modules/T3Platform/package.json ./apps/mobile-nitro/Modules/T3Platform/package.json
COPY apps/mobile-nitro/Modules/T3ReviewDiff/package.json ./apps/mobile-nitro/Modules/T3ReviewDiff/package.json
COPY apps/mobile-nitro/Modules/T3Terminal/package.json ./apps/mobile-nitro/Modules/T3Terminal/package.json
COPY apps/mobile-nitro/Modules/T3UIKit/package.json ./apps/mobile-nitro/Modules/T3UIKit/package.json
COPY apps/mobile-nitro/Modules/T3Voice/package.json ./apps/mobile-nitro/Modules/T3Voice/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY evals/package.json ./evals/package.json
COPY infra/relay/package.json ./infra/relay/package.json
COPY infra/task-cache/package.json ./infra/task-cache/package.json
COPY oxlint-plugin-t3code/package.json ./oxlint-plugin-t3code/package.json
COPY packages/audio-cpp/package.json ./packages/audio-cpp/package.json
COPY packages/client-runtime/package.json ./packages/client-runtime/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/effect-acp/package.json ./packages/effect-acp/package.json
COPY packages/effect-codex-app-server/package.json ./packages/effect-codex-app-server/package.json
COPY packages/hippo-factory/package.json ./packages/hippo-factory/package.json
COPY packages/issue-tracker-jira/package.json ./packages/issue-tracker-jira/package.json
COPY packages/issue-tracker-linear/package.json ./packages/issue-tracker-linear/package.json
COPY packages/provider-acp/package.json ./packages/provider-acp/package.json
COPY packages/provider-acp-registry/package.json ./packages/provider-acp-registry/package.json
COPY packages/provider-core/package.json ./packages/provider-core/package.json
COPY packages/provider-cursor/package.json ./packages/provider-cursor/package.json
COPY packages/provider-fx/package.json ./packages/provider-fx/package.json
COPY packages/provider-kiro/package.json ./packages/provider-kiro/package.json
COPY packages/provider-muse/package.json ./packages/provider-muse/package.json
COPY packages/provider-opencode/package.json ./packages/provider-opencode/package.json
COPY packages/provider-pi/package.json ./packages/provider-pi/package.json
COPY packages/provider-testing/package.json ./packages/provider-testing/package.json
COPY packages/secret-provider-core/package.json ./packages/secret-provider-core/package.json
COPY packages/secret-provider-definitions/package.json ./packages/secret-provider-definitions/package.json
COPY packages/secret-provider-onepassword/package.json ./packages/secret-provider-onepassword/package.json
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/source-control-azure-devops/package.json ./packages/source-control-azure-devops/package.json
COPY packages/source-control-bitbucket/package.json ./packages/source-control-bitbucket/package.json
COPY packages/source-control-core/package.json ./packages/source-control-core/package.json
COPY packages/source-control-cursor-origin/package.json ./packages/source-control-cursor-origin/package.json
COPY packages/source-control-definitions/package.json ./packages/source-control-definitions/package.json
COPY packages/source-control-forgejo/package.json ./packages/source-control-forgejo/package.json
COPY packages/source-control-gitcafe/package.json ./packages/source-control-gitcafe/package.json
COPY packages/source-control-github/package.json ./packages/source-control-github/package.json
COPY packages/source-control-gitlab/package.json ./packages/source-control-gitlab/package.json
COPY packages/source-control-tanstack-source/package.json ./packages/source-control-tanstack-source/package.json
COPY packages/source-control-testing/package.json ./packages/source-control-testing/package.json
COPY packages/ssh/package.json ./packages/ssh/package.json
COPY packages/tailscale/package.json ./packages/tailscale/package.json
COPY scripts/package.json ./scripts/package.json

RUN engines_node="$(jq -r '.engines.node' package.json)" \
  && vp env install "$engines_node" \
  && vp env on \
  && vp install --frozen-lockfile --filter=t3... --filter=@t3tools/web... --filter=@t3tools/scripts... --filter=.

COPY . .

RUN vp install --frozen-lockfile --filter=t3... --filter=@t3tools/web... --filter=@t3tools/scripts... --filter=. --offline \
    || vp install --filter=t3... --filter=@t3tools/web... --filter=@t3tools/scripts... --filter=. \
  && T3CODE_TELEMETRY_ENABLED=false vp run --filter t3 build \
  && if [ -f scripts/hippo/apply-brand-assets.ts ]; then vp exec node scripts/hippo/apply-brand-assets.ts; fi

# Stage production server bundle + external native/filesystem dependencies into /opt/hippo/server.
RUN mkdir -p /opt/hippo/server \
  && cp -a apps/server/dist /opt/hippo/server/dist \
  && vp exec node --input-type=module <<'EOF'
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { selectCliRuntimeExternalDependencies } from "./scripts/lib/cli-external-packages.ts";

const req = createRequire(path.resolve("apps/server/package.json"));
const yaml = req("yaml");

const rootPkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const serverPkg = JSON.parse(fs.readFileSync("apps/server/package.json", "utf8"));
const workspace = yaml.parse(fs.readFileSync("pnpm-workspace.yaml", "utf8"));
const catalog = workspace.catalog ?? {};

const resolveCatalog = (deps = {}) =>
  Object.fromEntries(
    Object.entries(deps).map(([name, spec]) => {
      if (typeof spec !== "string" || !spec.startsWith("catalog:")) {
        return [name, spec];
      }
      const explicitKey = spec.slice("catalog:".length).trim();
      const selector = name.split(">").at(-1) ?? name;
      const versionIdx = selector.indexOf("@", 1);
      const pkgName = versionIdx === -1 ? selector : selector.slice(0, versionIdx);
      const key = explicitKey.length > 0 ? explicitKey : pkgName;
      if (!Object.hasOwn(catalog, key)) {
        throw new Error(`Missing catalog entry for ${name} (${key})`);
      }
      return [name, catalog[key]];
    }),
  );

const serverDeps = resolveCatalog(serverPkg.dependencies ?? {});
const fffNodeVersion = serverDeps["@ff-labs/fff-node"];
const arch = process.arch === "arm64" ? "arm64" : "x64";

const dependencies = {
  ...selectCliRuntimeExternalDependencies(serverDeps),
  ...(fffNodeVersion ? { [`@ff-labs/fff-bin-linux-${arch}-gnu`]: fffNodeVersion } : {}),
};

const patchedDependencies = Object.fromEntries(
  Object.entries(workspace.patchedDependencies ?? {}).filter(([patchKey]) => {
    const sep = patchKey.lastIndexOf("@");
    const pkgName = sep > 0 ? patchKey.slice(0, sep) : patchKey;
    return Object.hasOwn(dependencies, pkgName);
  }),
);

const stageDir = "/opt/hippo/server";
fs.writeFileSync(
  path.join(stageDir, "package.json"),
  JSON.stringify(
    {
      name: "t3-runtime",
      version: serverPkg.version,
      private: true,
      packageManager: rootPkg.packageManager,
      dependencies,
    },
    null,
    2,
  ) + "\n",
);

const stageWorkspace = {
  enableGlobalVirtualStore: false,
  supportedArchitectures: {
    os: ["linux"],
    cpu: [arch],
    libc: ["glibc"],
  },
  ...(workspace.allowBuilds ? { allowBuilds: workspace.allowBuilds } : {}),
  ...(Object.keys(patchedDependencies).length > 0 ? { patchedDependencies } : {}),
  ...(workspace.overrides ? { overrides: resolveCatalog(workspace.overrides) } : {}),
  nodeLinker: "hoisted",
};
fs.writeFileSync(path.join(stageDir, "pnpm-workspace.yaml"), yaml.stringify(stageWorkspace));

if (Object.keys(patchedDependencies).length > 0) {
  fs.cpSync("patches", path.join(stageDir, "patches"), { recursive: true });
}

execFileSync("vp", ["install", "--prod"], { cwd: stageDir, stdio: "inherit" });

// Prune foreign native bindings for onnxruntime-node and node-pty.
const onnxRoot = path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6");
if (fs.existsSync(onnxRoot)) {
  for (const osEntry of fs.readdirSync(onnxRoot)) {
    const osDir = path.join(onnxRoot, osEntry);
    if (osEntry !== "linux") {
      fs.rmSync(osDir, { recursive: true, force: true });
      continue;
    }
    for (const cpuEntry of fs.readdirSync(osDir)) {
      if (cpuEntry !== arch) {
        fs.rmSync(path.join(osDir, cpuEntry), { recursive: true, force: true });
      }
    }
  }
}

const ptyPrebuilds = path.join(stageDir, "node_modules/node-pty/prebuilds");
if (fs.existsSync(ptyPrebuilds)) {
  const keepKey = `linux-${arch}`;
  for (const entry of fs.readdirSync(ptyPrebuilds)) {
    if (entry !== keepKey) {
      fs.rmSync(path.join(ptyPrebuilds, entry), { recursive: true, force: true });
    }
  }
}

for (const cleanEntry of [
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "patches",
  "node_modules/.pnpm",
  "node_modules/.modules.yaml",
  "node_modules/.pnpm-workspace-state-v1.json",
]) {
  fs.rmSync(path.join(stageDir, cleanEntry), { recursive: true, force: true });
}

fs.writeFileSync(
  path.join(stageDir, "package.json"),
  JSON.stringify(
    {
      name: serverPkg.name,
      version: serverPkg.version,
      private: true,
      type: "module",
      bin: {
        t3: "./dist/bin.mjs",
        hippo: "./dist/bin.mjs",
      },
    },
    null,
    2,
  ) + "\n",
);
EOF

RUN chmod 0755 /opt/hippo/server/dist/bin.mjs


FROM node:24-trixie-slim AS runtime

ARG PSTACK_REF=main

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    gh \
    git \
    git-lfs \
    jq \
    less \
    make \
    openssh-client \
    procps \
    python3 \
    ripgrep \
    sqlite3 \
    tini \
    unzip \
    fontconfig \
    fonts-liberation \
    libasound2t64 \
    libatk-bridge2.0-0t64 \
    libatk1.0-0t64 \
    libatspi2.0-0t64 \
    libdbus-1-3 \
    libexpat1 \
    libgbm1 \
    libglib2.0-0t64 \
    libnss3 \
    libx11-6 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
  && git lfs install --system \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g @openai/codex opencode-ai \
  && npm cache clean --force

RUN --mount=type=secret,id=host_ca,required=false \
  if [ -f /run/secrets/host_ca ]; then \
    cat /etc/ssl/certs/ca-certificates.crt /run/secrets/host_ca > /tmp/hippo-ca.crt \
    && export GIT_SSL_CAINFO=/tmp/hippo-ca.crt; \
  fi \
  && mkdir -p /opt/hippo/pstack \
  && (git clone --depth 1 --branch "${PSTACK_REF}" https://github.com/backnotprop/pstack.git /opt/hippo/pstack \
    || (git init /opt/hippo/pstack \
        && git -C /opt/hippo/pstack remote add origin https://github.com/backnotprop/pstack.git \
        && git -C /opt/hippo/pstack fetch --depth 1 origin "${PSTACK_REF}" \
        && git -C /opt/hippo/pstack checkout FETCH_HEAD)) \
  && rm -rf /opt/hippo/pstack/.git /tmp/hippo-ca.crt

COPY --from=builder /opt/hippo/server /opt/hippo/server
COPY hippo/bots /opt/hippo/hippo/bots
COPY hippo/blueprints /opt/hippo/hippo/blueprints
COPY install/host.sh install/host.ps1 /opt/hippo/install/
COPY .hippo-upstream-version /opt/hippo/.hippo-upstream-version
COPY --chmod=0755 docker/bin/ /usr/local/bin/
COPY --chmod=0755 docker/docker-entrypoint.sh /docker-entrypoint.sh

RUN ln -sf /opt/hippo/server/dist/bin.mjs /usr/local/bin/hippo \
  && ln -sf /opt/hippo/server/dist/bin.mjs /usr/local/bin/t3 \
  && usermod -d /data -s /bin/bash node \
  && mkdir -p /data/.local/bin /data/.t3/userdata/logs /data/backups /data/workspaces \
  && chown -R node:node /data /opt/hippo

ENV HOME=/data
ENV NPM_CONFIG_PREFIX=/data/.local
ENV PATH="/data/.local/bin:${PATH}"
ENV T3CODE_HOME=/data/.t3
ENV T3CODE_HOST=0.0.0.0
ENV T3CODE_PORT=3773
ENV T3CODE_TELEMETRY_ENABLED=false

USER node
WORKDIR /data

EXPOSE 3773
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${T3CODE_PORT:-3773}/api/health" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "/docker-entrypoint.sh"]
CMD ["hippo", "serve"]
