export const cloudScheme: string;
export const maxCloudFileBytes: number;
export const maxCloudSourceBytes: number;
export const maxCloudDocumentBytes: number;
export const cloudQuota: number;
export const sessionCookie: string;
export const accountRoles: readonly ["superuser", "pro", "user"];
export const projectRoles: readonly ["editor", "viewer"];
export const sourceExtensions: Set<string>;
export function cloudOrigin(input: unknown): string;
export function cloudPath(input: unknown): string;
export function editableCloudPath(relative: string): boolean;
export function isCloudId(value: unknown): value is string;
export function cloudSize(bytes: number): string;
export function cloudProjectUrl(origin: string, project?: string, file?: string, desktop?: boolean): string;
export function cloudDeepLink(origin: string, project: string, file?: string, copy?: boolean): string;
export function parseCloudDeepLink(input: unknown): CloudLink | null;
export type CloudLink = { origin: string; project: string; file?: string; copy?: boolean };
export type AccountRole = (typeof accountRoles)[number];
export type ProjectRole = (typeof projectRoles)[number] | "owner";
export type CloudAccount = { id: string; email: string; name: string; role: AccountRole; usedBytes: number; quotaBytes: number | null };
export type CloudProject = {
  id: string; name: string; owner: { name: string; email: string }; role: ProjectRole;
  updatedAt: number; fileCount: number; bytes: number; main: string | null;
};
export type CloudEntry = {
  id: string; path: string; kind: "file" | "folder"; hash: string | null; revision: number; size: number; editable: boolean;
};
export type CloudManifest = CloudProject & { entries: CloudEntry[] };
export type CloudLibraryProject = CloudProject & {
  folderId: string | null; starred: boolean; openedAt: number | null; trashedAt: number | null; owned: boolean; shared: boolean;
};
export type CloudFolder = {
  id: string; name: string; folderId: string | null; starred: boolean; updatedAt: number; trashedAt: number | null;
};
export type CloudLibrary = { projects: CloudLibraryProject[]; folders: CloudFolder[] };
export type CloudVersion = {
  id: number; entryId: string; path: string; kind: CloudEntry["kind"]; action: "created" | "edited" | "deleted" | "renamed" | "restored";
  at: number; actor: string; hasContent: boolean; size: number;
};
export type CloudMember = { id: string; name: string; email: string; role: Exclude<ProjectRole, "owner"> };
