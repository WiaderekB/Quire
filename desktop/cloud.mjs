import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket } from "ws";
import { cloudOrigin, cloudPath, isCloudId, maxCloudFileBytes } from "../shared/cloud.mjs";
import { atomicWrite, listWorkspace, withProjectWrite } from "./files.mjs";

export class CloudRequestError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code ?? ({ 0: "CLOUD_OFFLINE", 401: "CLOUD_SIGN_IN", 404: "CLOUD_NOT_FOUND", 409: "CLOUD_CHANGED", 410: "CLOUD_TRASHED" })[status];
  }
}

export class CloudClient {
  constructor(origin, token) {
    this.origin = cloudOrigin(origin);
    this.token = token;
  }

  async request(route, options = {}, raw = false) {
    let response;
    try {
      response = await fetch(new URL("/api/" + route, this.origin), {
        ...options,
        headers: { ...(this.token && { Authorization: "Bearer " + this.token }), ...options.headers },
        redirect: "error",
        signal: AbortSignal.timeout(25_000),
      });
    } catch {
      throw new CloudRequestError(0, "Quire Cloud is unreachable.");
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new CloudRequestError(response.status, typeof data.error === "string" ? data.error : "Quire Cloud could not finish this request.");
    }
    return raw ? Buffer.from(await response.arrayBuffer()) : response.json();
  }

  async signIn(email, password) {
    const result = await this.json("session", "POST", { email, password }, { "X-Quire-Client": "desktop" });
    return this.useSession(result);
  }

  useSession(result) {
    if (typeof result.token !== "string" || !/^[\w-]{43}$/.test(result.token) ||
        !isCloudId(result.account?.id) || !Number.isSafeInteger(result.expires) || result.expires <= Date.now()) {
      throw new Error("This address did not return a Quire Cloud session.");
    }
    this.token = result.token;
    return result;
  }

  beginSignIn() { return this.json("device/start", "POST", {}, { "X-Quire-Client": "desktop" }); }
  pollSignIn(key) { return this.json("device/poll", "POST", { key }, { "X-Quire-Client": "desktop" }); }

  json(route, method, body, headers) {
    return this.request(route, {
      method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    });
  }

  async account() { return (await this.request("session")).account; }
  async projects() { return (await this.request("projects")).projects; }
  project(id) {
    if (!isCloudId(id)) throw new Error("Choose a cloud project.");
    return this.request("projects/" + id);
  }
  create(name) { return this.json("projects", "POST", { name }); }
  remember(id) { return this.json("library", "PATCH", { ids: [id], action: "open" }); }

  connect(project, entry) {
    const url = new URL("/api/live", this.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = new URLSearchParams({ project, entry }).toString();
    return new WebSocket(url, { origin: this.origin, headers: { Authorization: "Bearer " + this.token },
      maxPayload: 24 * 1024 * 1024, handshakeTimeout: 10_000 });
  }

  route(id, item, revision) {
    if (!isCloudId(id)) throw new Error("Choose a cloud project.");
    return `projects/${id}/entries?` + new URLSearchParams({
      path: cloudPath(item.path), kind: item.kind, revision: String(revision ?? "new"),
    });
  }

  download(id, item) { return this.request(this.route(id, item, item.revision), {}, true); }

  put(id, entry, previous, bytes) {
    return this.request(this.route(id, entry, previous?.revision), { method: "PUT", body: bytes });
  }

  remove(id, entry) {
    return this.request(this.route(id, entry, entry.revision), { method: "DELETE" });
  }

  rename(id, entry, destination) {
    return this.json(this.route(id, entry, entry.revision), "PATCH", { path: cloudPath(destination) });
  }

  version(id, entry) { return this.request("projects/" + id + "/history/" + entry.revision, {}, true); }
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const depth = relative => relative.split("/").length;
const folded = relative => relative.toLowerCase().normalize("NFC");
const same = (a, b) => !a && !b || !!a && !!b && a.path === b.path && a.kind === b.kind && a.hash === b.hash;
const missing = error => { if (error.code !== "ENOENT") throw error; };
const scans = new WeakMap();

async function scan(project) {
  const { root } = project;
  const workspace = await listWorkspace(root);
  const disk = new Map();
  const skipped = [];
  const seen = new Set();
  const files = workspace.files;
  const previous = scans.get(project);
  for (const name of [".gitignore", ".latexmkrc"]) {
    if ((await lstat(path.join(root, name)).catch(missing))?.isFile()) files.push({ path: name });
  }
  for (const [kind, entries] of [["folder", workspace.folders.map(path => ({ path }))], ["file", files]]) {
    for (const { path: diskPath, stamp } of entries) {
      let relative;
      try { relative = cloudPath(diskPath); } catch {
        skipped.push(diskPath);
        continue;
      }
      const key = folded(relative);
      if (seen.has(key)) throw new Error(`Two local items use the same cloud path: ${relative}.`);
      seen.add(key);
      let digest = null;
      let skip = false;
      if (kind === "file") {
        const cached = previous?.get(key);
        if (stamp && cached?.stamp === stamp && cached.diskPath === diskPath) {
          digest = cached.hash;
          skip = cached.skip;
        } else {
          const filename = path.join(root, diskPath);
          if (await realpath(path.dirname(filename)) !== path.dirname(filename)) continue;
          const info = await lstat(filename).catch(missing);
          if (!info?.isFile()) continue;
          skip = info.size > maxCloudFileBytes;
          if (!skip) digest = hash(await readFile(filename));
        }
        if (skip) skipped.push(diskPath);
      }
      disk.set(key, { kind, path: relative, diskPath, stamp, hash: digest, skip });
    }
  }
  scans.set(project, disk);
  return { disk, skipped };
}

function cloudEntries(manifest) {
  if (!Array.isArray(manifest.entries)) throw new Error("Quire Cloud returned an invalid project.");
  const result = new Map();
  for (const entry of manifest.entries) {
    const relative = cloudPath(entry.path);
    const key = folded(relative);
    if (result.has(key) || entry.path !== relative || !["file", "folder"].includes(entry.kind) ||
        !Number.isSafeInteger(entry.revision) || entry.revision < 1 || !Number.isSafeInteger(entry.size) ||
        entry.size < 0 || entry.size > maxCloudFileBytes ||
        (entry.kind === "file" ? !/^[\da-f]{64}$/.test(entry.hash) : entry.hash !== null)) {
      throw new Error("Quire Cloud returned an invalid project path or file.");
    }
    result.set(key, entry);
  }
  return result;
}

async function checkedPath(root, relative) {
  cloudPath(relative);
  const file = path.join(root, relative);
  if (await realpath(path.dirname(file)) !== path.dirname(file)) throw new Error("Quire Cloud skips symbolic links.");
  return file;
}

async function diskBytes(filename, expected) {
  const info = await lstat(filename).catch(missing);
  if (!info?.isFile() || info.size > maxCloudFileBytes) throw new CloudRequestError(409, "The local file changed during sync.");
  const bytes = await readFile(filename);
  if (hash(bytes) !== expected.hash) throw new CloudRequestError(409, "The local file changed during sync.");
  return bytes;
}

async function cloudBytes(client, project, entry) {
  const bytes = await client.download(project, entry);
  if (bytes.length !== entry.size || hash(bytes) !== entry.hash) throw new CloudRequestError(409, "The cloud file changed during sync.");
  return bytes;
}

async function applyRemote(root, disk, remote, bytes, keepLocal) {
  const filename = await checkedPath(root, disk?.diskPath ?? remote.path);
  let savedAs;
  if (disk?.kind === "file") {
    const current = await diskBytes(filename, disk);
    if (keepLocal) {
      const parts = path.parse(filename);
      for (let i = 1; i <= 100; i++) {
        const name = `${parts.name.slice(0, 120)} (local conflict${i > 1 ? " " + i : ""})${parts.ext}`;
        const copy = path.join(parts.dir, name);
        try {
          await writeFile(copy, current, { flag: "wx", mode: 0o600 });
          savedAs = path.relative(root, copy);
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          const info = await lstat(copy);
          if (info.isFile() && info.size === current.byteLength && (await readFile(copy)).equals(current)) {
            savedAs = path.relative(root, copy);
            break;
          }
        }
      }
      if (!savedAs) throw new Error("There is no available name for the local conflict copy.");
    }
    if (remote) await atomicWrite(filename, bytes, (await lstat(filename)).mode & 0o777, () => diskBytes(filename, disk));
    else {
      await diskBytes(filename, disk);
      await unlink(filename);
    }
  } else if (disk?.kind === "folder") {
    if (!(await lstat(filename)).isDirectory()) throw new CloudRequestError(409, "The local folder changed during sync.");
    await rmdir(filename);
  } else if (remote?.kind === "folder") {
    await mkdir(filename);
  } else {
    await writeFile(filename, bytes, { mode: 0o600, flag: "wx", flush: true });
  }
  return savedAs;
}

export async function writeCloudBaseline(filename, entries) {
  await mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  await atomicWrite(filename, JSON.stringify([...entries.values()]));
}

export async function downloadCloudProject(client, manifest, root) {
  root = await realpath(root);
  const entries = cloudEntries(manifest);
  const foldersFirst = [...entries.values()].sort((a, b) => depth(a.path) - depth(b.path));
  for (const entry of foldersFirst) {
    const bytes = entry.kind === "file" ? await cloudBytes(client, manifest.id, entry) : undefined;
    await applyRemote(root, null, entry, bytes, false);
  }
  return entries;
}

export async function refreshCloudCache(client, manifest, root, cached) {
  const remote = cloudEntries(manifest);
  return withProjectWrite(root, async () => {
    for (const key of [...cached.keys()].sort((a, b) => depth(b) - depth(a))) {
      const current = cached.get(key);
      const next = remote.get(key);
      if (next && next.path === current.path && next.kind === current.kind) continue;
      await applyRemote(root, { ...current, diskPath: current.path }, null, undefined, false);
      cached.delete(key);
    }
    for (const [key, entry] of [...remote].sort((a, b) => depth(a[0]) - depth(b[0]))) {
      const current = cached.get(key);
      if (!same(current, entry)) {
        let bytes;
        if (entry.kind === "file") {
          bytes = await client.version(manifest.id, entry);
          if (bytes.length !== entry.size || hash(bytes) !== entry.hash) {
            throw new CloudRequestError(409, "The downloaded file does not match its cloud version.");
          }
        }
        await applyRemote(root, current && { ...current, diskPath: current.path }, entry, bytes, false);
      }
      cached.set(key, entry);
    }
  });
}

export async function syncCloudMirror(client, project, filename) {
  const { root, cloud } = project;
  if (await realpath(root) !== root) throw new Error("Open the original local folder before synchronizing.");
  const manifest = await client.project(cloud.id);
  const remote = cloudEntries(manifest);
  const original = await readFile(filename, "utf8").catch(missing);
  const base = original ? cloudEntries({ entries: JSON.parse(original) }) : new Map();
  const { disk, skipped } = await scan(project);
  const paths = [...new Set([...base.keys(), ...remote.keys(), ...disk.keys()])];
  const removing = key => base.has(key) && (!remote.has(key) || !disk.has(key));
  paths.sort((a, b) => Number(removing(b)) - Number(removing(a)) ||
    (removing(a) ? depth(b) - depth(a) : depth(a) - depth(b)) || a.localeCompare(b));
  const conflicts = [];
  let incoming = false;
  let retry = false;
  try {
    for (const key of paths) {
      const before = base.get(key);
      const local = disk.get(key);
      const online = remote.get(key);
      if (local?.skip) continue;
      if (same(local, online)) {
        if (online) base.set(key, online);
        else base.delete(key);
        continue;
      }
      const name = local?.path ?? online?.path ?? before.path;
      const localChanged = !same(local, before);
      const onlineChanged = !same(online, before);
      if (local && online && (local.kind !== online.kind || local.path !== online.path)) {
        conflicts.push(name);
        continue;
      }
      try {
        if (localChanged && !onlineChanged) {
          if (manifest.role === "viewer") {
            conflicts.push(name);
            continue;
          }
          if (local) {
            const bytes = local.kind === "file" ? await diskBytes(await checkedPath(root, local.diskPath), local) : undefined;
            const saved = await client.put(cloud.id, local, online, bytes);
            base.set(key, saved);
          } else {
            if (await lstat(path.join(root, online.path)).catch(missing)) {
              throw new CloudRequestError(409, "The local file changed during sync.");
            }
            await client.remove(cloud.id, online);
            base.delete(key);
          }
        } else {
          const bytes = online?.kind === "file" ? await cloudBytes(client, cloud.id, online) : undefined;
          const conflict = localChanged && onlineChanged;
          const kept = await withProjectWrite(root, () => applyRemote(root, local, online, bytes, conflict));
          if (online) base.set(key, online);
          else base.delete(key);
          if (conflict) conflicts.push(kept ?? name);
          incoming = true;
        }
      } catch (error) {
        if (error.status === 409) retry = true;
        else if (["ENOTEMPTY", "EEXIST", "ENOENT"].includes(error.code)) conflicts.push(name);
        else throw error;
      }
    }
  } finally {
    await writeCloudBaseline(filename, base);
  }
  return { incoming, conflicts, skipped, retry };
}
