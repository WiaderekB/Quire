export const cloudScheme = "quire-cloud";
export const maxCloudFileBytes = 64 * 1024 * 1024;
export const maxCloudSourceBytes = 4 * 1024 * 1024;
export const maxCloudDocumentBytes = 16 * 1024 * 1024;
export const cloudQuota = 1_000_000_000;
export const sessionCookie = "quire_session";
export const accountRoles = ["superuser", "pro", "user"];
export const projectRoles = ["editor", "viewer"];
export const sourceExtensions = new Set([
  ".tex", ".bib", ".sty", ".cls", ".bst", ".ltx", ".tikz", ".pgf", ".txt",
  ".md", ".csv", ".tsv", ".latex", ".bbl", ".cfg", ".def",
]);
const generatedFile = /\.(?:aux|fls|fdb_latexmk|log|synctex\.gz|toc|out|blg|bcf|run\.xml)$/i;
const reservedName = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function cloudOrigin(input) {
  if (typeof input !== "string" || input.length > 2048) throw new Error("Enter a Quire Cloud server address.");
  let url;
  try { url = new URL(input.trim()); } catch { throw new Error("Enter a valid server address, including https://."); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Use the server’s HTTPS address. HTTP is available on localhost.");
  }
  return url.origin;
}

export function cloudPath(input) {
  if (typeof input !== "string" || !input || input.length > 1024) throw new Error("Choose a path inside the project.");
  const parts = input.split("/");
  if (parts.length > 48 || parts.some((part, index) => {
    const allowedHidden = index === parts.length - 1 && [".gitignore", ".latexmkrc"].includes(part);
    return !part || part.length > 180 || /[\\:<>|?*"\u0000-\u001f\u007f]/.test(part) ||
      /[ .]$/.test(part) || reservedName.test(part) || generatedFile.test(part) ||
      (part.startsWith(".") && !allowedHidden) || part.toLowerCase() === "node_modules";
  })) throw new Error("Choose a portable project path. Hidden folders and build output are skipped.");
  return parts.map(part => part.normalize("NFC")).join("/");
}

export function editableCloudPath(relative) {
  const name = relative.split("/").at(-1);
  return [".gitignore", ".latexmkrc"].includes(name) || sourceExtensions.has(name.slice(name.lastIndexOf(".")).toLowerCase());
}

export function isCloudId(value) { return typeof value === "string" && uuid.test(value); }

export function cloudSize(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = bytes > 0 ? Math.min(Math.floor(Math.log10(bytes) / 3), units.length - 1) : 0;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: index === 0 ? 0 : 1 }).format(bytes / 1000 ** index) + " " + units[index];
}

export function cloudProjectUrl(origin, project, file, desktop = false) {
  const url = new URL("/", origin);
  if (project) url.searchParams.set("project", project);
  if (file) url.searchParams.set("file", file);
  if (desktop) url.searchParams.set("app", "1");
  return url.href;
}

export function cloudDeepLink(origin, project, file, copy = false) {
  const url = new URL(cloudScheme + "://open");
  url.searchParams.set("server", origin);
  url.searchParams.set("project", project);
  if (file) url.searchParams.set("file", file);
  if (copy) url.searchParams.set("copy", "1");
  return url.href;
}

export function parseCloudDeepLink(input) {
  try {
    if (typeof input !== "string" || input.length > 4096) return null;
    const url = new URL(input);
    if (url.protocol !== cloudScheme + ":" || url.hostname !== "open" ||
        (url.pathname && url.pathname !== "/") || url.port || url.username || url.password || url.hash) return null;
    const project = url.searchParams.get("project");
    if (!isCloudId(project)) return null;
    const file = url.searchParams.get("file");
    return { origin: cloudOrigin(url.searchParams.get("server")), project, file: file ? cloudPath(file) : undefined,
      ...(url.searchParams.get("copy") === "1" && { copy: true }) };
  } catch {
    return null;
  }
}
