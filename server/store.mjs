import { createHash, randomBytes, randomUUID, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import * as Y from "yjs";
import {
  accountRoles, cloudPath, cloudQuota, editableCloudPath, maxCloudDocumentBytes, maxCloudSourceBytes, projectRoles,
} from "../shared/cloud.mjs";

const derive = promisify(scrypt);
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const dummySalt = randomBytes(16);
const sessionDuration = 30 * 24 * 60 * 60 * 1000;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const keyOf = relative => relative.toLowerCase().normalize("NFC");

export class CloudError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function label(value, subject) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > 100 || /[\u0000-\u001f\u007f]/.test(text)) throw new CloudError(400, `Enter a valid ${subject}.`);
  return text;
}

function emailOf(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new CloudError(400, "Enter a valid email address.");
  return email;
}

function passwordOf(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128) {
    throw new CloudError(400, "Use a password with 12 to 128 characters.");
  }
  return value;
}

function assertRole(role, roles) {
  if (!roles.includes(role)) throw new CloudError(400, "Choose a valid role.");
}

function textOf(relative, bytes) {
  if (!editableCloudPath(relative) || bytes.byteLength > maxCloudSourceBytes) return null;
  try { return decoder.decode(bytes).replace(/\r\n/g, "\n"); } catch { return null; }
}

function patchText(text, next) {
  const current = text.toString();
  if (current === next) return;
  let start = 0;
  while (start < current.length && start < next.length && current[start] === next[start]) start++;
  if (/[\uDC00-\uDFFF]/.test(current[start] ?? "") || /[\uDC00-\uDFFF]/.test(next[start] ?? "")) start--;
  let tail = 0;
  while (tail < current.length - start && tail < next.length - start &&
         current[current.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  if (tail && /[\uDC00-\uDFFF]/.test(current[current.length - tail])) tail--;
  const removed = current.length - start - tail;
  const inserted = next.slice(start, next.length - tail);
  text.doc.transact(() => {
    if (removed) text.delete(start, removed);
    if (inserted) text.insert(start, inserted);
  });
}

const schema = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
    salt BLOB NOT NULL, secret BLOB NOT NULL, active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
  CREATE TABLE IF NOT EXISTS members (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id), role TEXT NOT NULL, PRIMARY KEY(project_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS blobs (
    hash TEXT PRIMARY KEY, bytes BLOB NOT NULL, size INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entries (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    path TEXT NOT NULL, path_key TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT REFERENCES blobs(hash),
    revision INTEGER NOT NULL, y_state BLOB, UNIQUE(project_id, path_key)
  );
  CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    entry_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT REFERENCES blobs(hash),
    action TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES users(id), at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS versions_project ON versions(project_id, id);
  CREATE INDEX IF NOT EXISTS versions_entry ON versions(project_id, entry_id, id);
  CREATE INDEX IF NOT EXISTS versions_blob ON versions(hash, project_id);
`;

export class CloudStore {
  constructor(directory, admin) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(directory, "quire.sqlite"));
    try {
      this.db.exec(schema);
      if (!this.get("SELECT 1 FROM users LIMIT 1")) {
        if (!admin?.email || !admin.password) throw new Error("Set QUIRE_ADMIN_EMAIL and QUIRE_ADMIN_PASSWORD for the first start.");
        const salt = randomBytes(16);
        this.insertUser(emailOf(admin.email), label(admin.name || "Quire admin", "name"), "superuser",
          salt, scryptSync(passwordOf(admin.password), salt, 64));
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  get(sql, ...args) { return this.db.prepare(sql).get(...args); }
  all(sql, ...args) { return this.db.prepare(sql).all(...args); }
  run(sql, ...args) { return this.db.prepare(sql).run(...args); }
  close() { this.db.close(); }

  transaction(action) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  usage(id) {
    return this.get(`SELECT COALESCE(SUM(size), 0) AS bytes FROM blobs WHERE hash IN (
      SELECT v.hash FROM versions v JOIN projects p ON p.id = v.project_id WHERE p.owner_id = ?
    )`, id).bytes;
  }

  account(user) {
    return { id: user.id, email: user.email, name: user.name, role: user.role,
      usedBytes: this.usage(user.id), quotaBytes: user.role === "user" ? cloudQuota : null };
  }

  insertUser(email, name, role, salt, secret) {
    if (this.get("SELECT 1 FROM users WHERE email = ?", email)) throw new CloudError(409, "An account already uses that email.");
    const id = randomUUID();
    this.run("INSERT INTO users (id, email, name, role, salt, secret) VALUES (?, ?, ?, ?, ?, ?)", id, email, name, role, salt, secret);
    return { id, email, name, role };
  }

  listUsers() {
    return this.all("SELECT id, email, name, role, active FROM users ORDER BY name COLLATE NOCASE")
      .map(user => ({ ...this.account(user), active: user.active === 1 }));
  }

  async createUser(details) {
    const email = emailOf(details.email);
    const name = label(details.name, "name");
    const role = details.role ?? "user";
    assertRole(role, accountRoles);
    const salt = randomBytes(16);
    const secret = await derive(passwordOf(details.password), salt, 64);
    return this.account(this.insertUser(email, name, role, salt, secret));
  }

  async updateUser(id, actor, details) {
    if (id === actor.id) throw new CloudError(400, "Manage your own password from Account.");
    const role = details.role;
    const active = details.active;
    assertRole(role, accountRoles);
    if (typeof active !== "boolean") throw new CloudError(400, "Choose whether this account is active.");
    const password = details.password;
    const salt = password ? randomBytes(16) : null;
    const secret = salt ? await derive(passwordOf(password), salt, 64) : null;
    this.transaction(() => {
      const updated = this.run("UPDATE users SET role = ?, active = ? WHERE id = ?", role, +active, id);
      if (!updated.changes) throw new CloudError(404, "Account not found.");
      if (salt) this.run("UPDATE users SET salt = ?, secret = ? WHERE id = ?", salt, secret, id);
      if (salt || !active) this.run("DELETE FROM sessions WHERE user_id = ?", id);
    });
  }

  async login(email, password) {
    if (typeof password !== "string" || password.length > 128) throw new CloudError(401, "Check your email and password.");
    const user = this.get("SELECT * FROM users WHERE email = ?", emailOf(email));
    const hash = await derive(password, user?.salt ?? dummySalt, 64);
    if (!user || !user.active || !timingSafeEqual(hash, user.secret)) throw new CloudError(401, "Check your email and password.");
    const token = randomBytes(32).toString("base64url");
    const expires = Date.now() + sessionDuration;
    this.run("DELETE FROM sessions WHERE expires < ?", Date.now());
    this.run("INSERT INTO sessions VALUES (?, ?, ?)", digest(token), user.id, expires);
    return { account: this.account(user), token, expires };
  }

  authenticate(token) {
    if (typeof token !== "string" || !/^[\w-]{43}$/.test(token)) throw new CloudError(401, "Sign in to Quire Cloud.");
    const session = this.get(`SELECT u.id, u.email, u.name, u.role, s.id AS sessionId FROM users u
      JOIN sessions s ON u.id = s.user_id WHERE s.id = ? AND s.expires > ? AND u.active = 1`, digest(token), Date.now());
    if (!session) throw new CloudError(401, "Sign in to Quire Cloud.");
    return session;
  }

  signOut(user) { this.run("DELETE FROM sessions WHERE id = ?", user.sessionId); }

  async changePassword(user, current, next) {
    const existing = this.get("SELECT salt, secret FROM users WHERE id = ?", user.id);
    const hash = typeof current === "string" && current.length <= 128 && await derive(current, existing.salt, 64);
    if (!hash || !timingSafeEqual(hash, existing.secret)) throw new CloudError(400, "Check your current password.");
    const salt = randomBytes(16);
    const secret = await derive(passwordOf(next), salt, 64);
    this.transaction(() => {
      const updated = this.run("UPDATE users SET salt = ?, secret = ? WHERE id = ? AND secret = ?", salt, secret, user.id, existing.secret);
      if (!updated.changes) throw new CloudError(409, "Password already changed. Sign in again.");
      this.run("DELETE FROM sessions WHERE user_id = ? AND id != ?", user.id, user.sessionId);
    });
  }

  project(id, user, required = "viewer") {
    const row = this.get(`SELECT p.*, u.name AS owner_name, u.email AS owner_email, u.role AS owner_role, m.role AS member_role
      FROM projects p JOIN users u ON u.id = p.owner_id
      LEFT JOIN members m ON m.project_id = p.id AND m.user_id = ? WHERE p.id = ?`, user.id, id);
    const role = row && (row.owner_id === user.id || user.role === "superuser" ? "owner" : row.member_role);
    if (!role) throw new CloudError(404, "Project not found.");
    if (required === "owner" && role !== "owner" || required === "editor" && role === "viewer") {
      throw new CloudError(403, "Your role cannot make that change.");
    }
    return { ...row, role };
  }

  describe(project, entries) {
    const files = entries.filter(entry => entry.kind === "file");
    return { id: project.id, name: project.name, owner: { name: project.owner_name, email: project.owner_email },
      role: project.role, updatedAt: project.updated_at, fileCount: files.length,
      bytes: files.reduce((sum, entry) => sum + entry.size, 0),
      main: files.find(entry => entry.path === "main.tex")?.path ?? files.find(entry => /\.tex$/i.test(entry.path))?.path ?? null };
  }

  listProjects(user) {
    const projects = this.all(`SELECT id FROM projects
      WHERE owner_id = ? OR ? = 'superuser' OR id IN (SELECT project_id FROM members WHERE user_id = ?)
      ORDER BY updated_at DESC, name COLLATE NOCASE`, user.id, user.role, user.id);
    return projects.map(({ id }) => this.describe(this.project(id, user), this.entries(id)));
  }

  createProject(name, user) {
    const id = randomUUID();
    this.run("INSERT INTO projects VALUES (?, ?, ?, ?)", id, user.id, label(name, "project name"), Date.now());
    return this.manifest(id, user);
  }

  renameProject(id, user, name) {
    this.project(id, user, "owner");
    this.run("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?", label(name, "project name"), Date.now(), id);
    return this.manifest(id, user);
  }

  deleteProject(id, user) {
    this.project(id, user, "owner");
    this.transaction(() => {
      this.run("DELETE FROM projects WHERE id = ?", id);
      this.run("DELETE FROM blobs WHERE NOT EXISTS (SELECT 1 FROM versions WHERE versions.hash = blobs.hash)");
    });
  }

  manifest(id, user) {
    const project = this.project(id, user);
    const entries = this.entries(id);
    return { ...this.describe(project, entries), entries };
  }

  entries(id) {
    return this.all(`SELECT e.id, e.path, e.kind, e.hash, e.revision, e.y_state IS NOT NULL AS has_source,
      COALESCE(b.size, 0) AS size FROM entries e LEFT JOIN blobs b ON e.hash = b.hash
      WHERE e.project_id = ? ORDER BY e.path_key`, id)
      .map(({ has_source, ...entry }) => ({ ...entry, editable: has_source === 1 && editableCloudPath(entry.path) }));
  }

  members(id, user) {
    this.project(id, user, "owner");
    return this.all(`SELECT u.id, u.email, u.name, m.role FROM members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? ORDER BY u.name COLLATE NOCASE`, id);
  }

  share(id, user, email, role) {
    const project = this.project(id, user, "owner");
    assertRole(role, projectRoles);
    const collaborator = this.get("SELECT id FROM users WHERE email = ? AND active = 1", emailOf(email));
    if (!collaborator) throw new CloudError(404, "Ask your administrator to create an account for this person.");
    if (collaborator.id === project.owner_id) throw new CloudError(400, "This person already owns the project.");
    this.run(`INSERT INTO members VALUES (?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`, id, collaborator.id, role);
    return this.members(id, user);
  }

  unshare(id, user, target) {
    this.project(id, user, "owner");
    this.run("DELETE FROM members WHERE project_id = ? AND user_id = ?", id, target);
    return this.members(id, user);
  }

  entry(project, relative) {
    const entry = this.get("SELECT * FROM entries WHERE project_id = ? AND path_key = ?", project, keyOf(relative));
    if (entry && entry.path !== relative) throw new CloudError(409, "Use the existing spelling of this path.");
    return entry;
  }

  expect(entry, revision) {
    if ((entry?.revision ?? null) !== revision) throw new CloudError(409, "This item changed. Refresh the project and try again.");
  }

  blob(hash, bytes, project) {
    if (project.owner_role === "user" && !this.get(`SELECT 1 FROM versions v JOIN projects p ON v.project_id = p.id
      WHERE v.hash = ? AND p.owner_id = ? LIMIT 1`, hash, project.owner_id) &&
      this.usage(project.owner_id) + bytes.byteLength > cloudQuota) {
      throw new CloudError(413, "This project’s owner has reached the 1 GB storage limit.");
    }
    this.run("INSERT OR IGNORE INTO blobs VALUES (?, ?, ?)", hash, bytes, bytes.byteLength);
  }

  record(project, current, relative, kind, hash, yState, user, action, entryId = current?.id ?? randomUUID()) {
    const at = Date.now();
    const { lastInsertRowid: revision } = this.run(`INSERT INTO versions
      (project_id, entry_id, path, kind, hash, action, actor_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    project.id, entryId, relative, kind, hash, action, user.id, at);
    if (action === "deleted") this.run("DELETE FROM entries WHERE id = ?", entryId);
    else this.run(`INSERT INTO entries (id, project_id, path, path_key, kind, hash, revision, y_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      path = excluded.path, path_key = excluded.path_key, hash = excluded.hash, revision = excluded.revision, y_state = excluded.y_state`,
    entryId, project.id, relative, keyOf(relative), kind, hash, revision, yState);
    this.run("UPDATE projects SET updated_at = ? WHERE id = ?", at, project.id);
    return { id: entryId, path: relative, revision, hash, kind, editable: !!yState && editableCloudPath(relative) };
  }

  parents(project, relative, user) {
    const parts = relative.split("/").slice(0, -1);
    for (let index = 1; index <= parts.length; index++) {
      const parent = parts.slice(0, index).join("/");
      const entry = this.entry(project.id, parent);
      if (entry?.kind === "file") throw new CloudError(409, "A file is using the parent folder’s name.");
      if (!entry) this.record(project, null, parent, "folder", null, null, user, "created");
    }
  }

  createFolder(id, user, input, revision) {
    const project = this.project(id, user, "editor");
    const relative = cloudPath(input);
    return this.transaction(() => {
      const current = this.entry(id, relative);
      this.expect(current, revision);
      if (current?.kind === "folder") return { id: current.id, revision: current.revision, path: relative, kind: "folder", hash: null, editable: false, size: 0 };
      if (current) throw new CloudError(409, "A file already uses that name.");
      this.parents(project, relative, user);
      return { ...this.record(project, null, relative, "folder", null, null, user, "created"), size: 0 };
    });
  }

  writeFile(project, user, relative, bytes, revision, action, entryId) {
    const current = this.entry(project.id, relative);
    this.expect(current, revision);
    if (current?.kind === "folder") throw new CloudError(409, "A folder already uses that name.");
    const hash = digest(bytes);
    const source = textOf(relative, bytes);
    if (current?.hash === hash && !action) return { entry: { id: current.id, path: relative, hash,
      kind: "file", revision: current.revision, editable: source !== null, size: bytes.byteLength } };
    let yState = null;
    let update;
    if (source !== null) {
      const doc = new Y.Doc();
      try {
        const text = doc.getText("source");
        if (current?.y_state) Y.applyUpdate(doc, current.y_state);
        const vector = Y.encodeStateVector(doc);
        patchText(text, source);
        yState = Y.encodeStateAsUpdate(doc);
        if (yState.byteLength > maxCloudDocumentBytes) throw new CloudError(413, "This live document has reached its revision limit.");
        if (current?.y_state) update = Y.encodeStateAsUpdate(doc, vector);
      } finally {
        doc.destroy();
      }
    }
    this.blob(hash, bytes, project);
    this.parents(project, relative, user);
    const entry = this.record(project, current, relative, "file", hash, yState, user, action ?? (current ? "edited" : "created"), entryId);
    return { entry: { ...entry, size: bytes.byteLength }, update };
  }

  putFile(id, user, relative, bytes, revision) {
    const project = this.project(id, user, "editor");
    return this.transaction(() => this.writeFile(project, user, cloudPath(relative), bytes, revision));
  }

  download(id, user, input, revision) {
    this.project(id, user);
    const relative = cloudPath(input);
    const current = this.entry(id, relative);
    if (revision !== undefined) this.expect(current, revision);
    if (current?.kind !== "file") throw new CloudError(404, "File not found.");
    return this.get("SELECT bytes FROM blobs WHERE hash = ?", current.hash).bytes;
  }

  deleteEntry(id, user, input, revision) {
    const project = this.project(id, user, "editor");
    const relative = cloudPath(input);
    return this.transaction(() => {
      const entry = this.entry(id, relative);
      this.expect(entry, revision);
      if (!entry) return null;
      if (entry.kind === "folder" && this.get(`SELECT 1 FROM entries
        WHERE project_id = ? AND substr(path_key, 1, ?) = ? LIMIT 1`, id, keyOf(relative).length + 1, keyOf(relative) + "/")) {
        throw new CloudError(409, "Move or remove the contents of this folder first.");
      }
      return this.record(project, entry, relative, entry.kind, entry.hash, null, user, "deleted");
    });
  }

  renameEntry(id, user, input, destination, revision) {
    const project = this.project(id, user, "editor");
    const from = cloudPath(input);
    const to = cloudPath(destination);
    return this.transaction(() => {
      const entry = this.entry(id, from);
      this.expect(entry, revision);
      if (!entry) throw new CloudError(404, "File not found.");
      if (to === from) return;
      if (keyOf(to).startsWith(keyOf(from) + "/")) throw new CloudError(400, "Choose a destination outside the original folder.");
      const moving = this.all(`SELECT * FROM entries WHERE project_id = ?
        AND (id = ? OR substr(path, 1, ?) = ?) ORDER BY length(path)`, id, entry.id, from.length + 1, from + "/");
      const movingIds = new Set(moving.map(item => item.id));
      const targets = moving.map(item => cloudPath(to + item.path.slice(from.length)));
      for (const target of targets) {
        const occupied = this.get("SELECT id FROM entries WHERE project_id = ? AND path_key = ?", id, keyOf(target));
        if (occupied && !movingIds.has(occupied.id)) throw new CloudError(409, "The destination already exists.");
      }
      this.parents(project, to, user);
      moving.forEach((item, index) => {
        const relative = targets[index];
        const state = item.kind === "file" && editableCloudPath(relative) ? item.y_state : null;
        this.record(project, item, relative, item.kind, item.hash, state, user, "renamed");
      });
    });
  }

  history(id, user, entryId, before = Number.MAX_SAFE_INTEGER) {
    this.project(id, user);
    return this.all(`SELECT v.id, v.entry_id AS entryId, v.path, v.kind, v.action, v.at, u.name AS actor,
      v.hash IS NOT NULL AS hasContent, COALESCE(b.size, 0) AS size
      FROM versions v JOIN users u ON v.actor_id = u.id LEFT JOIN blobs b ON v.hash = b.hash
      WHERE v.project_id = ? AND v.id < ? AND (? IS NULL OR v.entry_id = ?)
      ORDER BY v.id DESC LIMIT 50`, id, before, entryId, entryId).map(row => ({ ...row, hasContent: !!row.hasContent }));
  }

  version(id, user, version) {
    this.project(id, user);
    const revision = this.get("SELECT * FROM versions WHERE project_id = ? AND id = ?", id, version);
    if (!revision) throw new CloudError(404, "Version not found.");
    return revision;
  }

  versionBytes(id, user, version) {
    const revision = this.version(id, user, version);
    if (!revision.hash) throw new CloudError(404, "This version has no file content.");
    return { path: revision.path, bytes: this.get("SELECT bytes FROM blobs WHERE hash = ?", revision.hash).bytes };
  }

  restore(id, user, version, expected) {
    const project = this.project(id, user, "editor");
    const previous = this.version(id, user, version);
    return this.transaction(() => {
      const current = this.get("SELECT * FROM entries WHERE project_id = ? AND id = ?", id, previous.entry_id);
      this.expect(current, expected);
      const relative = current?.path ?? previous.path;
      if (!current && this.entry(id, relative)) throw new CloudError(409, "A different item now uses this path.");
      if (previous.kind === "folder") {
        this.parents(project, relative, user);
        return { entry: this.record(project, current, relative, "folder", null, null, user, "restored", previous.entry_id) };
      }
      const { bytes } = this.get("SELECT bytes FROM blobs WHERE hash = ?", previous.hash);
      return this.writeFile(project, user, relative, bytes, expected, "restored", previous.entry_id);
    });
  }

  document(id, user, entryId) {
    const project = this.project(id, user);
    const entry = this.get("SELECT * FROM entries WHERE project_id = ? AND id = ?", id, entryId);
    if (entry?.kind !== "file" || !entry.y_state || !editableCloudPath(entry.path)) {
      throw new CloudError(404, "This file is unavailable for live editing.");
    }
    return { project, entry };
  }

  editDocument(id, user, entryId, update) {
    const { project, entry } = this.document(id, user, entryId);
    if (project.role === "viewer") throw new CloudError(403, "You have view-only access.");
    const doc = new Y.Doc();
    try {
      const text = doc.getText("source");
      Y.applyUpdate(doc, entry.y_state);
      try {
        Y.applyUpdate(doc, update);
        if (doc.share.size !== 1 || doc.store.pendingStructs || doc.store.pendingDs ||
            text.toDelta().some(part => typeof part.insert !== "string" || part.attributes)) throw Error();
      } catch {
        throw new CloudError(400, "The live document update is invalid. Reopen the file to synchronize.");
      }
      const previous = this.get("SELECT bytes FROM blobs WHERE hash = ?", entry.hash).bytes;
      const content = text.toString();
      const bytes = Buffer.from(Buffer.from(previous).includes("\r\n") ? content.replace(/\n/g, "\r\n") : content);
      const yState = Y.encodeStateAsUpdate(doc);
      if (bytes.byteLength > maxCloudSourceBytes || yState.byteLength > maxCloudDocumentBytes) {
        throw new CloudError(413, "This live document exceeds its size limit.");
      }
      const hash = digest(bytes);
      this.transaction(() => {
        if (hash !== entry.hash) {
          this.blob(hash, bytes, project);
          this.record(project, entry, entry.path, "file", hash, yState, user, "edited");
        } else {
          this.run("UPDATE entries SET y_state = ? WHERE id = ?", yState, entryId);
        }
      });
    } finally {
      doc.destroy();
    }
  }
}
