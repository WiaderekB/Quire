import assert from "node:assert/strict";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import WebSocket from "ws";
import * as Y from "yjs";
import { CloudClient, downloadCloudProject, refreshCloudCache, syncCloudMirror, writeCloudBaseline } from "../desktop/cloud.mjs";
import { createCloudServer } from "../server/app.mjs";
import { CloudStore } from "../server/store.mjs";
import { cloudQuota, cloudDeepLink, parseCloudDeepLink, sessionCookie } from "../shared/cloud.mjs";

const password = "example-passphrase-for-tests";
const admin = { email: "admin@example.test", name: "Admin", password };
const owner = { email: "owner@example.test", name: "Owner", password };
const editor = { email: "editor@example.test", name: "Editor", password };
const viewer = { email: "viewer@example.test", name: "Viewer", password };

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "quire-cloud-test-"));
  const directory = path.join(root, "data");
  let cloud;
  t.after(async () => {
    await cloud?.close();
    await rm(root, { force: true, recursive: true });
  });
  async function start() {
    cloud = createCloudServer({ directory, admin, reportError: error => assert.fail(error.stack) });
    cloud.server.listen(0, "127.0.0.1");
    await once(cloud.server, "listening");
    return "http://127.0.0.1:" + cloud.server.address().port;
  }
  const url = await start();
  return {
    root, url,
    async restart() {
      await cloud.close();
      cloud = undefined;
      return start();
    },
  };
}

async function login(origin, user) {
  const client = new CloudClient(origin);
  const result = await client.signIn(user.email, user.password);
  return { client, ...result };
}

function live(origin, token, project, entry, transport) {
  const address = new URL("/api/live", origin);
  address.protocol = "ws:";
  address.searchParams.set("project", project);
  address.searchParams.set("entry", entry);
  const socket = transport ?? new WebSocket(address, { headers: { Origin: origin, Cookie: `${sessionCookie}=${token}` } });
  const messages = [];
  socket.on("error", () => {});
  socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
  return {
    close: () => socket.close(),
    send: payload => socket.send(JSON.stringify(payload)),
    async take(type, predicate = () => true) {
      const until = Date.now() + 4500;
      while (Date.now() < until) {
        const index = messages.findIndex(message => message.type === type && predicate(message));
        if (index >= 0) return messages.splice(index, 1)[0];
        await delay(10);
      }
      assert.fail(`Missing live message ${type}. Received: ${messages.map(message => message.type).join(", ")}`);
    },
  };
}

test("cloud accounts, sharing, live cursor identity and durable concurrent edits", async t => {
  const cloud = await fixture(t);
  const root = await login(cloud.url, admin);
  assert.equal(root.account.role, "superuser");
  for (const [user, role] of [[owner, "user"], [editor, "pro"], [viewer, "user"]]) {
    await root.client.json("admin/users", "POST", { ...user, role });
  }
  const a = await login(cloud.url, owner);
  const b = await login(cloud.url, editor);
  const c = await login(cloud.url, viewer);
  assert.equal(a.account.quotaBytes, cloudQuota);
  assert.equal(b.account.quotaBytes, null);
  await assert.rejects(a.client.request("admin/users"), { status: 403 });
  const project = await a.client.create("Field notes");
  const source = await a.client.put(project.id, { path: "main.tex", kind: "file" }, null, Buffer.from("Field notes\r\n"));
  await assert.rejects(b.client.project(project.id), { status: 404 });
  await a.client.json(`projects/${project.id}/members`, "POST", { email: editor.email, role: "editor" });
  await a.client.json(`projects/${project.id}/members`, "POST", { email: viewer.email, role: "viewer" });
  assert.equal((await root.client.project(project.id)).role, "owner");
  assert.equal((await c.client.project(project.id)).role, "viewer");
  await assert.rejects(c.client.put(project.id, source, source, Buffer.from("changed")), { status: 403 });
  const browser = await fetch(cloud.url + "/api/session", {
    method: "POST", headers: { Origin: cloud.url, "Content-Type": "application/json" },
    body: JSON.stringify({ email: viewer.email, password }),
  });
  assert.equal(browser.status, 200);
  assert.equal((await browser.json()).token, undefined);
  assert.match(browser.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  assert.equal((await fetch(cloud.url + "/api/session", {
    method: "DELETE", headers: { Origin: "https://other.example.test", Cookie: `${sessionCookie}=${c.token}` },
  })).status, 403);

  const sessions = [a, b, c].map((user, index) => live(cloud.url, user.token, project.id, source.id,
    index === 0 ? user.client.connect(project.id, source.id) : undefined));
  try {
    const docs = sessions.map(() => new Y.Doc());
    t.after(() => docs.forEach(doc => doc.destroy()));
    for (const [index, peer] of sessions.entries()) {
      const ready = await peer.take("ready");
      const doc = docs[index];
      const text = doc.getText("source");
      Y.applyUpdate(doc, Buffer.from(ready.update, "base64"));
      assert.equal(text.toString(), "Field notes\n");
      assert.equal(ready.role, ["owner", "editor", "viewer"][index]);
    }
    const [first, second, readonly] = docs;
    const pos = Y.createRelativePositionFromTypeIndex(first.getText("source"), 6);
    sessions[0].send({ type: "presence", clientId: first.clientID, cursor: { anchor: pos, head: pos }, user: "Impostor" });
    const presence = await sessions[1].take("presence", message => message.clientId === first.clientID);
    assert.equal(presence.state.user.name, owner.name);
    await sessions[1].take("people", message => message.active.length === 3);
    for (const [index, doc] of docs.entries()) {
      const vector = Y.encodeStateVector(doc);
      doc.getText("source").insert(index === 1 ? 11 : 0, ["Shared ", " together", "Blocked "][index]);
      sessions[index].send({ type: "update", sequence: 1, update: Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64") });
    }
    await sessions[0].take("saved");
    await sessions[1].take("saved");
    assert.equal((await sessions[2].take("rejected")).status, 403);
    const fromSecond = await sessions[0].take("update");
    const fromFirst = await sessions[1].take("update");
    Y.applyUpdate(first, Buffer.from(fromSecond.update, "base64"));
    Y.applyUpdate(second, Buffer.from(fromFirst.update, "base64"));
    assert.equal(first.getText("source").toString(), "Shared Field notes together\n");
    assert.equal(first.getText("source").toString(), second.getText("source").toString());
    assert.ok(readonly);
    const route = `projects/${project.id}/history`;
    const revisions = (await a.client.request(route)).versions;
    assert.equal(revisions.length, 3);
    assert.deepEqual(new Set(revisions.slice(0, 2).map(version => version.actor)), new Set([owner.name, editor.name]));
    const before = (await a.client.project(project.id)).entries[0];
    assert.equal((await a.client.download(project.id, before)).toString(), "Shared Field notes together\r\n");
    await a.client.request(route + "/" + source.revision + "?revision=" + before.revision, { method: "POST" });
    Y.applyUpdate(first, Buffer.from((await sessions[0].take("update")).update, "base64"));
    assert.equal(first.getText("source").toString(), "Field notes\n");
    await a.client.request(`projects/${project.id}/members/${b.account.id}`, { method: "DELETE" });
    assert.equal((await sessions[1].take("error")).status, 404);
  } finally {
    sessions.forEach(peer => peer.close());
  }
  const restarted = new CloudClient(await cloud.restart(), a.token);
  const saved = await restarted.project(project.id);
  assert.equal((await restarted.download(saved.id, saved.entries[0])).toString(), "Field notes\r\n");
  assert.equal((await restarted.request(`projects/${project.id}/history`)).versions[0].action, "restored");
});

test("mirrors move data both ways and preserve independently edited files", async t => {
  const { root, url } = await fixture(t);
  const { client } = await login(url, admin);
  const project = await client.create("Coastal survey");
  const local = path.join(root, "local");
  const other = path.join(root, "other");
  const baseline = path.join(root, "cache", "mirror.json");
  await mkdir(path.join(local, "figures"), { recursive: true });
  await mkdir(path.join(local, "notes"));
  await mkdir(path.join(local, ".git"));
  await mkdir(other);
  await writeFile(path.join(local, "main.tex"), "original");
  await writeFile(path.join(local, "figures", "image.png"), Buffer.from([0, 4, 23, 255]));
  await writeFile(path.join(local, ".git", "config"), "private");
  const mirror = { root: await realpath(local), cloud: { id: project.id } };
  assert.deepEqual(await syncCloudMirror(client, mirror, baseline), { incoming: false, conflicts: [], skipped: [], retry: false });
  const manifest = await client.project(project.id);
  assert.deepEqual(manifest.entries.map(entry => entry.path), ["figures", "figures/image.png", "main.tex", "notes"]);
  const downloaded = await downloadCloudProject(client, manifest, other);
  assert.equal(downloaded.size, 4);
  assert.equal((await lstat(path.join(other, "notes"))).isDirectory(), true);
  assert.deepEqual(await readFile(path.join(other, "figures", "image.png")), Buffer.from([0, 4, 23, 255]));
  await writeCloudBaseline(path.join(root, "second.json"), downloaded);
  const main = manifest.entries.find(entry => entry.path === "main.tex");
  await writeFile(path.join(local, "main.tex"), "edited while offline");
  await client.put(project.id, main, main, Buffer.from("cloud edit"));
  const sync = await syncCloudMirror(client, mirror, baseline);
  assert.equal(sync.incoming, true);
  assert.deepEqual(sync.conflicts, ["main (local conflict).tex"]);
  assert.equal(await readFile(path.join(local, "main.tex"), "utf8"), "cloud edit");
  assert.equal(await readFile(path.join(local, sync.conflicts[0]), "utf8"), "edited while offline");
  await syncCloudMirror(client, mirror, baseline);
  assert.ok((await client.project(project.id)).entries.some(entry => entry.path === sync.conflicts[0]));
  await rm(path.join(local, "main.tex"));
  await syncCloudMirror(client, mirror, baseline);
  assert.ok(!(await client.project(project.id)).entries.some(entry => entry.path === main.path));
  const revisions = (await client.request(`projects/${project.id}/history?entry=${main.id}`)).versions;
  assert.equal(revisions[0].action, "deleted");
  await client.request(`projects/${project.id}/history/${main.revision}?revision=new`, { method: "POST" });
  await syncCloudMirror(client, mirror, baseline);
  assert.equal(await readFile(path.join(local, "main.tex"), "utf8"), "original");
});

test("deep links accept cloud project paths and trusted transport schemes", () => {
  const project = "40dea03b-8672-4ab6-9bed-51c21fee74a6";
  const link = cloudDeepLink("http://localhost:8787", project, "sections/paper.tex");
  assert.deepEqual(parseCloudDeepLink(link), { origin: "http://localhost:8787", project, file: "sections/paper.tex" });
  assert.equal(parseCloudDeepLink(cloudDeepLink("https://cloud.example.test", project, "main.tex", true)).copy, true);
  assert.equal(parseCloudDeepLink(cloudDeepLink("https://cloud.example.test", project, "../outside")), null);
  assert.equal(parseCloudDeepLink(cloudDeepLink("http://cloud.example.test", project)), null);
  assert.equal(parseCloudDeepLink(cloudDeepLink("file:///tmp/", project)), null);
});

test("storage quotas include retained versions and follow the owner's role", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "quire-cloud-quota-"));
  const store = new CloudStore(directory, admin);
  t.after(async () => {
    store.close();
    await rm(directory, { force: true, recursive: true });
  });
  const root = store.authenticate((await store.login(admin.email, password)).token);
  const created = await store.createUser({ ...owner, role: "user" });
  const user = store.authenticate((await store.login(owner.email, password)).token);
  const project = store.createProject("Near capacity", user);
  const first = store.putFile(project.id, user, "main.tex", Buffer.from("a"), null).entry;
  // Represent an existing large archive without writing a gigabyte in the test.
  store.run("UPDATE blobs SET size = ? WHERE hash = ?", cloudQuota - 1, first.hash);
  assert.throws(() => store.putFile(project.id, user, first.path, Buffer.from("ab"), first.revision), { status: 413 });
  assert.equal(store.manifest(project.id, user).entries[0].revision, first.revision);
  await store.updateUser(created.id, root, { role: "pro", active: true });
  const accepted = store.putFile(project.id, user, first.path, Buffer.from("ab"), first.revision).entry;
  assert.equal(store.history(project.id, user, first.id).length, 2);
  assert.equal(store.usage(user.id), cloudQuota + 1);
  assert.equal(store.manifest(project.id, user).entries[0].revision, accepted.revision);
});

test("desktop sign-in exchanges an approved browser code once", async t => {
  const { url } = await fixture(t);
  const { token } = await login(url, admin);
  const app = new CloudClient(url);
  const grant = await app.beginSignIn();
  const declined = await app.beginSignIn();
  assert.match(grant.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await app.pollSignIn(grant.key)).status, "pending");
  const browser = (code, approve, origin = url) => fetch(url + "/api/device/approve", {
    method: "POST", headers: { Cookie: sessionCookie + "=" + token, Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ code, approve }),
  });
  assert.equal((await browser(grant.code, true, "https://other.example.test")).status, 403);
  assert.equal((await browser(grant.code, true)).status, 200);
  assert.equal((await browser(grant.code, true)).status, 404);
  assert.equal((await browser(declined.code, false)).status, 200);
  await delay(grant.interval + 15);
  const approved = await app.pollSignIn(grant.key);
  assert.equal(approved.status, "approved");
  assert.equal(app.useSession(approved).account.email, admin.email);
  assert.equal((await app.account()).email, admin.email);
  assert.equal((await app.pollSignIn(grant.key)).status, "expired");
  assert.deepEqual(await app.pollSignIn(declined.key), { status: "denied" });
});

test("cloud organization is personal and Trash keeps the project and its versions", async t => {
  const { url, restart } = await fixture(t);
  const { client: root } = await login(url, admin);
  await root.json("admin/users", "POST", owner);
  await root.json("admin/users", "POST", viewer);
  const a = await login(url, owner);
  const b = await login(url, viewer);
  const project = await a.client.create("Seminar notes");
  const source = await a.client.put(project.id, { path: "sections/main.tex", kind: "file" }, null, Buffer.from("chapter"));
  await a.client.json("projects/" + project.id + "/members", "POST", { email: viewer.email, role: "viewer" });
  const folder = await b.client.json("library/folders", "POST", { name: "Personal" });
  const nested = await b.client.json("library/folders", "POST", { name: "Lessons", folderId: folder.id });
  const action = (client, ids, name, details = {}) => client.json("library", "PATCH", { ids, action: name, ...details });
  await assert.rejects(action(b.client, [folder.id], "move", { folderId: nested.id }), { status: 400 });
  await assert.rejects(action(a.client, [project.id], "move", { folderId: folder.id }), { status: 404 });
  await action(b.client, [project.id], "move", { folderId: nested.id });
  await action(b.client, [project.id, nested.id], "star", { starred: true });
  await b.client.remember(project.id);
  assert.equal((await a.client.request("library")).projects[0].folderId, null);
  assert.equal((await a.client.request("library")).projects[0].starred, false);
  const shared = (await b.client.request("library")).projects[0];
  assert.equal(shared.folderId, nested.id);
  assert.equal(shared.starred, true);
  assert.equal(shared.owned, false);
  assert.equal(shared.shared, true);
  assert.ok(shared.openedAt > 0);
  await assert.rejects(action(b.client, [project.id], "trash"), { status: 403 });
  const copy = await b.client.json("projects/" + project.id + "/copy", "POST", { name: "My copy", folderId: folder.id });
  assert.equal(copy.role, "owner");
  assert.equal((await b.client.download(copy.id, copy.entries.find(item => item.kind === "file"))).toString(), "chapter");
  const zip = await b.client.request("projects/" + copy.id + "/archive", {}, true);
  assert.equal(zip.subarray(0, 4).toString("hex"), "504b0304");
  assert.ok(zip.includes("sections/main.tex"));
  await action(a.client, [project.id], "trash");
  assert.equal((await a.client.projects()).length, 0);
  await assert.rejects(b.client.project(project.id), { status: 410 });
  const restarted = new CloudClient(await restart(), a.token);
  assert.ok((await restarted.request("library")).projects[0].trashedAt);
  await action(restarted, [project.id], "restore");
  assert.equal((await restarted.project(project.id)).entries.find(item => item.id === source.id).revision, source.revision);
  await restarted.remove(project.id, source);
  const history = "projects/" + project.id + "/history";
  const removed = (await restarted.request(history + "?deleted=1")).versions;
  assert.deepEqual(removed.map(version => version.path), [source.path]);
  await restarted.request(history + "/" + removed[0].id + "?revision=new", { method: "POST" });
  assert.deepEqual((await restarted.request(history + "?deleted=1")).versions, []);
  const restored = (await restarted.project(project.id)).entries.find(item => item.id === source.id);
  assert.equal((await restarted.download(project.id, restored)).toString(), "chapter");
});

test("the native online cache follows server revisions and file moves", async t => {
  const { url, root } = await fixture(t);
  const { client } = await login(url, admin);
  const project = await client.create("Online project");
  const relative = "sections/main.tex";
  const first = await client.put(project.id, { path: relative, kind: "file" }, null, Buffer.from("first version"));
  const snapshot = await client.project(project.id);
  const active = await client.put(project.id, first, first, Buffer.from("new version"));
  const directory = path.join(await realpath(root), "online");
  await mkdir(directory);
  const cache = new Map();
  await refreshCloudCache(client, snapshot, directory, cache);
  assert.equal(await readFile(path.join(directory, relative), "utf8"), "first version");
  await client.rename(project.id, active, "main.tex");
  await refreshCloudCache(client, await client.project(project.id), directory, cache);
  await assert.rejects(lstat(path.join(directory, relative)), { code: "ENOENT" });
  assert.equal(await readFile(path.join(directory, "main.tex"), "utf8"), "new version");
});

test("the library migration preserves projects and file histories from earlier servers", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "quire-legacy-cloud-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const legacy = new CloudStore(directory, admin);
  const session = await legacy.login(admin.email, password);
  const user = legacy.authenticate(session.token);
  const project = legacy.createProject("Existing project", user);
  const entry = legacy.putFile(project.id, user, "main.tex", Buffer.from("existing source"), null).entry;
  legacy.db.exec("ALTER TABLE projects DROP COLUMN deleted_at");
  legacy.close();
  const upgraded = new CloudStore(directory);
  try {
    const account = upgraded.authenticate(session.token);
    assert.equal(upgraded.library(account).projects[0].trashedAt, null);
    assert.equal(upgraded.history(project.id, account, entry.id)[0].id, entry.revision);
    assert.equal(Buffer.from(upgraded.download(project.id, account, entry.path)).toString(), "existing source");
  } finally {
    upgraded.close();
  }
});
