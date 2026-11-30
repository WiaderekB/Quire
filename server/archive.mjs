import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { cloudPath } from "../shared/cloud.mjs";

export async function downloadProject(response, store, id, user) {
  const project = store.manifest(id, user);
  const zip = new yazl.ZipFile();
  zip.on("error", error => zip.outputStream.destroy(error));
  for (const entry of project.entries) {
    const relative = cloudPath(entry.path);
    if (entry.kind === "folder") zip.addEmptyDirectory(relative);
    else zip.addReadStreamLazy(relative, { size: entry.size }, callback => {
      try {
        const { bytes } = store.versionBytes(id, user, entry.revision);
        callback(null, Readable.from([bytes]));
      } catch (error) { callback(error); }
    });
  }
  const name = project.name.toWellFormed().replaceAll(/[\\/:*?"<>|]/g, "_") + ".zip";
  response.writeHead(200, {
    "Content-Type": "application/zip",
    "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()]/g, character =>
      "%" + character.charCodeAt(0).toString(16)),
  });
  const stream = pipeline(zip.outputStream, response);
  zip.end();
  try { await stream; }
  catch (error) { if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error; }
}
