import "../style.css";
import "./cloud.css";
import { openSearchPanel } from "@codemirror/search";
import { Prec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import type { EditorView } from "@codemirror/view";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import { cloudDeepLink, cloudPath, cloudProjectUrl, cloudSize, isCloudId, maxCloudFileBytes } from "../../shared/cloud.mjs";
import type { CloudAccount, CloudEntry, CloudManifest, CloudMember, CloudProject, CloudVersion, ProjectRole } from "../../shared/cloud.mjs";
import { bibliographySymbols, latexSymbols } from "../../desktop/latex-symbols.mjs";
import { createEditor, formatLatex, revealLine, setReadOnly } from "../editor";
import { defaultPreferences } from "../api";
import { field, select, value } from "../controls";
import { icon } from "../icons";
import type { Icon } from "../icons";
import { LiveFile } from "./live";
import type { Person } from "./live";
import { button, chooseFiles, errorText, formDialog, node } from "./ui";

type Page = "projects" | "shared" | "account" | "admin";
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
let projects: CloudProject[] = [];
let page: Page = "projects";
let manifest: CloudManifest | undefined;
let selected: CloudEntry | undefined;
let editor: EditorView | undefined;
let live: LiveFile | undefined;
let toastTimer = 0;
let driveRequest = 0;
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

async function request(route: string, options: RequestInit = {}) {
  const response = await fetch("/api/" + route, { ...options, credentials: "same-origin", redirect: "error", cache: "no-store" });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new Error(typeof error === "string" ? error : "Quire Cloud could not finish this request.");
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
      else if (!document.hidden) notify("Open in the browser from the project’s link if Quire is unavailable.");
    }, 1200);
  });
}

async function signOut() {
  await json("session", { method: "DELETE" });
  location.assign(cloudProjectUrl(location.origin));
}

function createProjectDialog() {
  formDialog("New cloud project",
    [field("Project name", "name", { required: true, maxLength: 100, placeholder: "Untitled project" })],
    "Create project", async fields => {
      const project = await data<CloudManifest>("projects", "POST", { name: value(fields, "name") });
      await json(entryRoute(project.id, "main.tex", null), {
        method: "PUT", body: "\\documentclass{article}\n\n\\begin{document}\n\n\\section{Introduction}\n\n\\end{document}\n",
      });
      location.assign(cloudProjectUrl(location.origin, project.id, undefined, desktop));
    });
}

async function upload(files: File[], project?: CloudManifest) {
  const folder = files[0].webkitRelativePath.split("/")[0];
  const target = project ?? await data<CloudManifest>("projects", "POST", { name: folder || "New project" });
  const entries = new Map(target.entries.map(file => [file.path, file]));
  let added = 0;
  let skipped = 0;
  for (const file of files) {
    let path: string;
    try { path = cloudPath(file.webkitRelativePath.split("/").slice(1).join("/") || file.name); }
    catch { skipped++; continue; }
    if (entries.has(path) || file.size > maxCloudFileBytes) { skipped++; continue; }
    notify(`Uploading ${added + 1} of ${files.length}…`);
    try {
      const created = await json<CloudEntry>(entryRoute(target.id, path, null), { method: "PUT", body: file });
      entries.set(path, created);
      added++;
    } catch (error) {
      if (project) await refreshProject();
      else await renderDrive(page);
      throw error;
    }
  }
  notify(`${added} uploaded${skipped ? ` · ${skipped} skipped` : ""}`);
  if (project) await refreshProject();
  else await renderDrive(page);
}

function browseFiles(project: CloudProject) {
  const files = node("div", "cloud-drive-files");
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
  const items: [Page, string, Icon][] = [["projects", "Projects", "folder"], ["shared", "Shared with me", "files"],
    ["account", "Account", "gear"]];
  if (account.role === "superuser") items.push(["admin", "Administration", "settings"]);
  for (const [target, label, symbol] of items) {
    if (target === "shared" && account.role === "superuser") continue;
    const item = button(label, () => run(() => renderDrive(target)), "cloud-nav-link", symbol);
    if (target === page) item.setAttribute("aria-current", "page");
    sidebar.append(item);
  }
  const storage = node("div", "cloud-storage");
  storage.append(node("strong", "", "Storage"), node("small", "", storageLabel(account)));
  if (account.quotaBytes !== null) {
    const progress = node("progress");
    progress.max = account.quotaBytes;
    progress.value = account.usedBytes;
    progress.setAttribute("aria-label", "Storage used");
    storage.append(progress);
  }
  sidebar.append(storage);
  return sidebar;
}

function driveProjects(content: HTMLElement) {
  const title = node("div", "cloud-page-head");
  title.append(node("h1", "", page === "shared" ? "Shared with me" : "Projects"));
  if (page === "projects") {
    const actions = node("div", "cloud-buttons");
    actions.append(button("Upload folder", () => chooseFiles(true, true, files => run(() => upload(files))), undefined, "upload"),
      button("New project", createProjectDialog, "cloud-button-primary", "plus"));
    title.append(actions);
  }
  const filter = node("input", "cloud-search");
  filter.type = "search";
  filter.placeholder = "Find a project…";
  filter.setAttribute("aria-label", "Find a project");
  const grid = node("div", "cloud-grid");
  function render() {
    const query = filter.value.trim().toLowerCase();
    grid.replaceChildren();
    for (const project of projects.filter(project => (page !== "shared" || project.role !== "owner") &&
        project.name.toLowerCase().includes(query))) {
      const tile = node("article", "cloud-tile");
      const link = node("a", "cloud-project-link");
      const mark = node("span", "cloud-project-icon");
      mark.innerHTML = icon("folder");
      link.append(mark, node("strong", "", project.name));
      displayProject(link, project.id);
      const updated = node("time", "", today.format(project.updatedAt));
      updated.dateTime = new Date(project.updatedAt).toISOString();
      const meta = node("small", "", `${project.fileCount} ${project.fileCount === 1 ? "file" : "files"} · ${project.owner.name}`);
      const below = node("div", "cloud-tile-meta");
      below.append(meta, updated);
      const shortcuts = node("div", "cloud-tile-links");
      shortcuts.append(button("Browse files", () => browseFiles(project), "cloud-browser-link"));
      if (!desktop) {
        const web = node("a", "cloud-browser-link", "Edit in browser");
        web.href = cloudProjectUrl(location.origin, project.id);
        shortcuts.append(web);
      }
      below.append(shortcuts);
      tile.append(link, below);
      grid.append(tile);
    }
    if (!grid.childElementCount) grid.append(node("p", "cloud-empty", query ? "No matching projects." :
      page === "shared" ? "Projects shared with you will appear here." : "Create a project or upload a folder."));
  }
  filter.addEventListener("input", render);
  content.append(title, filter, grid);
  render();
}

function accountPage(content: HTMLElement) {
  const details = node("section", "cloud-block");
  details.append(node("h2", "", account.name), node("p", "", account.email),
    node("p", "", storageLabel(account)));
  const actions = node("div", "cloud-buttons");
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
    await renderDrive("admin");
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

async function renderDrive(next: Page) {
  const request = ++driveRequest;
  const [session, listing] = await Promise.all([
    json<{ account: CloudAccount }>("session"),
    next === "projects" || next === "shared" ? json<{ projects: CloudProject[] }>("projects") : undefined,
  ]);
  if (request !== driveRequest) return;
  account = session.account;
  if (listing) projects = listing.projects;
  page = next;
  const top = node("header", "cloud-top");
  const profile = button(account.name, () => run(() => renderDrive("account")), "cloud-profile");
  profile.prepend(node("span", "cloud-avatar", initials(account.name)));
  top.append(wordmark(), profile);
  const main = node("main", "cloud-drive");
  const content = node("section", "cloud-page");
  main.append(navigation(), content);
  root.replaceChildren(top, main);
  if (next === "account") accountPage(content);
  else if (next === "admin") await adminPage(content);
  else driveProjects(content);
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
  current.flush();
  for (let attempt = 0; current.dirty && attempt < 10; attempt++) await new Promise(resolve => setTimeout(resolve, 80));
  return !current.dirty || window.confirm("This file still has pending edits. Leave it and discard the unsaved draft?");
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
      if (updated.path !== selected.path) window.history.replaceState(null, "", cloudProjectUrl(location.origin, id, updated.path, desktop));
      selected = updated;
    }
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
  const remove = button("Delete project…", () => {
    const existing = remove.closest("dialog");
    existing?.close();
    formDialog("Delete project and its history?", [node("p", "", `“${project.name}” will be removed for everyone.`)], "Delete project", async () => {
      if (!(await canSwitch())) return;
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

function historyDialog(project: CloudManifest, entry?: CloudEntry) {
  const scope = select("Show versions", "scope", entry ? [[entry.id, entry.path], ["", "All project files"]] : [["", "All project files"]], entry?.id ?? "");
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
    if (type.value) params.set("entry", type.value);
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
    if (!entries.childElementCount) entries.append(node("p", "", "No versions yet."));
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
  const top = node("header", "cloud-top cloud-editor-top");
  const back = node("a", "cloud-button-secondary", "Cloud drive");
  back.href = cloudProjectUrl(location.origin, undefined, undefined, desktop);
  const name = node("h1", "", project.name);
  const actions = node("div", "cloud-buttons");
  const presence = node("div", "cloud-presence");
  presence.setAttribute("aria-label", "Active collaborators");
  const historyButton = button("History", () => { if (manifest) historyDialog(manifest, selected); }, undefined, "list");
  const sharing = button("Share", () => { if (manifest) shareProject(manifest); }, "cloud-button-primary", "externalLink");
  const settings = button("Project settings", () => { if (manifest) projectSettings(manifest); }, undefined, "gear");
  const native = node("a", "cloud-button-secondary", "Open in Quire");
  native.hidden = desktop;
  actions.append(presence, historyButton, settings, native, sharing);
  top.append(back, name, actions);
  const main = node("main", "cloud-workbench");
  const sidebar = node("aside", "cloud-files");
  const head = node("header", "cloud-files-head");
  const newFile = button("New file", () => fileDialog("file"), "cloud-tool", "plus");
  const folder = button("New folder", () => fileDialog("folder"), "cloud-tool", "folderPlus");
  const importFile = button("Upload", () => chooseFiles(true, false, files => run(() => upload(files, manifest))), "cloud-tool", "upload");
  for (const tool of [newFile, folder, importFile]) {
    tool.title = tool.textContent.trim();
    tool.setAttribute("aria-label", tool.title);
    tool.replaceChildren(tool.querySelector("svg")!);
  }
  head.append(node("strong", "", "Files"), newFile, folder, importFile);
  const files = node("div", "cloud-file-list");
  sidebar.append(head, files);
  const pane = node("section", "cloud-source");
  const bar = node("header", "cloud-source-head");
  const filename = node("strong");
  const tools = node("div", "cloud-buttons");
  const find = button("Find", () => { if (editor) openSearchPanel(editor); }, "cloud-tool", "search");
  const format = button("Format", () => {
    if (editor && selected && manifest?.role !== "viewer") formatLatex(editor, selected.path, preferences);
  }, "cloud-tool", "format");
  const rename = button("Rename", () => { if (selected) renameFile(selected); }, "cloud-tool");
  const remove = button("Remove", () => { if (selected) deleteFile(selected); }, "cloud-tool");
  tools.append(find, format, rename, remove);
  bar.append(filename, tools);
  const editorHost = node("div", "editor cloud-editor");
  const footer = node("footer", "cloud-editor-footer");
  const status = node("span", "cloud-live-status");
  status.setAttribute("role", "status");
  const copy = button("Download draft", downloadDraft, "cloud-tool");
  const retry = button("Retry", () => live?.retry(), "cloud-tool");
  copy.hidden = retry.hidden = true;
  const cursor = node("span", "cloud-cursor");
  footer.append(status, copy, retry, cursor);
  pane.append(bar, editorHost, footer);
  main.append(sidebar, pane);
  root.replaceChildren(top, main);
  const collapsed = new Set<string>();

  drawFileHeader = () => {
    const role = manifest?.role ?? "viewer";
    name.textContent = manifest?.name ?? project.name;
    sharing.hidden = settings.hidden = role !== "owner";
    newFile.hidden = folder.hidden = importFile.hidden = role === "viewer";
    filename.textContent = selected?.path ?? "Source";
    filename.title = filename.textContent;
    native.href = cloudDeepLink(location.origin, project.id, selected?.kind === "file" ? selected.path : undefined);
    find.disabled = !editor;
    format.disabled = !editor || role === "viewer";
    rename.disabled = remove.disabled = !selected || role === "viewer";
  };
  drawFiles = () => {
    files.replaceChildren();
    for (const entry of manifest?.entries ?? []) {
      if ([...collapsed].some(prefix => entry.path.startsWith(prefix + "/"))) continue;
      const folder = entry.kind === "folder";
      const name = entry.path.split("/").at(-1)!;
      const row = button(name, () => {
        if (!folder) return run(() => selectFile(entry));
        if (collapsed.has(entry.path)) collapsed.delete(entry.path);
        else collapsed.add(entry.path);
        drawFiles();
        files.querySelector<HTMLButtonElement>(`[data-entry="${entry.id}"]`)?.focus();
      }, "cloud-file-row", folder ? collapsed.has(entry.path) ? "folder" : "folderOpen" : entry.editable ? "fileCode" : "file");
      row.dataset.entry = entry.id;
      row.title = entry.path;
      row.style.paddingLeft = 9 + (entry.path.split("/").length - 1) * 13 + "px";
      if (folder) {
        row.setAttribute("aria-expanded", String(!collapsed.has(entry.path)));
        if (manifest?.role !== "viewer") row.addEventListener("contextmenu", event => {
          event.preventDefault();
          formDialog(entry.path, [button("Rename or move", () => {
            document.querySelector<HTMLDialogElement>(".cloud-dialog[open]")?.close();
            renameFile(entry);
          }), button("Remove folder", () => {
            document.querySelector<HTMLDialogElement>(".cloud-dialog[open]")?.close();
            deleteFile(entry);
          })]);
        });
      }
      if (selected?.id === entry.id) row.setAttribute("aria-current", "true");
      files.append(row);
    }
    if (!files.childElementCount) files.append(node("p", "cloud-empty", "No files in this project."));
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
          collaboration: [yCollab(opened.text, opened.awareness), Prec.high(keymap.of([
            ...yUndoManagerKeymap, { key: "Mod-s", run() { opened.flush(); return true; } },
          ]))],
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

async function start() {
  const id = parameters.get("project");
  if (!isCloudId(id)) return renderDrive("projects");
  try { workbench(await json<CloudManifest>("projects/" + id)); } catch (error) {
    await renderDrive("projects");
    notify(errorText(error), true);
  }
}

json<{ account: CloudAccount }>("session").then(async result => {
  account = result.account;
  await start();
}).catch(() => login(desktop ? "Use your Quire Cloud account to access this workspace." : ""));
