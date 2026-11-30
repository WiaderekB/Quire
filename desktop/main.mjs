import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, protocol, safeStorage, shell } from "electron";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicWrite, createSource, listFiles, listWorkspace, projectPath, readSource, saveSource, withProjectWrite } from "./files.mjs";
import { compileProject } from "./latex.mjs";
import { pdfToSource, sourceToPdf } from "./synctex.mjs";
import { indexProject, searchSources } from "./project-navigation.mjs";
import { createProjectDirectory, importProjectFiles, moveProjectEntry, projectEntry, relocatePath, validProjectName } from "./project-files.mjs";
import { resolveShortcut, validateShortcuts } from "./shortcuts.mjs";
import { importTemplates, listTemplates, projectTemplate, removeTemplate } from "./template-library.mjs";
import { isEditorFont } from "./editor-fonts.mjs";
import { blankLineStyles, braceStyles, defaultFormatStyle, indentWidths } from "./latex-format.mjs";
import { cloudPath, cloudProjectUrl, cloudScheme, isCloudId, maxCloudFileBytes, parseCloudDeepLink } from "../shared/cloud.mjs";
import { CloudClient, CloudRequestError, downloadCloudProject, refreshCloudCache, syncCloudMirror, writeCloudBaseline } from "./cloud.mjs";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const example = path.join(appRoot, "example");
const renderer = path.join(appRoot, "dist");
const origin = "quire://app";
const isMac = process.platform === "darwin";
const engines = ["pdflatex", "xelatex", "lualatex"];
const appearances = ["system", "light", "dark"];
let window;
let state;
let statePath;
let templateDirectory;
let stateWrites = Promise.resolve();
let approvedClose = false;
let requestedClose = false;
let requestedQuit = false;
let focusMode = false;
let focusFullscreen = false;
const projectWrites = new Map();
const cloudWrites = new Map();
const previews = new Map();
const symbolIndexes = new Map();
const projectLocations = new Set();
const onlineProjects = new Map();
const liveSockets = new Map();
let activeWorkspaceId;
let cloudClient;
let pendingCloudLink;
let deviceSignIn;
let syncingInactive = false;

app.setName("Quire");
if (!app.isPackaged && process.env.QUIRE_DATA_DIR) app.setPath("userData", path.resolve(process.env.QUIRE_DATA_DIR));
protocol.registerSchemesAsPrivileged([{
  scheme: "quire",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);
app.on("open-url", (event, url) => { event.preventDefault(); receiveCloudLink(url); });

function saveState() {
  const content = JSON.stringify(state, null, 2);
  const operation = stateWrites.catch(() => {}).then(() => atomicWrite(statePath, content));
  stateWrites = operation;
  return operation;
}

function serialize(id, callback) {
  const operation = (projectWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(callback);
  projectWrites.set(id, operation);
  return operation.finally(() => {
    if (projectWrites.get(id) === operation) projectWrites.delete(id);
  });
}

function getProject(id) {
  const project = onlineProjects.get(id) ?? state.projects.find(entry => entry.id === id);
  if (!project) throw new Error("Open a project first.");
  return project;
}

function publicProject(project) {
  const { id, name, main, engine, cloud } = project;
  return { id, name, main, engine, root: project.cache ? "" : project.root, cloud: cloud ? {
    id: cloud.id, origin: cloud.origin,
    ...(project.cache && { mode: "online", role: project.manifest.role }),
  } : null };
}

async function projectFolderMissing(root) {
  try { return !(await stat(root)).isDirectory(); }
  catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ESTALE"].includes(error.code)) return true;
    throw error;
  }
}

async function recentProjects() {
  return Promise.all(state.projects.map(async project => ({
    ...publicProject(project), missing: await projectFolderMissing(project.root),
  })));
}

function preferences() {
  const {
    appearance, editorSize, tabSize, lineNumbers, lineNumberMode, lineWrapping, autoCompile,
    compileDelay, vimMode, editorFont, lineHeight, autoCloseBrackets, activeLine, formatOnSave, formatWhileTyping,
    braceStyle, blankLines, shortcuts,
  } = state.preferences ?? {};
  let custom = {};
  try { custom = validateShortcuts(shortcuts ?? {}, isMac); } catch { /* Restore the defaults for invalid stored shortcuts. */ }
  return {
    appearance: appearances.includes(appearance) ? appearance : "system",
    editorSize: Number.isInteger(editorSize) && editorSize >= 11 && editorSize <= 22 ? editorSize : 14,
    tabSize: indentWidths.includes(tabSize) ? tabSize : 2,
    lineNumberMode: ["off", "absolute", "relative"].includes(lineNumberMode) ? lineNumberMode : lineNumbers === false ? "off" : "absolute",
    lineWrapping: lineWrapping !== false,
    autoCompile: autoCompile === true,
    compileDelay: [600, 1000, 1600].includes(compileDelay) ? compileDelay : 1000,
    vimMode: vimMode === true,
    editorFont: isEditorFont(editorFont) ? editorFont : "plex",
    lineHeight: [1.4, 1.65, 1.85].includes(lineHeight) ? lineHeight : 1.65,
    autoCloseBrackets: autoCloseBrackets !== false,
    activeLine: activeLine !== false,
    formatOnSave: formatOnSave !== false,
    formatWhileTyping: typeof formatWhileTyping === "boolean" ? formatWhileTyping : formatOnSave !== false,
    braceStyle: braceStyles.includes(braceStyle) ? braceStyle : defaultFormatStyle.braceStyle,
    blankLines: blankLineStyles.includes(blankLines) ? blankLines : defaultFormatStyle.blankLines,
    shortcuts: custom,
  };
}

function windowBackground() {
  return nativeTheme.shouldUseDarkColors ? "#111111" : "#eff1f3";
}

function validateName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length > 80 || !validProjectName(name)) {
    throw new Error("Enter a project folder name of up to 80 characters, without slashes or colons.");
  }
  return name;
}

async function rememberLocation(location) {
  const root = await realpath(location);
  if (!(await lstat(root)).isDirectory()) return null;
  projectLocations.add(root);
  return root;
}

async function defaultProjectLocation() {
  for (const location of [state.projectLocation, app.getPath("documents"), app.getPath("home")]) {
    if (typeof location !== "string" || !location) continue;
    try {
      const root = await rememberLocation(location);
      if (root) return root;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ESTALE"].includes(error.code)) throw error;
    }
  }
  throw new Error("Choose a location for the new project.");
}

function projectLocation(location) {
  if (!projectLocations.has(location)) throw new Error("Choose a location for the new project.");
  return location;
}

function checkMainDocument(project, files) {
  if (!files.some(file => file.path === project.main)) {
    project.main = files.find(file => file.path === "main.tex")?.path ??
      files.find(file => file.path.toLowerCase().endsWith(".tex"))?.path ?? null;
  }
}

function currentPreview(project, preview, files) {
  return !!preview && preview.main === project.main && preview.engine === project.engine &&
    preview.files.length === files.length &&
    preview.files.every((file, index) => file.path === files[index].path && file.stamp === files[index].stamp);
}

async function describeWorkspace(project, { files, folders }, includePreview = true) {
  const preview = previews.get(project.id);
  let sources = files;
  if (project.cache) {
    const stamps = new Map(files.map(file => [file.path, file.stamp]));
    sources = project.manifest.entries.filter(entry => entry.kind === "file").map(entry => ({
      path: entry.path, editable: entry.editable, cloudEntry: entry.id,
      stamp: stamps.get(entry.path) ?? "cloud:" + entry.revision,
    })).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  }
  return {
    project: publicProject(project),
    files: sources, folders, recent: await recentProjects(), preview: includePreview ? preview?.bytes : undefined,
    previewStale: !!preview && !currentPreview(project, preview, files),
    syncAvailable: !!preview?.mapping,
    issues: includePreview ? preview?.issues : undefined,
  };
}

async function activate(project, location) {
  if (!project.cache && await projectFolderMissing(project.root)) {
    throw new CloudRequestError(404, "The local project folder is unavailable.", "PROJECT_FOLDER_MISSING");
  }
  const entries = await listWorkspace(project.root);
  checkMainDocument(project, entries.files);
  activeWorkspaceId = project.id;
  if (project.cache) return describeWorkspace(project, entries);
  if (location) state.projectLocation = location;
  state.active = project.id;
  state.projects = [project, ...state.projects.filter(entry => entry.id !== project.id)];
  await saveState();
  return describeWorkspace(project, entries);
}

async function samplePreview(project, files) {
  const originals = (await listFiles(example)).filter(file => file.path !== "preview.pdf");
  if (originals.length !== files.length ||
      !originals.every((file, index) => file.path === files[index].path)) return;
  try {
    const unchanged = (await Promise.all(files.map(async ({ path: relative }) =>
      (await readFile(path.join(project.root, relative))).equals(await readFile(path.join(example, relative))),
    ))).every(Boolean);
    if (unchanged) return new Uint8Array(await readFile(path.join(example, "preview.pdf")));
  } catch (error) {
    if (!["ENOENT", "EACCES"].includes(error.code)) throw error;
  }
}

async function openProjectFolder(directory) {
  const root = await realpath(directory);
  const existing = state.projects.find(project => project.root === root);
  return activate(existing ?? { id: randomUUID(), name: path.basename(root), root, main: null, engine: "pdflatex" });
}

async function addProjectFiles(project, folder, paths) {
  if (project.cache) return serialize(project.id, async () => {
    const client = requireCloud(project);
    const added = [];
    const skipped = [];
    let error;
    for (const source of paths) {
      try {
        const info = await lstat(source);
        const relative = cloudPath(folder ? folder + "/" + path.basename(source) : path.basename(source));
        if (!info.isFile() || info.size > maxCloudFileBytes) {
          skipped.push(path.basename(source));
          continue;
        }
        await client.put(project.cloud.id, { path: relative, kind: "file" }, null, await readFile(source));
        added.push(relative);
      } catch (reason) {
        if (reason.status === 409 || reason.status === 400 || reason.code === "ENOENT") skipped.push(path.basename(source));
        else { error = reason.message; break; }
      }
    }
    return { workspace: await refreshOnlineProject(project), added, skipped, error };
  });
  return serialize(project.id, () => withProjectWrite(project.root, async () => {
    const result = await importProjectFiles(project.root, folder, paths);
    return { ...result, workspace: await activate(project) };
  }));
}

async function syncMapping(id) {
  const project = getProject(id);
  const preview = previews.get(id);
  if (!preview?.mapping) throw new Error("Compile the project to enable jumps between source and PDF.");
  if (!currentPreview(project, preview, await listFiles(project.root, "", true))) {
    throw new Error("Compile the current version before jumping between source and PDF.");
  }
  return { project, mapping: preview.mapping, preview };
}

async function initialize() {
  const data = app.getPath("userData");
  await mkdir(data, { recursive: true });
  statePath = path.join(data, "workspace.json");
  templateDirectory = path.join(data, "Templates");
  try {
    state = JSON.parse(await readFile(statePath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    state = { active: null, projects: [] };
    await saveState();
  }
  let modified = false;
  for (const project of state.projects) {
    if (Object.hasOwn(project, "connection")) {
      delete project.connection;
      modified = true;
    }
  }
  if (modified) await saveState();
  const account = state.cloudAccount;
  if (account?.encryptedToken && account.expires > Date.now()) {
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(account.encryptedToken, "base64"));
      if (result) cloudClient = new CloudClient(account.origin, result);
    } catch { /* A locked keyring requires a fresh sign-in. */ }
  }
}

function requireCloud(project) {
  const account = state.cloudAccount;
  if (!cloudClient || account?.expires <= Date.now() || (project && (
    project.cloud?.origin !== account?.origin || project.cloud?.userId !== account?.profile.id
  ))) throw new CloudRequestError(401, "Sign in to the Quire Cloud account for this folder.");
  return cloudClient;
}

function cloudBaseline(project) {
  return path.join(app.getPath("userData"), "Cloud sync", project.id + ".json");
}

async function syncMirror(project) {
  if (!project.cloud) throw new Error("Add this folder to Quire Cloud first.");
  const client = requireCloud(project);
  const current = cloudWrites.get(project.id);
  if (current) return current;
  const sync = syncCloudMirror(client, project, cloudBaseline(project));
  cloudWrites.set(project.id, sync);
  return sync.finally(() => cloudWrites.delete(project.id));
}

async function syncInactiveProjects() {
  if (!cloudClient || syncingInactive || requestedQuit) return;
  syncingInactive = true;
  try {
    for (const project of state.projects) {
      if (!project.cloud || (window && project.id === activeWorkspaceId) || projectWrites.has(project.id)) continue;
      try { await syncMirror(project); } catch { /* The active folder reports sync errors when opened. */ }
    }
  } finally {
    syncingInactive = false;
  }
}

async function refreshOnlineProject(project) {
  const client = requireCloud(project);
  const manifest = await client.project(project.cloud.id);
  await refreshCloudCache(client, manifest, project.root, project.cache);
  project.manifest = manifest;
  project.name = manifest.name;
  const files = await listWorkspace(project.root);
  checkMainDocument(project, files.files);
  return describeWorkspace(project, files, false);
}

function onlineEntry(project, relative) {
  const entry = project.manifest.entries.find(item => item.path === relative);
  if (!entry) throw new CloudRequestError(404, "This item is no longer available in Quire Cloud.");
  return entry;
}

function closeCloudSocket(id) {
  const socket = liveSockets.get(id);
  liveSockets.delete(id);
  socket?.close();
}

function closeCloudSockets() {
  for (const [channel, socket] of liveSockets) {
    window?.webContents.send("quire:cloud-live", { channel, type: "message",
      text: JSON.stringify({ type: "error", status: 401, message: "The Quire Cloud session changed. Reopen the project to continue." }) });
    closeCloudSocket(channel);
    if (socket.readyState === 0) socket.terminate();
  }
}

async function useCloudSession(next, result, current = () => true) {
  const { account, expires } = next.useSession(result);
  const configuration = { origin: next.origin, profile: account, expires };
  try {
    if (await safeStorage.isAsyncEncryptionAvailable() &&
        (isMac || !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()))) {
      configuration.encryptedToken = (await safeStorage.encryptStringAsync(next.token)).toString("base64");
    }
  } catch { /* Keep this session in memory when its keyring is unavailable. */ }
  if (!current()) {
    void next.request("session", { method: "DELETE" }).catch(() => {});
    throw new Error("This sign-in was cancelled.");
  }
  const previous = cloudClient;
  cloudClient = next;
  state.cloudAccount = configuration;
  closeCloudSockets();
  await saveState();
  if (previous) void previous.request("session", { method: "DELETE" }).catch(() => {});
  return account;
}

function receiveCloudLink(input) {
  const link = parseCloudDeepLink(input);
  if (!link) return;
  pendingCloudLink = link;
  if (state && app.isReady()) deliverCloudLink();
}

function deliverCloudLink() {
  const link = pendingCloudLink;
  if (!link) return;
  if (!window) {
    createWindow();
  } else if (!window.webContents.isLoadingMainFrame()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    window.webContents.send("quire:command", "cloud-link");
  }
}

function isFullscreen() {
  return !!window && (window.isFullScreen() || (isMac && window.isSimpleFullScreen()));
}

function reportFullscreen(active = isFullscreen()) {
  window?.webContents.send("quire:fullscreen-changed", active);
}

const actions = {
  cloudInfo() {
    const account = state.cloudAccount;
    return {
      origin: account?.origin ?? "",
      account: cloudClient && account?.expires > Date.now() ? account.profile : null,
      email: account?.profile.email ?? "",
    };
  },
  async cloudSignIn(origin, email, password) {
    if (typeof email !== "string" || email.length > 254 || typeof password !== "string" || password.length > 128) {
      throw new Error("Enter your Quire Cloud email and password.");
    }
    deviceSignIn = undefined;
    const next = new CloudClient(origin);
    return useCloudSession(next, await next.signIn(email, password));
  },
  async cloudBeginSignIn(origin) {
    const client = new CloudClient(origin);
    const request = { client };
    deviceSignIn = request;
    try {
      const grant = await client.beginSignIn();
      if (!/^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(grant.code) || !/^[\w-]{43}$/.test(grant.key) ||
          !Number.isSafeInteger(grant.interval) || grant.interval < 1_000 || !Number.isSafeInteger(grant.expires) ||
          grant.expires <= Date.now()) throw new Error("This address did not return a Quire sign-in request.");
      if (deviceSignIn !== request) throw new Error("This sign-in was cancelled.");
      Object.assign(request, grant);
      const url = new URL("/", client.origin);
      url.searchParams.set("pair", grant.code);
      await shell.openExternal(url.href);
      return { code: grant.code, expires: grant.expires, interval: grant.interval };
    } catch (error) {
      if (deviceSignIn === request) deviceSignIn = undefined;
      throw error;
    }
  },
  async cloudPollSignIn() {
    const current = deviceSignIn;
    if (!current?.key) return { status: "expired" };
    const result = await current.client.pollSignIn(current.key);
    if (current !== deviceSignIn) {
      if (result.status === "approved") {
        current.client.useSession(result);
        void current.client.request("session", { method: "DELETE" }).catch(() => {});
      }
      return { status: "expired" };
    }
    if (result.status === "pending") return { status: "pending", interval: result.interval };
    try {
      if (result.status === "approved") {
        const account = await useCloudSession(current.client, result, () => current === deviceSignIn);
        return { status: "approved", account };
      }
      return { status: result.status === "denied" ? "denied" : "expired" };
    } finally {
      if (deviceSignIn === current) deviceSignIn = undefined;
    }
  },
  cloudCancelSignIn() { deviceSignIn = undefined; },
  async cloudSignOut() {
    deviceSignIn = undefined;
    const previous = cloudClient;
    cloudClient = undefined;
    if (state.cloudAccount) {
      delete state.cloudAccount.encryptedToken;
      state.cloudAccount.expires = 0;
      await saveState();
    }
    closeCloudSockets();
    if (previous) void previous.request("session", { method: "DELETE" }).catch(() => {});
  },
  cloudPendingLink() {
    const link = pendingCloudLink;
    pendingCloudLink = undefined;
    return link ?? null;
  },
  async cloudProjects() {
    const client = requireCloud();
    const [account, projects] = await Promise.all([client.account(), client.projects()]);
    return { account, projects };
  },
  cloudProject(id) { return requireCloud().project(id); },
  async cloudBrowse(project, file) {
    if (project !== undefined && !isCloudId(project)) throw new Error("Choose a cloud project.");
    if (file !== undefined) file = cloudPath(file);
    await shell.openExternal(cloudProjectUrl(requireCloud().origin, project, file));
  },
  async cloudOpenOnline(id) {
    const client = requireCloud();
    const account = state.cloudAccount;
    const existing = [...onlineProjects.values()].find(project => project.cloud.id === id &&
      project.cloud.userId === account.profile.id && project.cloud.origin === account.origin);
    if (existing) return serialize(existing.id, async () => {
      const workspace = await refreshOnlineProject(existing);
      activeWorkspaceId = existing.id;
      void client.remember(id).catch(() => {});
      return { ...workspace, preview: previews.get(existing.id)?.bytes };
    });
    const manifest = await client.project(id);
    const root = await mkdtemp(path.join(await realpath(app.getPath("temp")), "quire-online-"));
    const project = { id: randomUUID(), name: manifest.name, root, main: manifest.main, engine: "pdflatex", cache: new Map(), manifest,
      cloud: { id, origin: account.origin, userId: account.profile.id } };
    try {
      await refreshCloudCache(client, manifest, root, project.cache);
      if (client !== cloudClient) throw new CloudRequestError(401, "Sign in to open this project.");
      onlineProjects.set(project.id, project);
      const workspace = await activate(project);
      void client.remember(id).catch(() => {});
      return workspace;
    } catch (error) {
      onlineProjects.delete(project.id);
      await rm(root, { force: true, recursive: true });
      throw error;
    }
  },
  cloudLiveOpen(id, entry, channel) {
    const project = getProject(id);
    if (id !== activeWorkspaceId || !project.cache || !isCloudId(channel) ||
        !project.manifest.entries.some(file => file.id === entry && file.editable) || liveSockets.size >= 12) {
      throw new Error("Open a cloud source file first.");
    }
    closeCloudSocket(channel);
    const socket = requireCloud(project).connect(project.cloud.id, entry);
    liveSockets.set(channel, socket);
    const emit = (type, text) => window?.webContents.send("quire:cloud-live", { channel, type, text });
    socket.on("message", message => emit("message", message.toString()));
    socket.once("error", () => { /* The close event starts a reconnect. */ });
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      if ([401, 403, 404, 410].includes(response.statusCode)) {
        emit("message", JSON.stringify({ type: "error", status: response.statusCode, message: response.statusCode === 401
          ? "Sign in to Quire Cloud to resume editing." : "This cloud file is no longer available." }));
      }
      socket.terminate();
    });
    socket.once("close", () => {
      if (liveSockets.get(channel) !== socket) return;
      liveSockets.delete(channel);
      emit("close");
    });
  },
  cloudLiveSend(channel, text) {
    const socket = liveSockets.get(channel);
    if (socket?.readyState === 1 && typeof text === "string" && text.length <= 24 * 1024 * 1024) socket.send(text);
  },
  cloudLiveClose: closeCloudSocket,
  async cloudUpload(id) {
    const project = getProject(id);
    const client = requireCloud();
    if (!project.cloud) {
      await serialize(id, async () => {
        if (project.cloud) return;
        const created = await client.create(project.name);
        const configuration = state.cloudAccount;
        if (client !== cloudClient) throw new CloudRequestError(401, "The Quire Cloud account changed.");
        project.cloud = { id: created.id, origin: configuration.origin, userId: configuration.profile.id };
        await saveState();
      });
    }
    return publicProject(project);
  },
  async cloudDownload(id, name, location, mirror) {
    const client = requireCloud();
    const parent = projectLocation(location);
    const account = state.cloudAccount;
    const existing = mirror && state.projects.find(project => project.cloud?.id === id &&
      project.cloud.origin === account.origin && project.cloud.userId === account.profile.id);
    if (existing && !await projectFolderMissing(existing.root)) return activate(existing);
    const manifest = await client.project(id);
    if (mirror && manifest.role === "viewer") throw new Error("Choose Download a copy for a view-only project.");
    let baseline;
    const root = await createProjectDirectory(parent, validateName(name), async stage => {
      baseline = await downloadCloudProject(client, manifest, stage);
    });
    const project = { id: existing?.id ?? randomUUID(), name: validateName(name), root, main: manifest.main, engine: "pdflatex" };
    if (mirror) {
      project.cloud = { id, origin: account.origin, userId: account.profile.id };
      await writeCloudBaseline(cloudBaseline(project), baseline);
    }
    void client.remember(id).catch(() => {});
    return activate(project, parent);
  },
  async cloudDetach(id) {
    const project = getProject(id);
    if (project.cache) throw new Error("Save a local copy to work offline.");
    await cloudWrites.get(id)?.catch(() => {});
    return serialize(id, async () => {
      delete project.cloud;
      await saveState();
      return publicProject(project);
    });
  },
  cloudSync(id) {
    const project = getProject(id);
    if (project.cache) throw new Error("Refresh the online workspace to get the latest files.");
    return syncMirror(project);
  },
  setFocusMode(active) {
    if (typeof active !== "boolean") throw new TypeError("Choose a valid focus mode.");
    if (!window || focusMode === active) return;
    focusMode = active;
    // Leave a fullscreen session the user entered before Focus mode in place.
    const changeFullscreen = active ? !isFullscreen() : focusFullscreen;
    if (changeFullscreen) {
      focusFullscreen = active;
      if (isMac) window.setSimpleFullScreen(active);
      else window.setFullScreen(active);
    }
    if (isMac) {
      window.setWindowButtonVisibility(!active);
      reportFullscreen();
    }
  },
  async start() {
    const project = state.projects.find(entry => entry.id === state.active);
    const empty = async () => ({ project: null, files: [], recent: await recentProjects(), preferences: preferences() });
    if (!project) return empty();
    try {
      const workspace = await activate(project);
      workspace.preferences = preferences();
      if (!workspace.preview && project.id === "field-notes" && project.main === "main.tex" && project.engine === "pdflatex") {
        const bytes = await samplePreview(project, workspace.files);
        if (bytes) {
          previews.set(project.id, { bytes, name: "field-notes.pdf", main: project.main, engine: project.engine, files: workspace.files });
          workspace.preview = bytes;
        }
      }
      return workspace;
    } catch (error) {
      if (["PROJECT_FOLDER_MISSING", "ENOENT", "EACCES"].includes(error.code)) {
        return empty();
      }
      throw error;
    }
  },
  async savePreferences(next) {
    const { appearance, editorSize, tabSize, lineNumberMode, lineWrapping, autoCompile, compileDelay,
      vimMode, editorFont, lineHeight, autoCloseBrackets, activeLine, formatOnSave, formatWhileTyping,
      braceStyle, blankLines, shortcuts } = next ?? {};
    if (!appearances.includes(appearance) || !Number.isInteger(editorSize) || editorSize < 11 || editorSize > 22 ||
        !indentWidths.includes(tabSize) || !["off", "absolute", "relative"].includes(lineNumberMode) ||
        ![600, 1000, 1600].includes(compileDelay) || !isEditorFont(editorFont) ||
        ![1.4, 1.65, 1.85].includes(lineHeight) || !braceStyles.includes(braceStyle) || !blankLineStyles.includes(blankLines) ||
        [lineWrapping, autoCompile, vimMode, autoCloseBrackets, activeLine, formatOnSave, formatWhileTyping].some(value => typeof value !== "boolean")) {
      throw new Error("Choose valid settings.");
    }
    const previous = state.preferences;
    const custom = validateShortcuts(shortcuts, isMac);
    state.preferences = { appearance, editorSize, tabSize, lineNumberMode, lineWrapping, autoCompile, compileDelay,
      vimMode, editorFont, lineHeight, autoCloseBrackets, activeLine, formatOnSave, formatWhileTyping,
      braceStyle, blankLines, shortcuts: custom };
    try {
      await saveState();
    } catch (error) {
      state.preferences = previous;
      throw error;
    }
    nativeTheme.themeSource = appearance;
    configureMenu();
    return preferences();
  },
  captureShortcuts(active) {
    window?.webContents.setIgnoreMenuShortcuts(active === true);
  },
  copyMcpConfig(id, write) {
    const project = getProject(id);
    if (project.cache) throw new Error("Save a local copy to use MCP with this project.");
    const server = app.isPackaged
      ? path.join(process.resourcesPath, "mcp", "quire-mcp.mjs")
      : path.join(renderer, "mcp", "quire-mcp.mjs");
    const args = [server, "--project", project.root];
    if (write === true) args.push("--write");
    clipboard.writeText(JSON.stringify({ mcpServers: { quire: { command: "node", args } } }, null, 2));
  },
  async openFolder() {
    const result = await dialog.showOpenDialog(window, { title: "Open a LaTeX project", properties: ["openDirectory"] });
    if (result.canceled) return null;
    return openProjectFolder(result.filePaths[0]);
  },
  selectProject(id) {
    return activate(getProject(id));
  },
  async locateProject(id) {
    const project = state.projects.find(entry => entry.id === id);
    if (!project) throw new Error("Choose a recent project.");
    const result = await dialog.showOpenDialog(window, {
      title: "Locate “" + project.name + "”", buttonLabel: "Use This Folder", properties: ["openDirectory"],
    });
    if (result.canceled) return null;
    const root = await realpath(result.filePaths[0]);
    if (state.projects.some(item => item.id !== id && item.root === root)) {
      throw new Error("This folder is already listed as another project.");
    }
    return serialize(id, async () => {
      await cloudWrites.get(id)?.catch(() => {});
      if (project.cloud && project.root !== root) await writeCloudBaseline(cloudBaseline(project), new Map());
      return activate({ ...project, root });
    });
  },
  async forgetProject(id) {
    state.projects = state.projects.filter(project => project.id !== id);
    if (state.active === id) state.active = null;
    await saveState();
    return recentProjects();
  },
  projectLocation: defaultProjectLocation,
  async chooseProjectLocation(current) {
    const result = await dialog.showOpenDialog(window, {
      title: "Choose project location", buttonLabel: "Choose Location",
      defaultPath: projectLocations.has(current) ? current : await defaultProjectLocation(),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : rememberLocation(result.filePaths[0]);
  },
  listTemplates() {
    return listTemplates(templateDirectory);
  },
  async importTemplates() {
    const result = await dialog.showOpenDialog(window, {
      title: "Add LaTeX classes", buttonLabel: "Add Classes", properties: ["openFile", "multiSelections"],
      filters: [{ name: "LaTeX classes", extensions: ["cls"] }],
    });
    return result.canceled ? null : importTemplates(templateDirectory, result.filePaths);
  },
  dropTemplates(paths) {
    return importTemplates(templateDirectory, paths);
  },
  removeTemplate(id) {
    return removeTemplate(templateDirectory, id, async className => {
      const choice = await dialog.showMessageBox(window, {
        type: "warning", title: "Template library", message: `Remove ${className}.cls from the library?`,
        detail: "Projects created with this class have their own copy.",
        buttons: ["Remove", "Cancel"], defaultId: 1, cancelId: 1, noLink: true,
      });
      return choice.response === 0;
    });
  },
  async newProject(details) {
    const name = validateName(details?.name);
    const location = projectLocation(details?.location);
    const contents = await projectTemplate(templateDirectory, details.template, name);
    const root = await createProjectDirectory(location, name, async staging => {
      for (const [file, text] of Object.entries(contents)) await writeFile(path.join(staging, file), text, { flag: "wx" });
    });
    return activate({ id: randomUUID(), name, root, main: "main.tex", engine: "pdflatex" }, location);
  },
  async reveal(id, relative) {
    const project = getProject(id);
    if (project.cache) {
      if (!relative) throw new Error("Save a local copy to reveal this project folder.");
      const entry = onlineEntry(project, relative);
      if (entry.kind !== "file") throw new Error("Choose a file to download.");
      const result = await dialog.showSaveDialog(window, { title: "Download file", defaultPath: path.basename(relative) });
      if (!result.canceled) await atomicWrite(result.filePath, await requireCloud(project).version(project.cloud.id, entry));
      return;
    }
    if (relative) {
      shell.showItemInFolder(await projectPath(project.root, relative));
    } else {
      const error = await shell.openPath(project.root);
      if (error) throw new Error(error);
    }
  },
  async refresh(id) {
    const project = getProject(id);
    if (project.cache) return serialize(id, () => refreshOnlineProject(project));
    const entries = await listWorkspace(project.root);
    const previous = project.main;
    checkMainDocument(project, entries.files);
    if (project.main !== previous) await saveState();
    return describeWorkspace(project, entries, false);
  },
  searchProject(id, query, options) {
    return searchSources(getProject(id).root, query, options);
  },
  projectSymbols(id) {
    const { root, main } = getProject(id);
    let entry = symbolIndexes.get(id);
    if (!entry) symbolIndexes.set(id, entry = { cache: new Map(), pending: Promise.resolve() });
    const update = entry.pending.catch(() => {}).then(() => indexProject(root, main, entry.cache));
    entry.pending = update;
    return update;
  },
  async read(id, relative) {
    const file = await projectPath(getProject(id).root, relative, { editable: true });
    return readSource(file);
  },
  save(id, relative, contents, version) {
    return serialize(id, async () => {
      const { root, cache } = getProject(id);
      if (cache) throw new Error("Reconnect the live editor to save this file.");
      const file = await projectPath(root, relative, { editable: true });
      return saveSource(file, contents, version, root);
    });
  },
  async recoverSource(id, relative, contents, reason) {
    const project = getProject(id);
    const name = path.basename(relative);
    const choice = await dialog.showMessageBox(window, {
      type: "warning", title: "Unsaved changes", message: `Changes to ${name} could not be saved.`,
      detail: `${reason}\n\nSave your edits to a separate file, or discard them and keep the version on disk.`,
      buttons: ["Save a copy…", "Discard edits", "Cancel"], defaultId: 0, cancelId: 2, noLink: true,
    });
    if (choice.response !== 0) return choice.response === 1;
    const ext = path.extname(name);
    const result = await dialog.showSaveDialog(window, {
      title: "Save a copy of your edits",
      defaultPath: path.join(app.getPath("documents"), `${path.basename(name, ext)} recovered${ext}`),
    });
    if (result.canceled) return false;
    const destination = path.join(await realpath(path.dirname(result.filePath)), path.basename(result.filePath));
    const original = path.join(project.root, relative);
    if (destination === original || await realpath(destination).catch(() => null) === original) {
      throw new Error("Choose a different file for the recovered copy.");
    }
    await atomicWrite(destination, contents);
    return true;
  },
  createFile(id, relative) {
    return serialize(id, async () => {
      const project = getProject(id);
      if (project.cache) {
        await requireCloud(project).put(project.cloud.id, { path: cloudPath(relative), kind: "file" }, null, Buffer.alloc(0));
        return refreshOnlineProject(project);
      }
      await withProjectWrite(project.root, () => createSource(project.root, relative));
      return activate(project);
    });
  },
  createFolder(id, parent, name) {
    const project = getProject(id);
    if (!validProjectName(name)) throw new Error("Enter a valid folder name.");
    if (project.cache) return serialize(id, async () => {
      const relative = cloudPath(parent ? parent + "/" + name : name);
      await requireCloud(project).put(project.cloud.id, { path: relative, kind: "folder" }, null);
      return refreshOnlineProject(project);
    });
    return serialize(id, () => withProjectWrite(project.root, async () => {
      const { file } = await projectEntry(project.root, parent, true);
      await mkdir(path.join(file, name)).catch(error => {
        if (error.code === "EEXIST") throw new Error("A file or folder with that name already exists here.");
        throw error;
      });
      return activate(project);
    }));
  },
  moveEntry(id, from, to) {
    const project = getProject(id);
    if (project.cache) return serialize(id, async () => {
      await requireCloud(project).rename(project.cloud.id, onlineEntry(project, from), to);
      project.main = relocatePath(project.main, from, to);
      return refreshOnlineProject(project);
    });
    return serialize(id, () => withProjectWrite(project.root, async () => {
      await moveProjectEntry(project.root, from, to);
      project.main = relocatePath(project.main, from, to);
      return activate(project);
    }));
  },
  async trashEntry(id, relative) {
    const project = getProject(id);
    const choice = await dialog.showMessageBox(window, {
      type: "warning", title: "Move to Trash", message: `Move “${path.basename(relative)}” to Trash?`,
      detail: project.cloud ? "Quire Cloud records this removal in project history." : "",
      buttons: ["Cancel", "Move to Trash"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice.response !== 1) return null;
    if (project.cache) return serialize(id, async () => {
      await requireCloud(project).remove(project.cloud.id, onlineEntry(project, relative));
      return refreshOnlineProject(project);
    });
    return serialize(id, () => withProjectWrite(project.root, async () => {
      const { file } = await projectEntry(project.root, relative);
      await shell.trashItem(file);
      return activate(project);
    }));
  },
  async importFiles(id, folder) {
    const project = getProject(id);
    const result = await dialog.showOpenDialog(window, { title: "Import files into the project", properties: ["openFile", "multiSelections"] });
    if (result.canceled) return null;
    return addProjectFiles(project, folder, result.filePaths);
  },
  async dropFiles(id, folder, paths) {
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 100 ||
        paths.some(file => typeof file !== "string" || !path.isAbsolute(file))) return null;
    if (paths.length === 1) {
      const info = await lstat(paths[0]);
      if (info.isDirectory()) return { kind: "project", workspace: await openProjectFolder(paths[0]) };
      if (!id && info.isFile() && /\.tex$/i.test(paths[0])) {
        return { kind: "project", workspace: await openProjectFolder(path.dirname(paths[0])), openFile: path.basename(paths[0]) };
      }
    }
    if (!id) throw new Error("Open a project to import files into it.");
    return { kind: "import", ...await addProjectFiles(getProject(id), folder, paths) };
  },
  async configureBuild(id, relative, engine) {
    const project = getProject(id);
    await projectPath(project.root, relative, { editable: true });
    if (!relative.toLowerCase().endsWith(".tex") || !engines.includes(engine)) {
      throw new Error("Choose a TeX main document and a LaTeX engine.");
    }
    const previous = { main: project.main, engine: project.engine };
    project.main = relative;
    project.engine = engine;
    try {
      if (!project.cache) await saveState();
    } catch (error) {
      Object.assign(project, previous);
      throw error;
    }
    return publicProject(project);
  },
  async build(id) {
    const project = getProject(id);
    return serialize(id, async () => {
      if (project.cache) await refreshOnlineProject(project);
      const { root, main, engine } = project;
      if (!main) throw new Error("Add a .tex file to build this project.");
      const files = await listFiles(root, "", true);
      const { mapping, ...result } = await compileProject(root, main, engine);
      if (result.ok) previews.set(id, { bytes: result.bytes, name: result.name, main, engine, files, mapping, issues: result.issues });
      return { ...result, syncAvailable: !!mapping };
    });
  },
  async syncToPdf(id, relative, line, column) {
    if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 1) return null;
    const { project, mapping, preview } = await syncMapping(id);
    await projectPath(project.root, relative, { editable: true });
    const location = await sourceToPdf(mapping, relative, line, column);
    return previews.get(id) === preview ? location : null;
  },
  async syncToSource(id, page, x, y) {
    if (!Number.isInteger(page) || page < 1 || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;
    const { project, mapping, preview } = await syncMapping(id);
    const location = await pdfToSource(mapping, page, x, y);
    if (!location || previews.get(id) !== preview) return null;
    await projectPath(project.root, location.path, { editable: true });
    return location;
  },
  async exportPdf(id) {
    const project = getProject(id);
    const preview = previews.get(id);
    if (!currentPreview(project, preview, await listFiles(project.root, "", true))) {
      throw new Error("Build the current document before exporting.");
    }
    const result = await dialog.showSaveDialog(window, {
      title: "Save PDF", defaultPath: preview.name, filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (result.canceled) return false;
    await atomicWrite(result.filePath, preview.bytes, 0o644);
    return true;
  },
  async close(confirm) {
    if (confirm) {
      await Promise.allSettled(projectWrites.values());
      await stateWrites;
    }
    requestedClose = false;
    if (confirm && window) {
      approvedClose = true;
      window.close();
      if (requestedQuit) app.quit();
    }
    requestedQuit = false;
  },
};

function configureMenu() {
  const custom = preferences().shortcuts;
  function command(label, name) {
    return { label, accelerator: resolveShortcut(name, custom), click: () => window?.webContents.send("quire:command", name) };
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: "Quire", submenu: [
      { role: "about" },
      command("Settings…", "settings"),
      { type: "separator" },
      { role: "services" },
      { type: "separator" },
      { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" }, { role: "quit" },
    ] }] : []),
    { label: "File", submenu: [
      command("New Project…", "new"),
      command("Template Library…", "templates"),
      command("Open Folder…", "open"),
      command("New File…", "new-file"),
      command("Import Files…", "import"),
      { type: "separator" },
      command("Save", "save"),
      command("Format Document", "format-document"),
      command("Save PDF…", "export"),
      command("Build", "build"),
      command("Find in File…", "find"),
      command("Find and Replace…", "find-options"),
      command("Search Project…", "project-search"),
      command("Quick Open…", "quick-open"),
      command("Go to Line…", "goto-line"),
      command("Insert LaTeX Block…", "insert-block"),
      command("Reveal Source in PDF", "reveal-pdf"),
      command("Quire Cloud…", "cloud"),
      command("Sync with Quire Cloud", "sync"),
      ...(isMac ? [] : [command("Settings…", "settings")]),
      { type: "separator" },
      command("Close Tab", "close-tab"),
      command("Reopen Closed Tab", "reopen-tab"),
      { role: "close", label: "Close Window", accelerator: "CmdOrCtrl+Shift+W" },
    ] },
    { role: "editMenu" },
    { label: "View", submenu: [
      command("Source", "source-view"),
      command("Split", "split-view"),
      command("PDF", "pdf-view"),
      command("Toggle Sidebar", "toggle-sidebar"),
      command("Focus Mode", "focus-mode"),
      { type: "separator" },
      command("Previous Tab", "previous-tab"),
      command("Next Tab", "next-tab"),
      { type: "separator" },
      command("Fit PDF Page", "pdf-fit"),
      command("Build Issues", "issues"),
      command("Keyboard Shortcuts", "shortcuts"),
    ] },
    { role: "windowMenu" },
  ]));
}

function createWindow() {
  approvedClose = false;
  requestedClose = false;
  focusMode = focusFullscreen = false;
  window = new BrowserWindow({
    title: "Quire",
    width: 1440,
    height: 920,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: windowBackground(),
    titleBarStyle: isMac ? "hiddenInset" : "default",
    ...(isMac ? { trafficLightPosition: { x: 18, y: 20 } } : {}),
    webPreferences: {
      preload: path.join(appRoot, "desktop", "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (!isMac) window.setAutoHideMenuBar(true);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.on("did-finish-load", () => { reportFullscreen(); deliverCloudLink(); });
  window.on("enter-full-screen", () => reportFullscreen(true));
  window.on("leave-full-screen", () => {
    reportFullscreen(false);
    if (!focusMode) return;
    focusMode = focusFullscreen = false;
    if (isMac) window.setWindowButtonVisibility(true);
    window.webContents.send("quire:command", "leave-focus-mode");
  });
  window.on("close", event => {
    if (approvedClose) return;
    event.preventDefault();
    if (!requestedClose) {
      requestedClose = true;
      window.webContents.send("quire:prepare-close");
    }
  });
  window.on("closed", () => { window = null; closeCloudSockets(); });
  void window.loadURL(`${origin}/index.html`);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, args) => {
    const link = args.find(part => part.startsWith(cloudScheme + ":"));
    if (link) receiveCloudLink(link);
    else if (window) window.focus();
    else if (app.isReady()) createWindow();
  });
  app.on("before-quit", () => { requestedQuit = true; });
  app.on("will-quit", () => {
    for (const project of onlineProjects.values()) {
      try { rmSync(project.root, { recursive: true, force: true }); } catch { /* The system temp directory can clean up later. */ }
    }
  });
  app.whenReady().then(async () => {
    protocol.handle("quire", request => {
      const url = new URL(request.url);
      const asset = path.resolve(renderer, "." + decodeURIComponent(url.pathname));
      if (url.host !== "app" || !asset.startsWith(renderer + path.sep)) return new Response(null, { status: 404 });
      return net.fetch(pathToFileURL(asset).href);
    });
    await initialize();
    nativeTheme.themeSource = preferences().appearance;
    nativeTheme.on("updated", () => window?.setBackgroundColor(windowBackground()));
    if (isMac && !app.isPackaged) app.dock.setIcon(path.join(appRoot, "assets", "icon.png"));
    for (const [action, handler] of Object.entries(actions)) {
      ipcMain.handle(`quire:${action}`, async (event, ...args) => {
        if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame ||
            !event.senderFrame.url.startsWith(origin + "/")) {
          return { ok: false, error: "This action is only available in the Quire window." };
        }
        try {
          return { ok: true, value: await handler(...args) };
        } catch (error) {
          return { ok: false, error: error.message || "This operation could not finish.", code: error.code };
        }
      });
    }
    configureMenu();
    if (app.isPackaged) app.setAsDefaultProtocolClient(cloudScheme);
    if (!pendingCloudLink) pendingCloudLink = parseCloudDeepLink(process.argv.find(part => part.startsWith(cloudScheme + ":")));
    createWindow();
    setInterval(() => { void syncInactiveProjects(); }, 30_000).unref();
    app.on("activate", () => { if (!window) createWindow(); });
  }).catch(error => {
    dialog.showErrorBox("Quire couldn’t start", error.message);
    app.exit(1);
  });
  app.on("window-all-closed", () => { if (!isMac) app.quit(); });
}
