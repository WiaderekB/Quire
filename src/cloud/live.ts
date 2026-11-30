import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import type { ProjectRole } from "../../shared/cloud.mjs";

export type Person = { id: string; name: string; path: string; color: string };
type Events = {
  ready: (role: ProjectRole) => void;
  role: (role: ProjectRole) => void;
  status: (label: string, error?: boolean) => void;
  people: (active: Person[]) => void;
  project: () => void;
};
type Message =
  | { type: "ready"; role: ProjectRole; update: string }
  | { type: "role"; role: ProjectRole }
  | { type: "update"; update: string }
  | { type: "presence"; clientId: number; clock: number; state: unknown }
  | { type: "people"; active: Person[] }
  | { type: "project" }
  | { type: "saved"; sequence: number }
  | { type: "rejected"; sequence: number; status: number; message: string }
  | { type: "error"; status: number; message: string };

const incoming = Symbol("cloud update");
const bytes = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));

function encode(update: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < update.length; offset += 8192) {
    binary += String.fromCharCode(...update.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export class LiveFile {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText("source");
  readonly awareness = new Awareness(this.doc);
  private queued: Uint8Array[] = [];
  private flight?: { sequence: number; update: Uint8Array };
  private socket?: WebSocket;
  private timer = 0;
  private attempts = 0;
  private sequence = 0;
  private online = false;
  private opened = false;
  private stopped = false;
  private rejected = false;
  private unavailable = false;

  constructor(private readonly project: string, private readonly entry: string, private readonly events: Events) {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === incoming) return;
      this.queued.push(update);
      if (this.rejected || this.unavailable) return;
      this.events.status(this.online ? "Saving…" : "Reconnecting · edits pending");
      if (!this.timer && this.online) this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.flush();
      }, 140);
    });
    this.awareness.on("update", ({ added, updated }: { added: number[]; updated: number[] }, origin: unknown) => {
      if (origin !== incoming && [...added, ...updated].includes(this.doc.clientID)) this.sendCursor();
    });
    this.connect();
  }

  get dirty() { return !!(this.flight || this.queued.length); }

  private send(data: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(data));
  }

  private sendCursor() {
    if (this.online) this.send({
      type: "presence", clientId: this.doc.clientID, cursor: this.awareness.getLocalState()?.cursor ?? null,
    });
  }

  flush() {
    if (!this.online || this.rejected || this.flight || !this.queued.length) return;
    const update = Y.mergeUpdates(this.queued);
    this.queued = [];
    this.flight = { sequence: ++this.sequence, update };
    this.send({ type: "update", sequence: this.sequence, update: encode(update) });
  }

  retry() {
    this.rejected = false;
    if (this.unavailable) {
      this.unavailable = false;
      this.connect();
    } else {
      this.events.status(this.online ? "Saving…" : "Reconnecting…");
      this.flush();
    }
  }

  private connect() {
    if (this.stopped || this.unavailable) return;
    const url = new URL("/api/live", location.origin);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("project", this.project);
    url.searchParams.set("entry", this.entry);
    const socket = this.socket = new WebSocket(url);
    socket.addEventListener("message", event => {
      if (socket !== this.socket || this.stopped) return;
      try { this.receive(JSON.parse(event.data as string) as Message); }
      catch {
        this.events.status("Live editing was interrupted. Reconnecting…", true);
        socket.close();
      }
    });
    socket.addEventListener("close", () => {
      if (socket !== this.socket || this.stopped) return;
      this.online = false;
      if (this.flight) this.queued.unshift(this.flight.update);
      this.flight = undefined;
      removeAwarenessStates(this.awareness, [...this.awareness.getStates().keys()].filter(id => id !== this.doc.clientID), incoming);
      this.events.people([]);
      if (this.unavailable) return;
      this.events.status(this.dirty ? "Reconnecting · edits pending" : "Reconnecting…");
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        this.timer = 0;
        this.connect();
      }, Math.min(900 * 2 ** this.attempts++, 15_000));
    });
  }

  private receive(message: Message) {
    switch (message.type) {
      case "ready": {
        Y.applyUpdate(this.doc, bytes(message.update), incoming);
        this.online = true;
        this.attempts = 0;
        if (!this.opened) {
          this.opened = true;
          this.events.ready(message.role);
        } else this.events.role(message.role);
        this.events.status(this.dirty ? "Saving…" : message.role === "viewer" ? "View only" : "All changes saved");
        this.sendCursor();
        this.flush();
        break;
      }
      case "role": this.events.role(message.role); break;
      case "update": Y.applyUpdate(this.doc, bytes(message.update), incoming); break;
      case "presence": {
        const state = createEncoder();
        writeVarUint(state, 1);
        writeVarUint(state, message.clientId);
        writeVarUint(state, message.clock);
        writeVarString(state, JSON.stringify(message.state));
        applyAwarenessUpdate(this.awareness, toUint8Array(state), incoming);
        break;
      }
      case "people": this.events.people(message.active); break;
      case "project": this.events.project(); break;
      case "saved":
        if (this.flight?.sequence === message.sequence) {
          this.flight = undefined;
          if (this.dirty) this.flush();
          else this.events.status("All changes saved");
        }
        break;
      case "rejected":
        if (this.flight?.sequence === message.sequence) {
          this.queued.unshift(this.flight.update);
          this.flight = undefined;
        }
        this.rejected = true;
        this.events.status(message.message, true);
        break;
      case "error":
        this.unavailable = true;
        this.events.role("viewer");
        this.events.status(message.message, true);
        this.socket?.close();
        break;
    }
  }

  destroy() {
    this.stopped = true;
    this.online = false;
    clearTimeout(this.timer);
    this.socket?.close();
    this.doc.destroy();
  }
}
