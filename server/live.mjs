import { WebSocket, WebSocketServer } from "ws";
import { isCloudId, maxCloudDocumentBytes } from "../shared/cloud.mjs";
import { CloudError } from "./store.mjs";

const colors = [
  "#4f7cff", "#b36aff", "#d25890", "#19876c", "#aa6334", "#297ea6", "#c54e4e", "#627238",
];

function colorOf(id) {
  const index = Number.parseInt(id.slice(-4), 16) % colors.length;
  return { color: colors[index], colorLight: colors[index] + "35" };
}

function validPosition(position) {
  const id = value => value === null || (Number.isInteger(value?.client) && value.client >= 0 &&
    Number.isSafeInteger(value?.clock) && value.clock >= 0);
  return position?.tname === "source" && position.type === null && id(position.item) &&
    Number.isSafeInteger(position.assoc);
}

function send(socket, data) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 2 * maxCloudDocumentBytes) {
    socket.close(1013, "Reconnect to resume editing");
    return;
  }
  socket.send(JSON.stringify(data));
}

export function liveDocuments(server, store, { allowedOrigin, identify, reportError }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: Math.ceil(maxCloudDocumentBytes * 4 / 3) + 4096 });
  const clients = new Map();
  const presenceClock = new Map();

  function tick(clientId) {
    const clock = (presenceClock.get(clientId) ?? 0) + 1;
    presenceClock.set(clientId, clock);
    return clock;
  }

  function group(project) {
    return [...clients.values()].filter(client => client.project === project);
  }

  function cursors(client, state) {
    if (!client.clientId) return;
    const message = { type: "presence", clientId: client.clientId, clock: tick(client.clientId), state };
    for (const peer of group(client.project)) {
      if (peer !== client && peer.entry === client.entry) send(peer.socket, message);
    }
  }

  function people(project) {
    const clientsInProject = group(project);
    const active = clientsInProject.map(client => ({
      id: client.user.id, name: client.user.name, path: client.path, ...colorOf(client.user.id),
    }));
    for (const client of clientsInProject) send(client.socket, { type: "people", active });
  }

  function enforce(client) {
    const user = store.authenticate(client.token);
    const { project, entry } = store.document(client.project, user, client.entry);
    if (client.role !== project.role) send(client.socket, { type: "role", role: project.role });
    client.user = user;
    client.role = project.role;
    client.path = entry.path;
    return user;
  }

  function revalidate(projectId) {
    for (const client of clients.values()) {
      if (projectId && client.project !== projectId) continue;
      try { enforce(client); } catch (error) {
        send(client.socket, { type: "error", message: error.message, status: error.status });
        disconnect(client);
        client.socket.close(1008, "Access ended");
      }
    }
  }

  function disconnect(client) {
    if (!clients.delete(client.socket)) return;
    cursors(client, null);
    people(client.project);
    if (client.clientId) {
      // A reconnect keeps its awareness clock for the lifetime of other peers.
      const key = client.clientId;
      setTimeout(() => {
        if (![...clients.values()].some(peer => peer.clientId === key)) presenceClock.delete(key);
      }, 60_000).unref();
    }
  }

  function change(projectId, result) {
    revalidate(projectId);
    for (const peer of group(projectId)) {
      send(peer.socket, { type: "project" });
      if (result?.update && peer.entry === result.entry.id) {
        send(peer.socket, { type: "update", update: Buffer.from(result.update).toString("base64") });
      }
    }
    people(projectId);
  }

  function receive(client, raw) {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { throw new CloudError(400, "Invalid live message."); }
    if (!message || typeof message !== "object") throw new CloudError(400, "Invalid live message.");
    const user = enforce(client);
    if (message.type === "presence") {
      const { clientId, cursor } = message;
      if (!Number.isInteger(clientId) || clientId <= 0 || clientId > 0xffffffff ||
          (client.clientId && client.clientId !== clientId) ||
          group(client.project).some(peer => peer !== client && peer.clientId === clientId) ||
          raw.byteLength > 4096 || (cursor && (!validPosition(cursor.anchor) || !validPosition(cursor.head)))) {
        throw new CloudError(400, "Invalid cursor update.");
      }
      client.clientId = clientId;
      client.state = { user: { name: user.name, ...colorOf(user.id) }, cursor: cursor ?? null };
      cursors(client, client.state);
      return;
    }
    if (message.type !== "update" || !Number.isSafeInteger(message.sequence) || message.sequence < 1 ||
        typeof message.update !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(message.update)) {
      throw new CloudError(400, "Invalid live message.");
    }
    const update = Buffer.from(message.update, "base64");
    if (update.byteLength > maxCloudDocumentBytes) throw new CloudError(413, "This edit is too large to synchronize.");
    try {
      store.editDocument(client.project, user, client.entry, update);
    } catch (error) {
      if (!(error instanceof CloudError)) throw error;
      send(client.socket, { type: "rejected", sequence: message.sequence, message: error.message, status: error.status });
      return;
    }
    send(client.socket, { type: "saved", sequence: message.sequence });
    for (const peer of group(client.project)) {
      if (peer !== client && peer.entry === client.entry) send(peer.socket, { type: "update", update: message.update });
    }
  }

  server.on("upgrade", (request, socket, head) => {
    try {
      const url = new URL(request.url, "http://quire");
      const project = url.searchParams.get("project");
      const entry = url.searchParams.get("entry");
      if (url.pathname !== "/api/live" || !isCloudId(project) || !isCloudId(entry)) throw new CloudError(404, "Document not found.");
      if (!allowedOrigin(request)) throw new CloudError(403, "Open Quire Cloud from its own address.");
      const token = identify(request);
      const user = store.authenticate(token);
      const access = store.document(project, user, entry);
      wss.handleUpgrade(request, socket, head, ws => {
        const client = { project, entry, path: access.entry.path, socket: ws, token, user, role: access.project.role, alive: true };
        clients.set(ws, client);
        ws.on("error", () => disconnect(client));
        ws.on("close", () => disconnect(client));
        ws.on("pong", () => { client.alive = true; });
        ws.on("message", raw => {
          try { receive(client, raw); } catch (error) {
            if (!(error instanceof CloudError)) reportError(error);
            send(ws, { type: "error", message: error instanceof CloudError ? error.message : "Live editing was interrupted.", status: error.status ?? 500 });
            disconnect(client);
            ws.close(1008, "Live editing was interrupted");
          }
        });
        send(ws, { type: "ready", role: access.project.role, update: Buffer.from(access.entry.y_state).toString("base64") });
        for (const peer of group(project)) {
          if (peer !== client && peer.entry === entry && peer.clientId) {
            send(ws, { type: "presence", clientId: peer.clientId, clock: presenceClock.get(peer.clientId), state: peer.state });
          }
        }
        people(project);
      });
    } catch (error) {
      if (!(error instanceof CloudError)) reportError(error);
      socket.end(`HTTP/1.1 ${error.status ?? 500} Upgrade Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  });

  const heartbeat = setInterval(() => {
    revalidate();
    for (const client of clients.values()) {
      if (!client.alive) client.socket.terminate();
      else {
        client.alive = false;
        client.socket.ping();
      }
    }
  }, 20_000).unref();

  return {
    change,
    revalidate,
    close() {
      clearInterval(heartbeat);
      for (const { socket } of clients.values()) socket.terminate();
      wss.close();
    },
  };
}
