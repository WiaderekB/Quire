import assert from "node:assert/strict";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import WebSocket from "ws";
import * as Y from "yjs";
import { CloudClient, downloadCloudProject, syncCloudMirror, writeCloudBaseline } from "../desktop/cloud.mjs";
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

function live(origin, token, project, entry) {
  const address = new URL("/api/live", origin);
  address.protocol = "ws:";
  address.searchParams.set("project", project);
  address.searchParams.set("entry", entry);
  const socket = new WebSocket(address, { headers: { Origin: origin, Cookie: `${sessionCookie}=${token}` } });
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

  const sessions = [a, b, c].map(user => live(cloud.url, user.token, project.id, source.id));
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
