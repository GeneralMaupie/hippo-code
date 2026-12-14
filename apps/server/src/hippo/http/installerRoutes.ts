import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { ServerConfig } from "../../config.ts";
import { requestUrl } from "../../requestUrl.ts";
import { readPublicUrl, validatePublicBaseUrl } from "../publicUrl.ts";

const SH_TARGET_LINE = 'SERVER_URL="${HIPPO_SERVER_URL:-${PUBLIC_URL:-}}"';
const PS1_TARGET_LINE = "[string] $Server = $env:HIPPO_SERVER_URL,";

export function escapeShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "'\\''");
}

export function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''");
}

export function renderHostInstallerSh(template: string, serverUrl: string): string {
  const escaped = escapeShellSingleQuoted(serverUrl);
  const replacement = `SERVER_URL="\${HIPPO_SERVER_URL:-\${PUBLIC_URL:-'${escaped}'}}"`;
  if (template.includes(SH_TARGET_LINE)) {
    return template.replace(SH_TARGET_LINE, replacement);
  }
  return template;
}

export function renderHostInstallerPs1(template: string, serverUrl: string): string {
  const escaped = escapePowerShellSingleQuoted(serverUrl);
  const replacement = `[string] $Server = $(if ($env:HIPPO_SERVER_URL) { $env:HIPPO_SERVER_URL } else { '${escaped}' }),`;
  if (template.includes(PS1_TARGET_LINE)) {
    return template.replace(PS1_TARGET_LINE, replacement);
  }
  return template;
}

const findInstallerFile = Effect.fn("HippoInstaller.findInstallerFile")(function* (
  fileName: "host.sh" | "host.ps1",
) {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const candidates: Array<string> = [
    path.join(config.baseDir, "hippo", "install", fileName),
    path.join(config.cwd, "install", fileName),
  ];

  let cursor = config.cwd;
  for (let depth = 0; depth < 4; depth += 1) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
    candidates.push(path.join(cursor, "install", fileName));
  }
  candidates.push(`/opt/hippo/install/${fileName}`);

  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) {
      const content = yield* fs.readFileString(candidate).pipe(Effect.option);
      if (Option.isSome(content)) {
        return Option.some(content.value);
      }
    }
  }
  return Option.none<string>();
});

const resolveInstallerServerUrl = Effect.fn("HippoInstaller.resolveInstallerServerUrl")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const parsedRequestUrl = Option.getOrUndefined(requestUrl(request));
  const queryOverride = parsedRequestUrl?.searchParams.get("server")?.trim();
  if (queryOverride !== undefined && queryOverride.length > 0) {
    return yield* validatePublicBaseUrl(queryOverride).pipe(
      Effect.map((valid) => ({ ok: true as const, url: valid })),
      Effect.catch((err) => Effect.succeed({ ok: false as const, message: err.message } as const)),
    );
  }

  const configuredPublicUrl = yield* readPublicUrl().pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  if (Option.isSome(configuredPublicUrl)) {
    return { ok: true as const, url: configuredPublicUrl.value };
  }

  if (parsedRequestUrl !== undefined) {
    return yield* validatePublicBaseUrl(parsedRequestUrl.origin).pipe(
      Effect.map((valid) => ({ ok: true as const, url: valid })),
      Effect.orElseSucceed(() => ({ ok: true as const, url: "http://127.0.0.1:3773" }) as const),
    );
  }

  return { ok: true as const, url: "http://127.0.0.1:3773" };
});

const serveHostInstaller = Effect.fn("HippoInstaller.serveHostInstaller")(function* (
  kind: "sh" | "ps1",
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverResolved = yield* resolveInstallerServerUrl(request);
  if (!serverResolved.ok) {
    return HttpServerResponse.jsonUnsafe(
      { error: "invalid_server_url", message: serverResolved.message },
      { status: 400 },
    );
  }

  const fileName = kind === "sh" ? "host.sh" : "host.ps1";
  const template = yield* findInstallerFile(fileName);
  if (Option.isNone(template)) {
    return HttpServerResponse.text(`Installer template install/${fileName} not found.`, {
      status: 404,
    });
  }

  const body =
    kind === "sh"
      ? renderHostInstallerSh(template.value, serverResolved.url)
      : renderHostInstallerPs1(template.value, serverResolved.url);

  return HttpServerResponse.text(body, {
    status: 200,
    headers: {
      "content-type":
        kind === "sh" ? "text/x-shellscript; charset=utf-8" : "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
});

export const layerInstallerRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/install/host.sh", serveHostInstaller("sh")),
  HttpRouter.add("GET", "/api/hippo/install/host.sh", serveHostInstaller("sh")),
  HttpRouter.add("GET", "/install/host.ps1", serveHostInstaller("ps1")),
  HttpRouter.add("GET", "/api/hippo/install/host.ps1", serveHostInstaller("ps1")),
);
