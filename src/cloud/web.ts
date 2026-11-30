import "../style.css";
import "./cloud.css";
import { openSearchPanel } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { cloudDeepLink, cloudPath, cloudProjectUrl, cloudSize, isCloudId, maxCloudFileBytes } from "../../shared/cloud.mjs";
import type { CloudAccount, CloudEntry, CloudLibrary, CloudManifest, CloudMember, CloudProject, CloudVersion, ProjectRole } from "../../shared/cloud.mjs";
import { bibliographySymbols, latexSymbols } from "../../desktop/latex-symbols.mjs";
import { createEditor, formatLatex, revealLine, setReadOnly } from "../editor";
import { defaultPreferences } from "../api";
import { field, select, value } from "../controls";
import { icon } from "../icons";
import type { Icon } from "../icons";
import { collaboration, LiveFile } from "./live";
import type { Person } from "./live";
import { button, chooseFiles, errorText, formDialog, iconLink, node, showCloudMenu, tool } from "./ui";
import type { MenuItem } from "./ui";
import { currentLibraryFolder, libraryTabs, libraryView, resetLibraryFolder } from "./library";
import type { LibraryTab } from "./library";
import { droppedUploads, pickedUploads } from "./uploads";
import type { UploadBatch } from "./uploads";

type Page = LibraryTab | "account" | "admin";
type AdminUser = CloudAccount & { active: boolean };
const root = document.querySelector<HTMLElement>("#cloud-app")!;
const parameters = new URLSearchParams(location.search);
const desktop = parameters.get("app") === "1";
const roles: [string, string][] = [["user", "User · 1 GB"], ["pro", "Pro · unlimited"], ["superuser", "Superuser"]];
const today = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const preferences = { ...defaultPreferences, formatWhileTyping: false, formatOnSave: false };
const toast = node("div", "cloud-notice");
toast.setAttribute("role", "status");
toast.hidden = true;
document.body.append(toast);
let account: CloudAccount;
let page: Page = "projects";
let query = "";
let manifest: CloudManifest | undefined;
let selected: CloudEntry | undefined;
let editor: EditorView | undefined;
let live: LiveFile | undefined;
let toastTimer = 0;
let libraryRequest = 0;
let projectRefresh = 0;
let drawFiles: () => void = () => {};
let drawFileHeader: () => void = () => {};

function notify(message: string, error = false) {
  toast.textContent = message;
  toast.classList.toggle("is-error", error);
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, error ? 9500 : 3500);
}

function run(action: () => void | Promise<unknown>) {
  void Promise.resolve().then(action).catch(error => notify(errorText(error), true));
}

class CloudWebError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function request(route: string, options: RequestInit = {}) {
  const response = await fetch("/api/" + route, { ...options, credentials: "same-origin", redirect: "error", cache: "no-store" });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new CloudWebError(response.status, typeof error === "string" ? error : "Quire Cloud could not finish this request.");
  }
  return response;
}

async function json<T>(route: string, options?: RequestInit): Promise<T> {
  return (await request(route, options)).json();
}

function data<T = unknown>(route: string, method: string, body: object) {
  return json<T>(route, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}

function entryRoute(id: string, relative: string, revision?: number | null, kind?: CloudEntry["kind"]) {
  const query = new URLSearchParams({ path: relative });
  if (revision !== undefined) query.set("revision", String(revision ?? "new"));
  if (kind) query.set("kind", kind);
  return `projects/${id}/entries?${query}`;
}

function download(route: string, name: string) {
  const link = node("a");
  link.href = "/api/" + route;
  link.download = name;
  link.click();
}

function wordmark() {
  const link = node("a", "cloud-wordmark");
  link.href = cloudProjectUrl(location.origin, undefined, undefined, desktop);
  const mark = node("span", "cloud-mark");
  mark.innerHTML = icon("stack");
  link.append(mark, node("strong", "", "Quire Cloud"));
  return link;
}

function login(note = "") {
  const page = node("main", "cloud-login");
  const form = node("form", "cloud-login-card");
  const password = field("Password", "password", { type: "password", autocomplete: "current-password", required: true, maxLength: 128 });
  const error = node("p", "cloud-error", note);
  error.setAttribute("role", "alert");
  error.hidden = !note;
  const submit = node("button", "cloud-button-primary", "Sign in");
  submit.type = "submit";
  form.append(wordmark(), node("h1", "", "Sign in"),
    field("Email", "email", { type: "email", autocomplete: "username", required: true, maxLength: 254 }), password, error, submit);
  page.append(form);
  root.replaceChildren(page);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    error.hidden = true;
    const fields = new FormData(form);
    try {
      const result = await data<{ account: CloudAccount }>("session", "POST",
        { email: value(fields, "email"), password: fields.get("password") });
      account = result.account;
      await start();
    } catch (reason) {
      error.hidden = false;
      error.textContent = errorText(reason);
    } finally {
      password.querySelector("input")!.value = "";
      submit.disabled = false;
    }
  });
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => [...part][0]?.toUpperCase() ?? "").join("");
}

function storageLabel(user: CloudAccount) {
  return user.quotaBytes === null ? `${cloudSize(user.usedBytes)} used · Unlimited` :
    `${cloudSize(user.usedBytes)} of ${cloudSize(user.quotaBytes)} used`;
}

function displayProject(link: HTMLAnchorElement, project: string, file?: string) {
  const browser = cloudProjectUrl(location.origin, project, file, desktop);
  link.href = browser;
  if (desktop) return;
  link.addEventListener("click", event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0 ||
        localStorage.getItem("quire-open-desktop") === "off") return;
    event.preventDefault();
    const native = node("a");
    native.href = cloudDeepLink(location.origin, project, file);
    let backgrounded = false;
    const mark = () => { backgrounded = true; };
    window.addEventListener("blur", mark, { once: true });
    native.click();
    window.setTimeout(() => {
      window.removeEventListener("blur", mark);
      if (!backgrounded && !document.hidden) location.assign(browser);
    }, 1200);
  });
}

async function signOut() {
  await json("session", { method: "DELETE" });
  location.assign(cloudProjectUrl(location.origin));
}

async function putInFolder(id: string, folderId: string | null) {
  if (folderId) await data("library", "PATCH", { ids: [id], action: "move", folderId });
}

function createProjectDialog(folderId: string | null) {
  formDialog("New project",
    [field("Project name", "name", { required: true, maxLength: 100, placeholder: "Untitled project" })],
    "Create", async fields => {
      const project = await data<CloudManifest>("projects", "POST", { name: value(fields, "name") });
      await json(entryRoute(project.id, "main.tex", null), {
        method: "PUT", body: "\\documentclass{article}\n\n\\begin{document}\n\n\\end{document}\n",
      });
      await putInFolder(project.id, folderId);
      location.assign(cloudProjectUrl(location.origin, project.id, undefined, desktop));
    });
}

function createFolderDialog(folderId: string | null) {
  formDialog("New folder", [field("Name", "name", { required: true, maxLength: 100 })], "Create",
    async fields => {
      await data("library/folders", "POST", { name: value(fields, "name"), folderId });
      await renderCloud(page);
    });
}

async function upload(batch: UploadBatch, project?: CloudProject, folderId: string | null = null, prefix = "") {
  let skipped = 0;
  const entries: UploadBatch["entries"] = [];
  for (const item of batch.entries) {
    try {
      if (item.file && item.file.size > maxCloudFileBytes) { skipped++; continue; }
      entries.push({ ...item, path: cloudPath(prefix ? prefix + "/" + item.path : item.path) });
    } catch { skipped++; }
  }
  if (!entries.length && !batch.name) return;
  if (!entries.length && skipped) throw new Error("These files exceed a size limit or use unsupported names.");
  const target = project ? await json<CloudManifest>("projects/" + project.id) :
    await data<CloudManifest>("projects", "POST", { name: batch.name.trim().slice(0, 100) || "Imported files" });
  const key = (path: string) => path.toLowerCase().normalize("NFC");
  const existing = new Map(target.entries.map(entry => [key(entry.path), entry]));
  let added = 0;
  notify("Uploading…");
  try {
    if (!project) await putInFolder(target.id, folderId);
    for (const entry of entries) {
      const before = existing.get(key(entry.path));
      if (before) {
        if (!entry.file && before.kind === "folder" && before.path === entry.path) continue;
        skipped++;
        continue;
      }
      try {
        const created = await json<CloudEntry>(entryRoute(target.id, entry.path, null, entry.file ? "file" : "folder"),
          { method: "PUT", body: entry.file });
        existing.set(key(created.path), created);
        if (entry.file) added++;
      } catch (error) {
        if (error instanceof CloudWebError && error.status === 409) { skipped++; continue; }
        throw error;
      }
    }
    notify(added || skipped ? added + " uploaded" + (skipped ? " · " + skipped + " skipped" : "") : "Folder uploaded");
  } finally {
    if (manifest?.id === project?.id && project) await refreshProject();
    else await renderCloud(page);
  }
}

function browseFiles(project: CloudProject) {
  const files = node("div", "cloud-browse-files");
  files.textContent = "Loading files…";
  const { modal, error } = formDialog(project.name, [files]);
  void json<CloudManifest>("projects/" + project.id).then(current => {
    if (!modal.open) return;
    files.replaceChildren();
    for (const file of current.entries.filter(entry => entry.kind === "file")) {
      const link = node("a", "cloud-browser-link", file.path);
      displayProject(link, project.id, file.path);
      files.append(link);
    }
    if (!files.childElementCount) files.textContent = "This project has no files yet.";
  }).catch(reason => {
    files.textContent = "";
    error.hidden = false;
    error.textContent = errorText(reason);
  });
}

function navigation() {
  const sidebar = node("aside", "cloud-navigation");
  const create = button("New", () => {
    const folderId = page === "projects" ? currentLibraryFolder() : null;
    showCloudMenu(create, [
      { label: "New project", icon: "fileCode", action: () => createProjectDialog(folderId) },
      { label: "New folder", icon: "folderPlus", action: () => createFolderDialog(folderId) },
      { label: "Upload files", icon: "upload", action: () => chooseFiles(true, false, files => run(() => upload(pickedUploads(files), undefined, folderId))) },
      { label: "Upload folder", icon: "folderOpen", action: () => chooseFiles(true, true, files => run(() => upload(pickedUploads(files), undefined, folderId))) },
    ]);
  }, "cloud-new", "plus");
  create.setAttribute("aria-haspopup", "true");
  const nav = node("nav", "cloud-nav-list");
  nav.setAttribute("aria-label", "Quire Cloud");
  for (const [target, label, symbol] of libraryTabs) {
    const item = button(label, () => {
      query = "";
      if (target === "projects") resetLibraryFolder();
      const url = new URL("/", location.origin);
      if (target !== "projects") url.searchParams.set("view", target);
      window.history.replaceState(null, "", url);
      run(() => renderCloud(target));
    }, "cloud-nav-link", symbol);
    if (target === page) item.setAttribute("aria-current", "page");
    nav.append(item);
  }
  const storage = node("div", "cloud-storage");
  storage.append(node("small", "", storageLabel(account)));
  if (account.quotaBytes !== null) {
    const progress = node("progress");
    progress.max = account.quotaBytes;
    progress.value = account.usedBytes;
    progress.setAttribute("aria-label", "Storage used");
    storage.prepend(progress);
  }
  sidebar.append(create, nav, storage);
  return sidebar;
}

function accountPage(content: HTMLElement) {
  const details = node("section", "cloud-block");
  details.append(node("h2", "", account.name), node("p", "", account.email),
    node("p", "", storageLabel(account)));
  const actions = node("div", "cloud-buttons");
  actions.append(button("Connect desktop", () => {
    const url = new URL("/", location.origin);
    url.searchParams.set("pair", "1");
    location.assign(url);
  }, "cloud-button-secondary", "desktop"));
  actions.append(button("Change password", () => {
    formDialog("Change password", [
      field("Current password", "current", { type: "password", required: true, maxLength: 128, autocomplete: "current-password" }),
      field("New password", "password", { type: "password", required: true, minLength: 12, maxLength: 128, autocomplete: "new-password" }),
    ], "Save password", async fields => {
      await data("account/password", "PUT", { current: fields.get("current"), password: fields.get("password") });
      notify("Password updated");
    });
  }));
  if (!desktop) actions.append(button("Sign out", () => run(signOut)));
  details.append(actions);
  if (!desktop) {
    const preference = field("Open project links in Quire when available", "desktop", {
      type: "checkbox", checked: localStorage.getItem("quire-open-desktop") !== "off",
    });
    preference.classList.add("cloud-check");
    const check = preference.querySelector("input")!;
    check.addEventListener("change", () => localStorage.setItem("quire-open-desktop", check.checked ? "on" : "off"));
    details.append(preference);
  }
  content.append(node("h1", "", "Account"), details);
}

function userForm(user?: AdminUser) {
  const own = user?.id === account.id;
  if (own) return;
  const formFields = user ? [
    select("Role", "role", roles, user.role),
    select("Access", "active", [["yes", "Active"], ["no", "Disabled"]], user.active ? "yes" : "no"),
    field("New password", "password", { type: "password", minLength: 12, maxLength: 128, autocomplete: "new-password" }),
  ] : [
    field("Name", "name", { required: true, maxLength: 100 }),
    field("Email", "email", { type: "email", required: true, maxLength: 254 }),
    select("Role", "role", roles, "user"),
    field("Temporary password", "password", { type: "password", required: true, minLength: 12, maxLength: 128, autocomplete: "new-password" }),
  ];
  formDialog(user ? `Edit ${user.name}` : "Add account", formFields, user ? "Save account" : "Create account", async fields => {
    const role = value(fields, "role");
    const password = fields.get("password");
    if (user) await data("admin/users/" + user.id, "PUT", { role, password, active: value(fields, "active") === "yes" });
    else await data("admin/users", "POST", { role, password, name: value(fields, "name"), email: value(fields, "email") });
    await renderCloud("admin");
  });
}

async function adminPage(content: HTMLElement) {
  const header = node("div", "cloud-page-head");
  header.append(node("h1", "", "Administration"),
    button("Add account", () => userForm(), "cloud-button-primary", "plus"));
  content.append(header);
  const { users } = await json<{ users: AdminUser[] }>("admin/users");
  const list = node("div", "cloud-block cloud-account-list");
  for (const user of users) {
    const row = node("div", "cloud-list-row");
    const name = node("div");
    name.append(node("strong", "", user.name), node("small", "", user.email));
    const access = node("div");
    access.append(node("strong", "", (roles.find(([key]) => key === user.role)?.[1] ?? user.role).split(" · ")[0]),
      node("small", "", user.active ? storageLabel(user) : "Disabled"));
    row.append(name, access);
    if (user.id !== account.id) row.append(button("Edit", () => userForm(user)));
    list.append(row);
  }
  content.append(list);
}

async function renderCloud(next: Page) {
  const requestId = ++libraryRequest;
  const [session, listing] = await Promise.all([
    json<{ account: CloudAccount }>("session"),
    next !== "account" && next !== "admin" ? json<CloudLibrary>("library") : undefined,
  ]);
  if (requestId !== libraryRequest) return;
  account = session.account;
  page = next;
  const shell = node("div", "cloud-layout");
  const top = node("header", "cloud-library-top");
  const searchBox = node("label", "cloud-global-search");
  searchBox.innerHTML = icon("search");
  const filter = node("input");
  filter.type = "search";
  filter.placeholder = "Search projects and folders";
  filter.setAttribute("aria-label", "Search projects and folders");
  filter.value = query;
  filter.addEventListener("input", () => { query = filter.value; });
  filter.addEventListener("keydown", event => {
    if (event.key === "Escape" && filter.value) {
      filter.value = "";
      filter.dispatchEvent(new Event("input"));
    }
  });
  searchBox.append(filter);
  searchBox.hidden = !listing;
  const profile = button("", () => {
    const menu: MenuItem[] = [
      { label: "Account", icon: "gear", action: () => run(() => renderCloud("account")) },
    ];
    if (account.role === "superuser") menu.push({ label: "Administration", icon: "settings", action: () => run(() => renderCloud("admin")) });
    if (!desktop) menu.push({ label: "Sign out", icon: "logout", action: () => run(signOut) });
    showCloudMenu(profile, menu);
  }, "cloud-profile");
  profile.title = account.name;
  profile.setAttribute("aria-label", "Account menu");
  profile.setAttribute("aria-haspopup", "true");
  profile.append(node("span", "cloud-avatar", initials(account.name)));
  top.append(wordmark(), searchBox, profile);
  const content = node("main", "cloud-library-content");
  shell.append(top, navigation(), content);
  root.replaceChildren(shell);
  if (next === "account") accountPage(content);
  else if (next === "admin") await adminPage(content);
  else if (listing) libraryView(content, filter, listing, next, {
    data, notify,
    open: project => { const link = node("a"); displayProject(link, project.id); link.click(); },
    files: browseFiles,
    share: project => run(async () => shareProject(await json<CloudManifest>("projects/" + project.id))),
    upload: async (transfer, folderId, project) => upload(await droppedUploads(transfer, !!project), project, folderId),
    refresh: () => renderCloud(page),
  });
}

function downloadDraft() {
  if (!live || !selected) return;
  const blob = new Blob([live.text.toString()], { type: "text/plain;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const link = node("a");
  link.href = href;
  link.download = "draft-" + selected.path.split("/").at(-1);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 2000);
}

async function canSwitch() {
  const current = live;
  if (!current?.dirty) return true;
  return await current.saved(1_300) || window.confirm("This file still has pending edits. Leave it and discard the unsaved draft?");
}

function setRole(role: ProjectRole, status: HTMLElement, format: HTMLButtonElement) {
  const readOnly = role === "viewer";
  setReadOnly(editor, readOnly);
  format.disabled = readOnly || !editor;
  if (readOnly) status.textContent = "View only";
}

function renderPeople(host: HTMLElement, active: Person[]) {
  host.replaceChildren();
  const seen = new Set<string>();
  for (const person of active) {
    const key = person.id + "/" + person.path;
    if (seen.has(key)) continue;
    seen.add(key);
    const avatar = node("span", "cloud-avatar", initials(person.name));
    avatar.style.setProperty("--person-color", person.color);
    avatar.title = `${person.name} · ${person.path}`;
    avatar.setAttribute("aria-label", avatar.title);
    host.append(avatar);
  }
}

async function refreshProject() {
  const id = manifest?.id;
  if (!id) return;
  const fresh = await json<CloudManifest>("projects/" + id);
  if (id !== manifest?.id) return;
  manifest = fresh;
  if (selected) {
    const updated = fresh.entries.find(entry => entry.id === selected?.id);
    if (updated) {
      if (updated.editable !== selected.editable && !live?.dirty) { showDocument(updated); return; }
      if (updated.path !== selected.path) window.history.replaceState(null, "", cloudProjectUrl(location.origin, id, updated.path, desktop));
      selected = updated;
    } else if (!live?.dirty) { showDocument(fresh.entries.find(entry => entry.path === fresh.main)); return; }
  }
  drawFiles();
  drawFileHeader();
}

function queueRefresh() {
  clearTimeout(projectRefresh);
  projectRefresh = window.setTimeout(() => run(refreshProject), 220);
}

function fileDialog(kind: CloudEntry["kind"]) {
  const project = manifest;
  if (!project || project.role === "viewer") return;
  formDialog(kind === "folder" ? "New folder" : "New file", [
    field("Path", "path", { required: true, maxLength: 1024, placeholder: kind === "folder" ? "sections" : "sections/notes.tex", spellcheck: false }),
  ], kind === "folder" ? "Create folder" : "Create file", async fields => {
    const relative = cloudPath(value(fields, "path"));
    const entry = await json<CloudEntry>(entryRoute(project.id, relative, null, kind), { method: "PUT", body: "" });
    await refreshProject();
    if (entry.kind === "file") await selectFile(entry);
  });
}

function renameFile(entry: CloudEntry) {
  const project = manifest;
  if (!project) return;
  formDialog("Rename or move", [field("Path", "path", { value: entry.path, required: true, maxLength: 1024, spellcheck: false })],
    "Save name", async fields => {
      await refreshProject();
      const current = manifest?.entries.find(item => item.id === entry.id);
      if (!current || current.path !== entry.path) throw new Error("This item was moved. Open its new location and try again.");
      await data(entryRoute(project.id, current.path, current.revision), "PATCH", { path: cloudPath(value(fields, "path")) });
      await refreshProject();
    });
}

function deleteFile(entry: CloudEntry) {
  const project = manifest;
  if (!project) return;
  formDialog("Remove from project?", [node("p", "", `“${entry.path}” stays available in version history.`)], "Remove", async () => {
    if (selected?.id === entry.id && !(await canSwitch())) return;
    await refreshProject();
    const current = manifest?.entries.find(item => item.id === entry.id);
    if (!current || current.path !== entry.path) throw new Error("This item was moved. Open its new location and try again.");
    await json(entryRoute(project.id, current.path, current.revision), { method: "DELETE" });
    await refreshProject();
    if (selected?.id === entry.id) await selectFile(manifest?.entries.find(item => item.editable));
  });
}

function shareProject(project: CloudManifest) {
  const link = field("Project link", "link", {
    value: cloudProjectUrl(location.origin, project.id), readOnly: true,
  });
  const roster = node("div", "cloud-member-list");
  const copy = button("Copy link", () => run(async () => {
    const input = link.querySelector("input")!;
    try {
      await navigator.clipboard.writeText(input.value);
      notify("Link copied");
    } catch {
      input.focus();
      input.select();
    }
  }), "cloud-button-secondary", "files");
  const form = formDialog("Share project", [
    link, copy, roster,
    field("Account email", "email", { type: "email", required: true, placeholder: "name@example.com", maxLength: 254 }),
    select("Access", "role", [["editor", "Can edit"], ["viewer", "Can view"]], "editor"),
  ], "Add collaborator", async fields => {
    await data(`projects/${project.id}/members`, "POST", { email: value(fields, "email"), role: value(fields, "role") });
    notify("Project shared");
  });
  function members(items: CloudMember[]) {
    roster.replaceChildren();
    for (const member of items) {
      const row = node("div", "cloud-list-row");
      const identity = node("div");
      identity.append(node("strong", "", member.name), node("small", "", member.email));
      row.append(identity, node("small", "", member.role === "editor" ? "Can edit" : "Can view"), button("Remove", () => run(async () => {
        const result = await json<{ members: CloudMember[] }>(`projects/${project.id}/members/${member.id}`, { method: "DELETE" });
        members(result.members);
      })));
      roster.append(row);
    }
  }
  json<{ members: CloudMember[] }>(`projects/${project.id}/members`).then(result => members(result.members)).catch(error => {
    form.error.textContent = errorText(error);
    form.error.hidden = false;
  });
}

function projectSettings(project: CloudManifest) {
  const remove = button("Move to Trash…", () => {
    const existing = remove.closest("dialog");
    existing?.close();
    formDialog("Move project to Trash?", [node("p", "", "“" + project.name + "” can be restored with its history.")], "Move to Trash", async () => {
      if (!(await canSwitch())) throw new Error("Save the pending edit first.");
      await json("projects/" + project.id, { method: "DELETE" });
      live?.destroy();
      live = undefined;
      location.assign(cloudProjectUrl(location.origin, undefined, undefined, desktop));
    });
  });
  formDialog("Project settings", [field("Project name", "name", { value: project.name, required: true, maxLength: 100 }), remove],
    "Save name", async fields => {
      await data("projects/" + project.id, "PATCH", { name: value(fields, "name") });
      await refreshProject();
    });
}

function historyDialog(project: CloudManifest, entry?: CloudEntry, removed = false) {
  const choices: [string, string][] = [["", "All project files"], ["deleted", "Deleted files"]];
  if (entry) choices.unshift([entry.id, entry.path]);
  const scope = select("Show versions", "scope", choices, removed ? "deleted" : entry?.id ?? "");
  const type = scope.querySelector("select")!;
  const entries = node("div", "cloud-history-list");
  const preview = node("pre", "cloud-history-preview");
  preview.hidden = true;
  const { modal, error } = formDialog("Version history", [scope, entries, preview]);
  modal.classList.add("cloud-history-dialog");
  let requestId = 0;
  async function render(before?: number) {
    const revision = ++requestId;
    if (!before) {
      preview.hidden = true;
      entries.replaceChildren(node("p", "", "Loading versions…"));
    }
    const params = new URLSearchParams();
    if (type.value === "deleted") params.set("deleted", "1");
    else if (type.value) params.set("entry", type.value);
    if (before) params.set("before", String(before));
    const route = `projects/${project.id}/history`;
    const { versions } = await json<{ versions: CloudVersion[] }>(route + "?" + params);
    if (revision !== requestId || !modal.open) return;
    if (!before) entries.replaceChildren();
    else entries.querySelector(".cloud-history-more")?.remove();
    for (const version of versions) {
      const row = node("div", "cloud-list-row");
      const name = node("div");
      name.append(node("strong", "", version.path), node("small", "", `${version.actor} · ${version.action} · ${today.format(version.at)}`));
      row.append(name);
      const actions = node("div", "cloud-buttons");
      if (version.hasContent) {
        actions.append(button("Download", () => download(route + "/" + version.id, version.path)));
        if (version.size <= 4 * 1024 * 1024 && /\.(?:tex|ltx|latex|txt|md|bib|cls|sty|csv)$/i.test(version.path)) {
          actions.append(button("Preview", () => run(async () => {
            const contents = await (await request(route + "/" + version.id)).text();
            preview.textContent = contents;
            preview.hidden = false;
            preview.scrollIntoView({ block: "nearest" });
          })));
        }
      }
      if (project.role !== "viewer") actions.append(button("Restore", () => {
        if (!window.confirm(`Restore this version of “${version.path}”? Current content stays in history.`)) return;
        run(async () => {
          const current = await json<CloudManifest>("projects/" + project.id);
          const expected = current.entries.find(item => item.id === version.entryId)?.revision ?? "new";
          await json(route + "/" + version.id + "?revision=" + expected, { method: "POST" });
          await refreshProject();
          await render();
          notify("Version restored");
        });
      }));
      row.append(actions);
      entries.append(row);
    }
    if (versions.length === 50) entries.append(button("Load older versions", () => render(versions.at(-1)!.id).catch(fail), "cloud-button-secondary cloud-history-more"));
    if (!entries.childElementCount) entries.append(node("p", "", type.value === "deleted" ? "No deleted project files." : "No versions yet."));
  }
  function fail(reason: unknown) { error.textContent = errorText(reason); error.hidden = false; }
  type.addEventListener("change", () => { void render().catch(fail); });
  void render().catch(fail);
}

let showDocument: (entry?: CloudEntry) => void;

async function selectFile(entry?: CloudEntry) {
  if (entry?.id && selected?.id === entry.id) return;
  if (!(await canSwitch())) return;
  showDocument(entry);
}

function workbench(project: CloudManifest) {
  manifest = project;
  const shell = node("div", "cloud-editor-shell");
  const top = node("header", "cloud-editor-top");
  const leading = node("div", "cloud-editor-leading");
  const back = iconLink("stack", "Quire Cloud", cloudProjectUrl(location.origin, undefined, undefined, desktop));
  const filesToggle = tool("panelLeft", "Toggle files", () => {
    sidebar.hidden = !sidebar.hidden;
    main.classList.toggle("files-hidden", sidebar.hidden);
    filesToggle.setAttribute("aria-expanded", String(!sidebar.hidden));
  });
  filesToggle.setAttribute("aria-expanded", "true");
  filesToggle.setAttribute("aria-controls", "cloud-editor-files");
  const name = node("h1", "", project.name);
  leading.append(back, filesToggle, name);
  const actions = node("div", "cloud-editor-actions");
  const presence = node("div", "cloud-presence");
  presence.setAttribute("aria-label", "Active collaborators");
  const sharing = tool("share", "Share project", () => { if (manifest) shareProject(manifest); }, "cloud-icon-button cloud-accent-tool");
  const native = iconLink("desktop", "Open in Quire", cloudDeepLink(location.origin, project.id));
  native.hidden = desktop;
  const projectActions = tool("more", "Project actions", () => {
    const current = manifest;
    if (!current) return;
    const menu: MenuItem[] = [
      { label: "Version history", icon: "clock", action: () => historyDialog(current) },
      { label: "Deleted files", icon: "trash", action: () => historyDialog(current, undefined, true) },
      { label: "Save a local copy", icon: "folderPlus", href: cloudDeepLink(location.origin, current.id, selected?.path, true) },
      { label: "Download ZIP", icon: "download", href: "/api/projects/" + current.id + "/archive" },
    ];
    if (current.role === "owner") menu.push({ label: "Project settings", icon: "gear", action: () => projectSettings(current) });
    showCloudMenu(projectActions, menu);
  });
  projectActions.setAttribute("aria-haspopup", "true");
  actions.append(presence, native, sharing, projectActions);
  top.append(leading, actions);

  const main = node("main", "cloud-workbench");
  const sidebar = node("aside", "cloud-files");
  sidebar.id = "cloud-editor-files";
  const head = node("header", "cloud-files-head");
  const add = tool("plus", "Add to project", () => showCloudMenu(add, [
    { label: "New file", icon: "fileCode", action: () => fileDialog("file") },
    { label: "New folder", icon: "folderPlus", action: () => fileDialog("folder") },
    { label: "Upload files", icon: "upload", action: () => chooseFiles(true, false, files => run(() => upload(pickedUploads(files), manifest))) },
    { label: "Upload folder", icon: "folderOpen", action: () => chooseFiles(true, true, files => run(() => upload(pickedUploads(files, true), manifest))) },
  ]));
  add.setAttribute("aria-haspopup", "true");
  head.append(node("strong", "", "Files"), add);
  const files = node("div", "cloud-file-list");
  sidebar.append(head, files);

  const pane = node("section", "cloud-source");
  const bar = node("header", "cloud-source-head");
  const filename = node("strong");
  const tools = node("div", "cloud-editor-actions");
  const find = tool("search", "Find in file", () => { if (editor) openSearchPanel(editor); });
  const format = tool("format", "Format LaTeX", () => {
    if (editor && selected && manifest?.role !== "viewer") formatLatex(editor, selected.path, preferences);
  });
  const more = tool("more", "File actions", () => { if (selected) showCloudMenu(more, entryMenu(selected)); });
  more.setAttribute("aria-haspopup", "true");
  tools.append(find, format, more);
  bar.append(filename, tools);

  const editorHost = node("div", "editor cloud-editor");
  editorHost.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && live) {
      event.preventDefault();
      live.flush();
    }
  });
  const footer = node("footer", "cloud-editor-footer");
  const status = node("span", "cloud-live-status");
  status.setAttribute("role", "status");
  const copy = tool("download", "Download unsaved draft", downloadDraft);
  const retry = tool("refresh", "Retry saving", () => live?.retry());
  copy.hidden = retry.hidden = true;
  const cursor = node("span", "cloud-cursor");
  footer.append(status, copy, retry, cursor);
  pane.append(bar, editorHost, footer);
  main.append(sidebar, pane);
  shell.append(top, main);
  root.replaceChildren(shell);
  const collapsed = new Set<string>();

  function entryMenu(entry: CloudEntry): MenuItem[] {
    const current = manifest;
    if (!current) return [];
    const menu: MenuItem[] = [
      { label: "Version history", icon: "clock", action: () => historyDialog(current, entry) },
    ];
    if (entry.kind === "file") menu.unshift(
      { label: "Open in Quire", icon: "desktop", href: cloudDeepLink(location.origin, current.id, entry.path) },
      { label: "Download", icon: "download", href: "/api/" + entryRoute(current.id, entry.path) },
    );
    if (current.role !== "viewer") menu.push(
      { label: "Rename or move…", icon: "pencil", action: () => renameFile(entry) },
      { label: "Remove…", icon: "trash", action: () => deleteFile(entry), danger: true },
    );
    return menu;
  }

  const fileDrag = "application/x-quire-entry";
  function dropInto(element: HTMLElement, destination = "") {
    const accepts = (event: DragEvent) => manifest?.role !== "viewer" &&
      (event.dataTransfer?.types.includes("Files") || event.dataTransfer?.types.includes(fileDrag));
    element.addEventListener("dragover", event => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.stopPropagation();
      element.classList.add("drop-ready");
      if (event.dataTransfer) event.dataTransfer.dropEffect = event.dataTransfer.types.includes(fileDrag) ? "move" : "copy";
    });
    element.addEventListener("dragleave", event => {
      if (!(event.relatedTarget instanceof Node) || !element.contains(event.relatedTarget)) element.classList.remove("drop-ready");
    });
    element.addEventListener("drop", event => {
      element.classList.remove("drop-ready");
      const transfer = event.dataTransfer;
      const current = manifest;
      if (!current || !transfer || !accepts(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (transfer.types.includes(fileDrag)) {
        const entry = current.entries.find(item => item.id === transfer.getData(fileDrag));
        if (!entry) return;
        run(async () => {
          const target = cloudPath((destination ? destination + "/" : "") + entry.path.split("/").at(-1));
          if (target === entry.path) return;
          await data(entryRoute(current.id, entry.path, entry.revision), "PATCH", { path: target });
          collapsed.delete(destination);
          await refreshProject();
        });
      } else run(async () => {
        const batch = await droppedUploads(transfer, true);
        collapsed.delete(destination);
        await upload(batch, current, null, destination);
      });
    });
  }
  dropInto(files);

  drawFileHeader = () => {
    const role = manifest?.role ?? "viewer";
    name.textContent = manifest?.name ?? project.name;
    sharing.hidden = role !== "owner";
    add.hidden = role === "viewer";
    filename.textContent = selected?.path ?? "Editor";
    filename.title = filename.textContent;
    native.href = cloudDeepLink(location.origin, project.id, selected?.kind === "file" ? selected.path : undefined);
    find.disabled = !editor;
    format.hidden = !selected?.editable || role === "viewer";
    format.disabled = !editor || role === "viewer";
    more.disabled = !selected;
  };
  drawFiles = () => {
    files.replaceChildren();
    for (const entry of manifest?.entries ?? []) {
      if ([...collapsed].some(prefix => entry.path.startsWith(prefix + "/"))) continue;
      const folder = entry.kind === "folder";
      const fileName = entry.path.split("/").at(-1)!;
      const row = button(fileName, () => {
        if (!folder) return run(() => selectFile(entry));
        if (collapsed.has(entry.path)) collapsed.delete(entry.path);
        else collapsed.add(entry.path);
        drawFiles();
        files.querySelector<HTMLButtonElement>('[data-entry="' + entry.id + '"]')?.focus();
      }, "cloud-file-row", folder ? collapsed.has(entry.path) ? "folder" : "folderOpen" : entry.editable ? "fileCode" : "file");
      row.dataset.entry = entry.id;
      row.title = entry.path;
      row.style.paddingLeft = 9 + Math.min(10, entry.path.split("/").length - 1) * 12 + "px";
      if (folder) {
        row.setAttribute("aria-expanded", String(!collapsed.has(entry.path)));
        dropInto(row, entry.path);
      }
      if (manifest?.role !== "viewer") {
        row.draggable = true;
        row.addEventListener("dragstart", event => {
          event.dataTransfer?.setData(fileDrag, entry.id);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        });
      }
      row.addEventListener("contextmenu", event => {
        event.preventDefault();
        showCloudMenu(row, entryMenu(entry), { x: event.clientX, y: event.clientY });
      });
      if (selected?.id === entry.id) row.setAttribute("aria-current", "true");
      files.append(row);
    }
    if (!files.childElementCount) files.append(node("p", "cloud-empty", "No files"));
  };

  showDocument = entry => {
    editor?.destroy();
    editor = undefined;
    live?.destroy();
    live = undefined;
    selected = entry;
    cursor.textContent = "";
    status.textContent = "";
    status.classList.remove("is-error");
    copy.hidden = retry.hidden = true;
    renderPeople(presence, []);
    editorHost.replaceChildren();
    window.history.replaceState(null, "", cloudProjectUrl(location.origin, project.id, entry?.path, desktop));
    drawFiles();
    drawFileHeader();
    if (!entry) {
      editorHost.append(node("p", "cloud-empty", "Choose a file to start editing."));
      return;
    }
    if (!entry.editable) {
      const empty = node("div", "cloud-binary");
      empty.append(node("h2", "", entry.path.split("/").at(-1)),
        node("p", "", cloudSize(entry.size)),
        button("Download file", () => download(entryRoute(project.id, entry.path), entry.path), "cloud-button-primary", "download"));
      editorHost.append(empty);
      return;
    }
    status.textContent = "Connecting…";
    const opened = new LiveFile(project.id, entry.id, {
      ready(role) {
        if (live !== opened) return;
        editor = createEditor(editorHost, entry.path, opened.text.toString(), update => {
          const position = update.state.selection.main.head;
          const line = update.state.doc.lineAt(position);
          cursor.textContent = `Ln ${line.number}, Col ${position - line.from + 1}`;
        }, preferences, {
          files: () => manifest?.entries.filter(item => item.kind === "file").map(item => item.path) ?? [],
          symbols: () => {
            const path = selected?.path ?? entry.path;
            const text = opened.text.toString();
            const result = latexSymbols(text, path);
            return { outline: result.structure.filter(item => item.kind === "heading"), labels: result.labels,
              citations: /\.bib$/i.test(path) ? bibliographySymbols(text, path) : [] };
          },
          command: () => opened.flush(),
          syncToPdf: () => {},
          definition: (kind, key) => {
            const path = selected?.path ?? entry.path;
            const text = opened.text.toString();
            const result = kind === "labels" ? latexSymbols(text, path).labels : bibliographySymbols(text, path);
            const position = result.find(item => item.key === key);
            if (position && editor) revealLine(editor, position.line, position.column);
          },
          findOptions: view => { openSearchPanel(view); },
          collaboration: collaboration(opened),
        });
        drawFileHeader();
        setRole(role, status, format);
      },
      role(role) { setRole(role, status, format); },
      status(label, error) {
        status.textContent = label;
        status.classList.toggle("is-error", !!error);
        copy.hidden = !(opened.dirty && (error || label.startsWith("Reconnecting")));
        retry.hidden = !error;
      },
      people: active => renderPeople(presence, active),
      project: queueRefresh,
    });
    live = opened;
  };
  const target = parameters.get("file");
  const initial = project.entries.find(entry => entry.kind === "file" && entry.path === target)
    ?? project.entries.find(entry => entry.path === project.main) ?? project.entries.find(entry => entry.editable);
  showDocument(initial);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) queueRefresh(); });
  window.setInterval(() => { if (!live && !document.hidden) queueRefresh(); }, 10_000);
}

window.addEventListener("beforeunload", event => {
  if (live?.dirty) {
    live.flush();
    event.preventDefault();
    event.returnValue = "";
  }
});

function deviceApproval() {
  const code = parameters.get("pair") ?? "";
  const prefilled = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code) ? code : "";
  const screen = node("main", "cloud-login");
  const form = node("form", "cloud-login-card");
  const input = field("Code in Quire", "code", {
    value: prefilled, required: true, minLength: 8, maxLength: 9, autocomplete: "off", spellcheck: false, readOnly: !!prefilled,
  });
  input.querySelector("input")!.classList.add("cloud-browser-code");
  const status = node("p", "cloud-pair-status", "Match the code shown in Quire before approving.");
  status.setAttribute("role", "status");
  const actions = node("div", "cloud-buttons");
  const decline = button("Decline", () => { void decide(false); });
  const approve = node("button", "cloud-button-primary", "Approve");
  approve.type = "submit";
  actions.append(decline, approve);
  form.append(wordmark(), node("h1", "", "Connect Quire"), node("p", "cloud-pair-account", account.name), input, status, actions);
  screen.append(form);
  root.replaceChildren(screen);
  form.addEventListener("submit", event => { event.preventDefault(); void decide(true); });
  async function decide(allowed: boolean) {
    if (approve.disabled || !form.reportValidity()) return;
    approve.disabled = decline.disabled = true;
    status.classList.remove("cloud-error");
    try {
      await data("device/approve", "POST", { code: value(new FormData(form), "code"), approve: allowed });
      window.history.replaceState(null, "", cloudProjectUrl(location.origin));
      form.replaceChildren(wordmark(), node("h1", "", allowed ? "Desktop connected" : "Sign-in declined"),
        node("p", "", allowed ? "Return to Quire to continue." : "You can close this page."));
    } catch (reason) {
      status.textContent = errorText(reason);
      status.classList.add("cloud-error");
      approve.disabled = decline.disabled = false;
    }
  }
}

async function start() {
  if (parameters.has("pair")) { deviceApproval(); return; }
  const id = parameters.get("project");
  if (!isCloudId(id)) {
    const folder = parameters.get("folder");
    if (isCloudId(folder)) resetLibraryFolder(folder);
    const view = libraryTabs.find(([key]) => key === parameters.get("view"))?.[0] ?? "projects";
    return renderCloud(view);
  }
  try {
    workbench(await json<CloudManifest>("projects/" + id));
    void data("library", "PATCH", { ids: [id], action: "open" }).catch(() => {});
  } catch (error) {
    await renderCloud(error instanceof CloudWebError && error.status === 410 ? "trash" : "projects");
    notify(errorText(error), true);
  }
}

json<{ account: CloudAccount }>("session").then(async result => {
  account = result.account;
  await start();
}).catch(error => {
  if (error instanceof CloudWebError && error.status === 401) login();
  else login(errorText(error));
});
