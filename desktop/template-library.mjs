import { lstat, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { readSource } from "./files.mjs";
import { templates, texText } from "./templates.mjs";

const classNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const importedPrefix = "class:";
const bundled = new URL("./templates/", import.meta.url);

function importedTemplate(className) {
  return { id: importedPrefix + className, label: className, className, description: "Imported LaTeX class", imported: true };
}

function classFile(directory, id) {
  const name = typeof id === "string" && id.startsWith(importedPrefix) ? id.slice(importedPrefix.length) : "";
  if (!classNamePattern.test(name)) throw new Error("Choose a class from the template library.");
  return { className: name, file: path.join(directory, name + ".cls") };
}

async function readClass(file) {
  if (!(await lstat(file)).isFile()) throw new Error("Choose a regular LaTeX class file.");
  return (await readSource(file)).text;
}

export async function listTemplates(directory) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
  const imported = entries.filter(entry => entry.isFile() && entry.name.endsWith(".cls"))
    .map(entry => entry.name.slice(0, -4)).filter(name => classNamePattern.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(importedTemplate);
  return [...templates, ...imported];
}

export async function importTemplate(directory, source) {
  const fileName = path.basename(source);
  const className = fileName.slice(0, -4);
  if (!/\.cls$/i.test(fileName) || !classNamePattern.test(className)) {
    throw new Error("Use a .cls filename with up to 64 letters, digits, dots, dashes or underscores.");
  }
  const contents = await readClass(source);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(path.join(directory, className + ".cls"), contents, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("A class with that filename is already in your library.");
    throw error;
  }
  return importedTemplate(className);
}

export async function importTemplates(directory, sources) {
  const added = [];
  const skipped = [];
  for (const source of sources) {
    try {
      added.push(await importTemplate(directory, source));
    } catch (error) {
      skipped.push({ name: path.basename(source), reason: error.code ? "Could not read or save this class." : error.message });
    }
  }
  return { added, skipped };
}

export async function removeTemplate(directory, id, confirm) {
  const { className, file } = classFile(directory, id);
  if (!await confirm(className)) return false;
  await unlink(file);
  return true;
}

export async function projectTemplate(directory, id, name) {
  const title = texText(name);
  if (!id) {
    return { "main.tex": ["\\documentclass{article}", "\\usepackage[T1]{fontenc}", "", "\\begin{document}",
      `\\section*{${title}}`, "", "\\end{document}", ""].join("\n") };
  }
  const entry = templates.find(template => template.id === id);
  if (entry) {
    const [source, contents] = await Promise.all([
      readFile(new URL(entry.id + ".tex", bundled), "utf8"),
      readFile(new URL(entry.className + ".cls", bundled), "utf8"),
    ]);
    return { "main.tex": source.replaceAll("{{title}}", () => title), [entry.className + ".cls"]: contents };
  }
  const { className, file } = classFile(directory, id);
  const contents = await readClass(file).catch(error => {
    if (error.code === "ENOENT") throw new Error("That class is no longer in the template library. Choose another class.");
    throw error;
  });
  return {
    "main.tex": [`\\documentclass{${className}}`, "", "\\begin{document}", title, "", "\\end{document}", ""].join("\n"),
    [className + ".cls"]: contents,
  };
}
