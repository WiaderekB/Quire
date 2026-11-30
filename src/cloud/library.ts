import { cloudDeepLink, cloudProjectUrl, cloudSize } from "../../shared/cloud.mjs";
import type { CloudFolder, CloudLibrary, CloudLibraryProject } from "../../shared/cloud.mjs";
import { field, select, value } from "../controls";
import { icon } from "../icons";
import type { Icon } from "../icons";
import { button, formDialog, iconLink, node, showCloudMenu, tool } from "./ui";
import type { MenuItem } from "./ui";

export const libraryTabs = [
  ["projects", "Projects", "folder"], ["shared", "Shared", "users"], ["recent", "Recent", "clock"],
  ["starred", "Starred", "star"], ["trash", "Trash", "trash"],
] as const;
export type LibraryTab = typeof libraryTabs[number][0];
type Item = (CloudLibraryProject & { kind: "project" }) | (CloudFolder & { kind: "folder" });
type Options = {
  data: (route: string, method: string, body: object) => Promise<unknown>;
  open: (project: CloudLibraryProject) => void;
  files: (project: CloudLibraryProject) => void;
  share: (project: CloudLibraryProject) => void;
  upload: (transfer: DataTransfer, folder: string | null, project?: CloudLibraryProject) => Promise<void>;
  refresh: () => Promise<void>;
  notify: (message: string, error?: boolean) => void;
};
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moveData = "application/x-quire-library";
const orderOptions = [["updated", "Last modified"], ["name", "Name"], ["size", "Size"]] as const;
type Order = typeof orderOptions[number][0];
let folderId: string | null = null;

export function currentLibraryFolder() { return folderId; }
export function resetLibraryFolder(id: string | null = null) { folderId = id; }

export function libraryView(content: HTMLElement, filter: HTMLInputElement, listing: CloudLibrary, tab: LibraryTab, options: Options) {
  const folders = new Map(listing.folders.map(folder => [folder.id, folder]));
  const all: Item[] = [
    ...listing.folders.map(folder => ({ ...folder, kind: "folder" as const })),
    ...listing.projects.map(project => ({ ...project, kind: "project" as const })),
  ];
  if (tab === "projects" && folderId && !folders.has(folderId)) folderId = null;
  let order: Order = orderOptions.find(([key]) => key === localStorage.getItem("quire-cloud-sort"))?.[0] ?? "updated";
  let layout = localStorage.getItem("quire-cloud-layout") === "grid" ? "grid" : "list";
  let selected = new Set<string>();
  let anchorId: string | undefined;
  let visible: Item[] = [];
  const rows = new Map<string, HTMLElement>();
  const header = node("header", "cloud-library-header");
  const title = node("div", "cloud-library-title");
  const actions = node("div", "cloud-library-actions");
  const table = node("div", "cloud-library-items");
  table.setAttribute("role", "list");
  header.append(title, actions);
  content.append(header, table);

  function hiddenByFolder(item: Item) {
    for (let parent = item.folderId; parent;) {
      const folder = folders.get(parent);
      if (!folder) break;
      if (folder.trashedAt) return true;
      parent = folder.folderId;
    }
    return false;
  }

  function collectionPath(id: string | null) {
    const path: CloudFolder[] = [];
    for (let parent = id; parent;) {
      const folder = folders.get(parent);
      if (!folder) break;
      path.unshift(folder);
      parent = folder.folderId;
    }
    return path;
  }

  function run(action: () => Promise<unknown>) {
    void action().catch(error => options.notify(error instanceof Error ? error.message : String(error), true));
  }

  async function change(ids: string[], action: string, values: object = {}) {
    try {
      for (let index = 0; index < ids.length; index += 250) {
        await options.data("library", "PATCH", { ids: ids.slice(index, index + 250), action, ...values });
      }
    } finally { await options.refresh(); }
  }

  function openFolder(id: string | null) {
    folderId = id;
    filter.value = "";
    const url = new URL("/", location.origin);
    if (id) url.searchParams.set("folder", id);
    window.history.replaceState(null, "", url);
    anchorId = undefined;
    filter.dispatchEvent(new Event("input"));
  }

  function open(item: Item) {
    if (item.trashedAt) return;
    if (item.kind === "folder") {
      if (tab !== "projects") {
        const url = new URL("/", location.origin);
        url.searchParams.set("folder", item.id);
        location.assign(url);
      } else openFolder(item.id);
    } else options.open(item);
  }

  function moveDialog(items: Item[]) {
    const ids = items.map(item => item.id);
    const locations: [string, string][] = [["", "Projects"]];
    const choices = listing.folders
      .filter(folder => !folder.trashedAt && !hiddenByFolder({ ...folder, kind: "folder" }))
      .map(folder => ({ id: folder.id, path: collectionPath(folder.id) }))
      .filter(folder => !folder.path.some(parent => ids.includes(parent.id)))
      .map(folder => [folder.id, folder.path.map(parent => parent.name).join(" / ")] as [string, string])
      .sort((a, b) => nameOrder.compare(a[1], b[1]));
    locations.push(...choices);
    formDialog("Move items", [select("Destination", "folder", locations, folderId ?? "")], "Move",
      fields => change(ids, "move", { folderId: value(fields, "folder") || null }));
  }

  function rename(item: Item) {
    formDialog("Rename", [field("Name", "name", { value: item.name, required: true, maxLength: 100 })], "Save",
      fields => change([item.id], "rename", { name: value(fields, "name") }));
  }

  function duplicate(item: CloudLibraryProject) {
    formDialog("Make a copy", [field("Name", "name", { value: item.name.slice(0, 90) + " copy", required: true, maxLength: 100 })],
      "Make copy", async fields => {
        await options.data("projects/" + item.id + "/copy", "POST", { name: value(fields, "name"), folderId: tab === "projects" ? folderId : null });
        await options.refresh();
        options.notify("Project copied");
      });
  }

  function remove(items: Item[], permanent: boolean) {
    const count = items.length === 1 ? "“" + items[0].name + "”" : items.length + " items";
    const title = permanent ? "Delete permanently?" : "Move to Trash?";
    const description = permanent
      ? count + " will be deleted permanently." +
        (items.some(item => item.kind === "project") ? " Project history will also be deleted." : "") +
        (items.some(item => item.kind === "folder") ? " Contents of folders return to Projects." : "")
      : count + " can be restored from Trash." +
        (items.some(item => item.kind === "project") ? " Collaborators lose access until restoration." : "");
    formDialog(title, [node("p", "", description)], permanent ? "Delete permanently" : "Move to Trash", async () => {
      await change(items.map(item => item.id), permanent ? "purge" : "trash");
      options.notify(permanent ? "Items deleted" : "Moved to Trash");
    });
  }

  function itemsMenu(items: Item[]): MenuItem[] {
    const one = items.length === 1 ? items[0] : undefined;
    const ids = items.map(item => item.id);
    if (tab === "trash") return [
      { label: "Restore", icon: "refresh", action: () => run(() => change(ids, "restore")) },
      { label: "Delete permanently…", icon: "trash", action: () => remove(items, true), danger: true },
    ];
    const menu: MenuItem[] = [];
    if (one?.kind === "folder") menu.push({ label: "Open folder", icon: "folderOpen", action: () => open(one) });
    if (one?.kind === "project") {
      menu.push(
        { label: "Open in Quire", icon: "desktop", href: cloudDeepLink(location.origin, one.id) },
        { label: "Open in browser", icon: "externalLink", href: cloudProjectUrl(location.origin, one.id) },
        { label: "Save a local copy", icon: "folderPlus", href: cloudDeepLink(location.origin, one.id, undefined, true) },
        { label: "Browse files", icon: "files", action: () => options.files(one) },
        { label: "Download ZIP", icon: "download", href: "/api/projects/" + one.id + "/archive" },
      );
      if (one.role === "owner") menu.push({ label: "Share…", icon: "share", action: () => options.share(one) });
      menu.push({ label: "Make a copy…", icon: "files", action: () => duplicate(one) });
    }
    if (one && (one.kind === "folder" || one.role === "owner")) {
      menu.push({ label: "Rename…", icon: "pencil", action: () => rename(one) });
    }
    const starred = items.every(item => item.starred);
    menu.push(
      { label: starred ? "Remove star" : "Add star", icon: starred ? "starred" : "star", action: () => run(() => change(ids, "star", { starred: !starred })) },
      { label: "Move to…", icon: "move", action: () => moveDialog(items) },
    );
    if (items.every(item => item.kind === "folder" || item.role === "owner")) {
      menu.push({ label: "Move to Trash…", icon: "trash", action: () => remove(items, false), danger: true });
    }
    return menu;
  }

  function selection() { return visible.filter(item => selected.has(item.id)); }

  function drawHeader() {
    title.replaceChildren();
    actions.replaceChildren();
    const items = selection();
    if (items.length) {
      title.append(
        tool("x", "Clear selection", () => { selected.clear(); drawSelection(); }),
        node("strong", "", items.length + " selected"),
      );
      const menu = itemsMenu(items);
      if (tab === "trash") {
        actions.append(tool("refresh", "Restore selected", () => run(() => change(items.map(item => item.id), "restore"))),
          tool("trash", "Delete permanently", () => remove(items, true)));
      } else {
        if (items.length === 1 && items[0].kind === "project") {
          const id = items[0].id;
          actions.append(iconLink("desktop", "Open in Quire", cloudDeepLink(location.origin, id)),
            iconLink("download", "Save a local copy", cloudDeepLink(location.origin, id, undefined, true)));
        }
        actions.append(tool("move", "Move selected", () => moveDialog(items)));
      }
      const more = tool("more", "Selected item actions", () => showCloudMenu(more, menu));
      more.setAttribute("aria-haspopup", "true");
      actions.append(more);
      return;
    }
    const parts = tab === "projects" && folderId && !filter.value ? collectionPath(folderId) : [];
    const heading = filter.value.trim() ? "Search results" : libraryTabs.find(([id]) => id === tab)![1];
    if (parts.length) {
      title.append(button(heading, () => openFolder(null), "cloud-link-button"));
      for (const part of parts.slice(0, -1)) {
        title.append(node("span", "cloud-crumb", "/"), button(part.name, () => openFolder(part.id), "cloud-link-button"));
      }
      title.append(node("span", "cloud-crumb", "/"), node("h1", "", parts.at(-1)!.name));
    } else title.append(node("h1", "", heading));
    const sort = tool("sort", "Sort projects", () => showCloudMenu(sort, orderOptions.map(([key, label]) => ({
      label, icon: key === order ? "check" : "sort",
      action: () => { order = key; localStorage.setItem("quire-cloud-sort", key); draw(); },
    }))));
    sort.setAttribute("aria-haspopup", "true");
    const toggle = tool(layout === "list" ? "grid" : "list", layout === "list" ? "Grid view" : "List view", () => {
      layout = layout === "list" ? "grid" : "list";
      localStorage.setItem("quire-cloud-layout", layout);
      draw();
    });
    actions.append(sort, toggle);
  }

  function drawSelection() {
    for (const [id, row] of rows) {
      row.classList.toggle("is-selected", selected.has(id));
      row.querySelector("input")!.checked = selected.has(id);
    }
    drawHeader();
  }

  function pick(item: Item, event: MouseEvent | KeyboardEvent, toggle = false) {
    if (event.shiftKey && anchorId) {
      const first = visible.findIndex(candidate => candidate.id === anchorId);
      const last = visible.indexOf(item);
      if (first !== -1) {
        if (!event.metaKey && !event.ctrlKey) selected.clear();
        visible.slice(Math.min(first, last), Math.max(first, last) + 1).forEach(candidate => selected.add(candidate.id));
      }
    } else {
      if (!toggle && !event.metaKey && !event.ctrlKey) selected.clear();
      if ((toggle || event.metaKey || event.ctrlKey) && selected.has(item.id)) selected.delete(item.id);
      else selected.add(item.id);
      anchorId = item.id;
    }
    drawSelection();
  }

  function rowFor(item: Item) {
    const row = node("article", "cloud-library-item");
    row.setAttribute("role", "listitem");
    row.tabIndex = 0;
    row.setAttribute("aria-label", item.name);
    const check = node("input", "cloud-item-check");
    check.type = "checkbox";
    check.setAttribute("aria-label", "Select " + item.name);
    check.addEventListener("click", event => { event.stopPropagation(); pick(item, event, true); });
    const mark = node("span", "cloud-item-icon " + item.kind);
    mark.innerHTML = icon(item.kind === "folder" ? "folder" : "fileCode");
    const name = node("div", "cloud-item-name");
    name.append(mark, node("strong", "", item.name));
    if (item.starred) {
      const star = node("span", "cloud-item-star");
      star.innerHTML = icon("starred");
      star.title = "Starred";
      name.append(star);
    }
    const owner = node("span", "cloud-item-owner", item.kind === "project" ? item.owned ? "Me" : item.owner.name : "");
    const date = node("time", "cloud-item-date", dates.format(item.trashedAt ?? item.updatedAt));
    const size = node("span", "cloud-item-size", item.kind === "project" ? cloudSize(item.bytes) : "");
    const more = tool("more", "Actions for " + item.name, () => showCloudMenu(more, itemsMenu([item])));
    more.setAttribute("aria-haspopup", "true");
    row.append(check, name, owner, date, size, more);
    row.addEventListener("click", event => {
      if (!(event.target as HTMLElement).closest("input,button,a")) pick(item, event);
    });
    row.addEventListener("dblclick", event => {
      if (!(event.target as HTMLElement).closest("input,button,a")) open(item);
    });
    row.addEventListener("contextmenu", event => {
      event.preventDefault();
      if (!selected.has(item.id)) { selected = new Set([item.id]); drawSelection(); }
      showCloudMenu(row, itemsMenu(selection()), { x: event.clientX, y: event.clientY });
    });
    row.addEventListener("keydown", event => {
      if (event.target !== row) return;
      if (event.key === "Enter") { event.preventDefault(); open(item); }
      if (event.key === " ") { event.preventDefault(); pick(item, event, true); }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const next = visible[visible.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) { if (event.shiftKey) pick(next, event); rows.get(next.id)?.focus(); }
      }
    });
    if (!item.trashedAt) {
      row.draggable = true;
      row.addEventListener("dragstart", event => {
        if (!event.dataTransfer) return;
        if (!selected.has(item.id)) { selected = new Set([item.id]); drawSelection(); }
        event.dataTransfer.setData(moveData, JSON.stringify(selection().map(entry => entry.id)));
        event.dataTransfer.effectAllowed = "move";
      });
      attachDrop(row, item.kind === "folder" ? item.id : null, item.kind === "project" ? item : undefined);
    }
    return row;
  }

  function attachDrop(target: HTMLElement, folder: string | null, project?: CloudLibraryProject) {
    const accepts = (transfer: DataTransfer) => transfer.types.includes("Files") && project?.role !== "viewer" ||
      !project && transfer.types.includes(moveData);
    target.addEventListener("dragover", event => {
      if (!event.dataTransfer || !accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      target.classList.add("drop-ready");
      event.dataTransfer.dropEffect = event.dataTransfer.types.includes(moveData) ? "move" : "copy";
    });
    target.addEventListener("dragleave", event => {
      if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) target.classList.remove("drop-ready");
    });
    target.addEventListener("drop", event => {
      target.classList.remove("drop-ready");
      if (!event.dataTransfer || !accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const transfer = event.dataTransfer;
      const destination = target === table ? folderId : folder;
      if (transfer.types.includes(moveData)) {
        run(async () => {
          const ids = JSON.parse(transfer.getData(moveData)) as unknown;
          if (Array.isArray(ids) && ids.every(id => typeof id === "string") && (!destination || !ids.includes(destination))) {
            await change(ids, "move", { folderId: destination });
          }
        });
      } else run(() => options.upload(transfer, destination, project));
    });
  }

  function draw() {
    const query = filter.value.trim().toLocaleLowerCase();
    visible = all.filter(item => {
      if (tab === "trash") return !!item.trashedAt && item.name.toLocaleLowerCase().includes(query);
      if (item.trashedAt || hiddenByFolder(item) || !item.name.toLocaleLowerCase().includes(query)) return false;
      if (tab === "shared") return item.kind === "project" && item.shared;
      if (tab === "starred") return item.starred;
      if (tab === "recent") return item.kind === "project" && !!item.openedAt;
      return query || item.folderId === folderId;
    });
    visible.sort((a, b) => {
      if (tab === "recent" && order === "updated" && a.kind === "project" && b.kind === "project") return b.openedAt! - a.openedAt!;
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      if (order === "size" && a.kind === "project" && b.kind === "project") return b.bytes - a.bytes || nameOrder.compare(a.name, b.name);
      if (order === "updated") return (b.trashedAt ?? b.updatedAt) - (a.trashedAt ?? a.updatedAt) || nameOrder.compare(a.name, b.name);
      return nameOrder.compare(a.name, b.name);
    });
    rows.clear();
    table.replaceChildren();
    table.classList.toggle("cloud-library-grid", layout === "grid");
    if (layout === "list" && visible.length) {
      const columns = node("div", "cloud-library-columns");
      columns.setAttribute("aria-hidden", "true");
      for (const label of ["", "Name", "Owner", tab === "trash" ? "Deleted" : "Modified", "Size", ""]) columns.append(node("span", "", label));
      table.append(columns);
    }
    selected = new Set(visible.filter(item => selected.has(item.id)).map(item => item.id));
    for (const item of visible) {
      const row = rowFor(item);
      table.append(row);
      rows.set(item.id, row);
    }
    if (!visible.length) {
      const empty = node("div", "cloud-library-empty");
      const mark = node("span", "cloud-item-icon");
      mark.innerHTML = icon(query ? "search" : libraryTabs.find(([id]) => id === tab)![2]);
      const message = query ? "No matching items" : {
        projects: folderId ? "This folder is empty" : "No projects yet",
        shared: "Nothing shared with you", recent: "No recent projects", starred: "No starred items", trash: "Trash is empty",
      }[tab];
      empty.append(mark, node("strong", "", message));
      table.append(empty);
    }
    drawSelection();
  }

  if (tab === "projects") attachDrop(table, null);
  filter.addEventListener("input", () => { selected.clear(); draw(); });
  content.addEventListener("keydown", event => {
    if ((event.target as HTMLElement).closest("input:not([type=checkbox]),textarea,select")) return;
    if (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      selected = new Set(visible.map(item => item.id));
      drawSelection();
    } else if (event.key === "Escape" && selected.size) {
      selected.clear();
      drawSelection();
    } else if (selected.size && (event.key === "Delete" || event.key === "F2")) {
      const items = selection();
      if (!items.length || !items.every(item => item.kind === "folder" || item.role === "owner")) return;
      if (event.key === "Delete") { event.preventDefault(); remove(items, tab === "trash"); }
      else if (items.length === 1 && tab !== "trash") { event.preventDefault(); rename(items[0]); }
    }
  });
  draw();
}
