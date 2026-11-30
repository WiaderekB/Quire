import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudOrigin, cloudPath, isCloudId, maxCloudFileBytes, sessionCookie } from "../shared/cloud.mjs";
import { liveDocuments } from "./live.mjs";
import { downloadProject } from "./archive.mjs";
import { CloudError, CloudStore } from "./store.mjs";

const defaultWeb = fileURLToPath(new URL("../dist/cloud/", import.meta.url));
const media = {
  ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml", ".woff": "font/woff", ".woff2": "font/woff2", ".png": "image/png",
};

function json(response, data, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

function download(response, relative, bytes) {
  const name = relative.split("/").at(-1);
  response.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Length": bytes.byteLength,
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()]/g, char => "%" + char.charCodeAt(0).toString(16)),
  });
  response.end(bytes);
}

async function readBytes(request, limit) {
  if (Number(request.headers["content-length"]) > limit) throw new CloudError(413, "This upload exceeds the file size limit.");
  let size = 0;
  const parts = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new CloudError(413, "This upload exceeds the file size limit.");
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

async function readJson(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new CloudError(415, "Use application/json for this action.");
  }
  const bytes = await readBytes(request, 16 * 1024);
  try {
    const body = JSON.parse(bytes.toString());
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch { /* Return the same message for all invalid payloads. */ }
  throw new CloudError(400, "Choose valid settings and try again.");
}

function relative(value) {
  try { return cloudPath(value); } catch (error) { throw new CloudError(400, error.message); }
}

function revision(value, allowNew = false) {
  if (value === "new" && allowNew) return null;
  const number = /^[1-9]\d*$/.test(value ?? "") && Number(value);
  if (!Number.isSafeInteger(number)) throw new CloudError(400, "Choose a valid file version.");
  return number;
}

function bearer(request) {
  const header = request.headers.authorization;
  return typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : undefined;
}

function identify(request) {
  return bearer(request) ?? request.headers.cookie?.split(";").map(part => part.trim())
    .find(part => part.startsWith(sessionCookie + "="))?.slice(sessionCookie.length + 1);
}

function cookie(value, expires, secure) {
  return `${sessionCookie}=${value}; Path=/; Expires=${new Date(expires).toUTCString()}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
}

export function createCloudServer({ directory, publicUrl, admin, webDirectory = defaultWeb, reportError = console.error }) {
  const configuredOrigin = publicUrl ? cloudOrigin(publicUrl) : undefined;
  const store = new CloudStore(directory, admin);
  const attempts = new Map();

  function origin(request) {
    if (configuredOrigin) return configuredOrigin;
    try { return new URL("http://" + request.headers.host).origin; } catch { return "http://localhost"; }
  }

  function allowedOrigin(request) { return request.headers.origin === origin(request); }

  function checkLoginRate(request, email) {
    const now = Date.now();
    const key = `${request.socket.remoteAddress}:${String(email).toLowerCase().slice(0, 254)}`;
    const address = request.socket.remoteAddress;
    for (const [id, limit] of attempts) if (limit.until <= now) attempts.delete(id);
    if ((attempts.get(address)?.count ?? 0) >= 80 || (attempts.get(key)?.count ?? 0) >= 10 || attempts.size > 10_000) {
      throw new CloudError(429, "Too many sign-in attempts. Try again in a minute.");
    }
    for (const id of [address, key]) {
      const limit = attempts.get(id) ?? { count: 0, until: now + 60_000 };
      limit.count++;
      attempts.set(id, limit);
    }
    return key;
  }

  async function serveWeb(request, response, url) {
    const file = url.pathname === "/" ? "cloud.html" : url.pathname.slice(1);
    if (request.method !== "GET" || (file !== "cloud.html" && !/^assets\/[\w.-]+$/.test(file))) {
      throw new CloudError(404, "Page not found.");
    }
    const type = media[path.extname(file)];
    if (!type) throw new CloudError(404, "Page not found.");
    const filename = path.join(webDirectory, file);
    const info = await stat(filename).catch(() => null);
    if (!info?.isFile()) throw new CloudError(404, "Web build unavailable. Run pnpm build:cloud.");
    const socketOrigin = origin(request).replace(/^http/, "ws");
    response.writeHead(200, {
      "Content-Type": type,
      "Content-Length": info.size,
      "Cache-Control": file === "cloud.html" ? "no-cache" : "public, max-age=31536000, immutable",
      "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' ${socketOrigin}; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    });
    const stream = createReadStream(filename);
    stream.on("error", () => response.destroy());
    response.on("close", () => stream.destroy());
    stream.pipe(response);
  }

  async function route(request, response) {
    const { method } = request;
    const url = new URL(request.url, "http://quire");
    if (!url.pathname.startsWith("/api/")) return serveWeb(request, response, url);
    if (url.pathname === "/api/health" && method === "GET") return json(response, { status: "ok", protocol: 1 });
    const write = !["GET", "HEAD"].includes(method);
    if (write && request.headers.origin && !allowedOrigin(request)) throw new CloudError(403, "Use Quire Cloud’s own address.");
    if (write && identify(request) && !bearer(request) && !allowedOrigin(request)) throw new CloudError(403, "Use Quire Cloud’s own address.");
    if (url.pathname === "/api/session" && method === "POST") {
      const { email, password } = await readJson(request);
      const attempt = checkLoginRate(request, email);
      const session = await store.login(email, password);
      attempts.delete(attempt);
      if (!request.headers.origin && request.headers["x-quire-client"] === "desktop") return json(response, session);
      response.setHeader("Set-Cookie", cookie(session.token, session.expires, origin(request).startsWith("https:")));
      return json(response, { account: session.account });
    }
    if (method === "POST" && ["/api/device/start", "/api/device/poll"].includes(url.pathname)) {
      if (request.headers.origin || request.headers["x-quire-client"] !== "desktop") {
        throw new CloudError(403, "Start the sign-in request in Quire.");
      }
      if (url.pathname.endsWith("/start")) {
        checkLoginRate(request, "device-start");
        return json(response, store.beginDeviceSignIn(), 201);
      }
      return json(response, store.pollDeviceSignIn((await readJson(request)).key));
    }
    const user = store.authenticate(identify(request));
    if (url.pathname === "/api/device/approve" && method === "POST") {
      if (bearer(request) || !allowedOrigin(request)) throw new CloudError(403, "Approve sign-in in your browser.");
      checkLoginRate(request, "device-approval:" + user.id);
      const { code, approve } = await readJson(request);
      store.approveDeviceSignIn(user, code, approve);
      return json(response, {});
    }
    if (url.pathname === "/api/session") {
      if (method === "GET") return json(response, { account: store.account(user) });
      if (method === "DELETE") {
        store.signOut(user);
        live.revalidate();
        response.setHeader("Set-Cookie", cookie("", 0, origin(request).startsWith("https:")));
        return json(response, {});
      }
    }
    if (url.pathname === "/api/account/password" && method === "PUT") {
      const { current, password } = await readJson(request);
      await store.changePassword(user, current, password);
      live.revalidate();
      return json(response, {});
    }
    if (url.pathname === "/api/library" && method === "GET") return json(response, store.library(user));
    if (url.pathname === "/api/library" && method === "PATCH") {
      const details = await readJson(request);
      store.libraryAction(user, details);
      if (["trash", "restore", "rename", "purge"].includes(details.action)) {
        for (const id of new Set(details.ids)) live.change(id);
      }
      return json(response, {});
    }
    if (url.pathname === "/api/library/folders" && method === "POST") {
      return json(response, store.createLibraryFolder(user, await readJson(request)), 201);
    }

    const split = url.pathname.split("/");
    const [, , section, id, resource, suffix] = split;
    if (section === "admin" && id === "users" && split.length <= 5) {
      if (user.role !== "superuser") throw new CloudError(403, "Administrator access is required.");
      if (!resource && method === "GET") return json(response, { users: store.listUsers() });
      if (!resource && method === "POST") return json(response, await store.createUser(await readJson(request)), 201);
      if (isCloudId(resource) && method === "PUT") {
        await store.updateUser(resource, user, await readJson(request));
        live.revalidate();
        return json(response, {});
      }
    }
    if (section !== "projects") throw new CloudError(404, "Page not found.");
    if (split.length === 3) {
      if (method === "GET") return json(response, { projects: store.listProjects(user) });
      if (method === "POST") return json(response, store.createProject((await readJson(request)).name, user), 201);
    }
    if (!isCloudId(id) || split.length > 6) throw new CloudError(404, "Project not found.");
    if (split.length === 4) {
      if (method === "GET") return json(response, store.manifest(id, user));
      if (method === "PATCH") {
        const renamed = store.renameProject(id, user, (await readJson(request)).name);
        live.change(id);
        return json(response, renamed);
      }
      if (method === "DELETE") {
        store.deleteProject(id, user);
        live.change(id);
        return json(response, {});
      }
    }
    if (resource === "copy" && !suffix && method === "POST") {
      return json(response, store.duplicateProject(id, user, await readJson(request)), 201);
    }
    if (resource === "archive" && !suffix && method === "GET") return downloadProject(response, store, id, user);
    if (resource === "members") {
      if (!suffix && method === "GET") return json(response, { members: store.members(id, user) });
      if (!suffix && method === "POST") {
        const { email, role } = await readJson(request);
        const members = store.share(id, user, email, role);
        live.change(id);
        return json(response, { members });
      }
      if (isCloudId(suffix) && method === "DELETE") {
        const members = store.unshare(id, user, suffix);
        live.change(id);
        return json(response, { members });
      }
    }
    if (resource === "entries" && !suffix) {
      const file = relative(url.searchParams.get("path"));
      const version = url.searchParams.get("revision");
      if (method === "GET") return download(response, file, store.download(id, user, file, version === null ? undefined : revision(version)));
      if (method === "PUT") {
        store.project(id, user, "editor");
        const expected = revision(version, true);
        const result = url.searchParams.get("kind") === "folder"
          ? { entry: store.createFolder(id, user, file, expected) }
          : store.putFile(id, user, file, await readBytes(request, maxCloudFileBytes), expected);
        live.change(id, result);
        return json(response, result.entry);
      }
      if (method === "DELETE") {
        store.deleteEntry(id, user, file, revision(version));
        live.change(id);
        return json(response, {});
      }
      if (method === "PATCH") {
        const to = relative((await readJson(request)).path);
        store.renameEntry(id, user, file, to, revision(version));
        live.change(id);
        return json(response, {});
      }
    }
    if (resource === "history") {
      if (!suffix && method === "GET") {
        const entry = url.searchParams.get("entry");
        const before = url.searchParams.get("before");
        if (entry && !isCloudId(entry)) throw new CloudError(400, "Choose a valid file.");
        return json(response, { versions: store.history(id, user, entry, before ? revision(before) : undefined,
          url.searchParams.get("deleted") === "1") });
      }
      if (suffix && method === "GET") {
        const { path, bytes } = store.versionBytes(id, user, revision(suffix));
        return download(response, path, bytes);
      }
      if (suffix && method === "POST") {
        const result = store.restore(id, user, revision(suffix), revision(url.searchParams.get("revision"), true));
        live.change(id, result);
        return json(response, result.entry);
      }
    }
    throw new CloudError(404, "Page not found.");
  }

  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("X-Frame-Options", "DENY");
    if (origin(request).startsWith("https:")) response.setHeader("Strict-Transport-Security", "max-age=31536000");
    route(request, response).catch(error => {
      if (!(error instanceof CloudError)) reportError(error);
      if (response.headersSent) response.destroy();
      else json(response, { error: error instanceof CloudError ? error.message : "The server could not finish this request." }, error.status ?? 500);
    }).finally(() => {
      if (!request.complete) request.resume();
    });
  });
  server.requestTimeout = 120_000;
  const live = liveDocuments(server, store, { allowedOrigin, identify, reportError });
  return {
    server,
    close() {
      live.close();
      return new Promise((resolve, reject) => server.close(error => {
        store.close();
        if (error) reject(error);
        else resolve();
      }));
    },
  };
}
