export type UploadEntry = { path: string; file?: File };
export type UploadBatch = { name: string; entries: UploadEntry[] };

export function pickedUploads(files: File[], keepFolder = false): UploadBatch {
  const root = files[0].webkitRelativePath.split("/")[0];
  return {
    name: root || (files.length === 1 ? files[0].name.replace(/\.[^.]+$/, "") || files[0].name : "Imported files"),
    entries: files.map(file => ({
      file, path: (keepFolder ? file.webkitRelativePath : file.webkitRelativePath.split("/").slice(1).join("/")) || file.name,
    })),
  };
}

async function readEntry(entry: FileSystemEntry, prefix = ""): Promise<UploadEntry[]> {
  const path = prefix ? prefix + "/" + entry.name : entry.name;
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    return [{ path, file }];
  }
  if (!entry.isDirectory) return [];
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const entries: UploadEntry[] = [{ path }];
  for (;;) {
    const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!children.length) break;
    for (const child of children) entries.push(...await readEntry(child, path));
  }
  return entries;
}

export async function droppedUploads(transfer: DataTransfer, keepFolder = false): Promise<UploadBatch> {
  const fallback = [...transfer.files];
  const sources = [...transfer.items].filter(item => item.kind === "file")
    .map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile() }));
  if (!sources.some(item => item.entry)) return fallback.length ? pickedUploads(fallback, keepFolder) : { name: "", entries: [] };
  const entries: UploadEntry[] = [];
  for (const { entry, file } of sources) {
    if (entry) entries.push(...await readEntry(entry));
    else if (file) entries.push({ path: file.name, file });
  }
  if (sources.length === 1 && sources[0].entry?.isDirectory && !keepFolder) {
    const name = sources[0].entry.name;
    return { name, entries: entries.slice(1).map(entry => ({ ...entry, path: entry.path.slice(name.length + 1) })) };
  }
  const name = sources.length === 1 && entries[0]?.file ? pickedUploads([entries[0].file]).name : "Imported files";
  return { name, entries };
}
