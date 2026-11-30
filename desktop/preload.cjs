const { contextBridge, ipcRenderer, webUtils } = require("electron");

const actions = [
  "start", "openFolder", "selectProject", "locateProject", "forgetProject", "newProject",
  "projectLocation", "chooseProjectLocation", "listTemplates", "importTemplates", "removeTemplate",
  "reveal", "refresh", "read", "save", "recoverSource", "createFile", "configureBuild",
  "build", "exportPdf", "savePreferences", "copyMcpConfig", "close",
  "cloudInfo", "cloudSignIn", "cloudBeginSignIn", "cloudPollSignIn", "cloudCancelSignIn", "cloudSignOut",
  "cloudPendingLink", "cloudProjects", "cloudProject", "cloudBrowse", "cloudOpenOnline",
  "cloudLiveOpen", "cloudLiveSend", "cloudLiveClose",
  "cloudUpload", "cloudDownload", "cloudDetach", "cloudSync",
  "searchProject", "projectSymbols", "syncToPdf", "syncToSource", "captureShortcuts",
  "moveEntry", "trashEntry", "importFiles", "createFolder", "setFocusMode",
];
async function invoke(action, ...args) {
  const result = await ipcRenderer.invoke(`quire:${action}`, ...args);
  // Structured clone preserves Error.message, but drops custom properties.
  if (!result.ok && (result.code?.startsWith("CLOUD_") || result.code === "PROJECT_FOLDER_MISSING")) {
    return Promise.reject({ message: result.error, code: result.code });
  }
  if (!result.ok) throw new Error(result.error);
  return result.value;
}
const api = Object.fromEntries(actions.map(action => [
  action, (...args) => invoke(action, ...args),
]));

contextBridge.exposeInMainWorld("quire", {
  ...api,
  dropFiles: (id, folder, files) => invoke("dropFiles", id, folder, files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  dropTemplates: files => invoke("dropTemplates", files.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  platform: process.platform,
  onCommand: callback => ipcRenderer.on("quire:command", (_event, name) => callback(name)),
  onFullscreenChange: callback => ipcRenderer.on("quire:fullscreen-changed", (_event, active) => callback(active)),
  onPrepareClose: callback => ipcRenderer.on("quire:prepare-close", () => callback()),
  onCloudLive: callback => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("quire:cloud-live", listener);
    return () => ipcRenderer.removeListener("quire:cloud-live", listener);
  },
});
