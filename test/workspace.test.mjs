import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildDiagnostics } from "../desktop/diagnostics.mjs";
import { listWorkspace } from "../desktop/files.mjs";
import { latexFormatChanges } from "../desktop/latex-format.mjs";
import { compileProject } from "../desktop/latex.mjs";
import { createProjectDirectory, importProjectFiles, moveProjectEntry } from "../desktop/project-files.mjs";
import { indexProject, searchSources } from "../desktop/project-navigation.mjs";
import { importTemplate, importTemplates, listTemplates, projectTemplate, removeTemplate } from "../desktop/template-library.mjs";
import { validateShortcuts } from "../desktop/shortcuts.mjs";
import { pdfToSource, sourceToPdf, texEnvironment } from "../desktop/synctex.mjs";

async function sandbox(t) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "quire-workspace-test-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("project search and outline use visible sources and include subordinate TeX files", async t => {
  const root = await sandbox(t);
  await mkdir(path.join(root, "sections"));
  await mkdir(path.join(root, "empty"));
  await writeFile(path.join(root, "main.tex"), [
    "\\section{Introduction}", "\\input{sections/data}", "% \\section{Ignored}",
    "\\section{Conclusion}", "A comparison of (β+α) with β and βeta.", "",
  ].join("\r\n"));
  await writeFile(path.join(root, "sections/data.tex"), [
    "\\subsection{Data from \\emph{Żółć}}", "\\label{sec:data}",
    "\\begin{verbatim}", "\\section{Literal}", "\\end{verbatim}", "\\input{main}", "",
  ].join("\n"));
  await writeFile(path.join(root, "sources.bib"), "@article{paper,\n  title={Case and Search}\n}\n");
  await writeFile(path.join(root, ".private.tex"), "β\n");
  const cache = new Map();
  const index = await indexProject(root, "main.tex", cache);
  assert.deepEqual(index.outline.map(entry => [entry.title, entry.path]), [
    ["Introduction", "main.tex"], ["Data from Żółć", "sections/data.tex"], ["Conclusion", "main.tex"],
  ]);
  assert.equal(index.labels[0].key, "sec:data");
  assert.equal(index.citations[0].key, "paper");
  const options = { wholeWord: true, caseSensitive: false };
  const { matches } = await searchSources(root, "Β", options);
  assert.deepEqual(matches.map(match => [match.path, match.line, match.column]), [
    ["main.tex", 5, 18], ["main.tex", 5, 28],
  ]);
  assert.equal((await searchSources(root, "(β+α)")).matches.length, 1);
  assert.equal((await searchSources(root, "case", { ...options, caseSensitive: true })).matches.length, 0);
  assert.deepEqual((await listWorkspace(root)).folders, ["empty", "sections"]);
});

test("moves and imports preserve existing content and reject paths outside the project", async t => {
  const directory = await sandbox(t);
  const root = path.join(directory, "paper");
  const external = path.join(directory, "reference.tex");
  await mkdir(path.join(root, "parts"), { recursive: true });
  await writeFile(external, "External text");
  await writeFile(path.join(root, "main.tex"), "Original text");
  await symlink(directory, path.join(root, "external"));
  await assert.rejects(moveProjectEntry(root, "main.tex", "../outside.tex"), /destination/i);
  await assert.rejects(moveProjectEntry(root, "main.tex", "external/replacement.tex"), /regular project|symbolic/i);
  await moveProjectEntry(root, "main.tex", "parts/result.tex");
  assert.equal(await readFile(path.join(root, "parts/result.tex"), "utf8"), "Original text");
  assert.deepEqual(await importProjectFiles(root, "parts", [external]), {
    added: ["parts/reference.tex"], skipped: [],
  });
  await writeFile(external, "Changed external text");
  assert.deepEqual(await importProjectFiles(root, "parts", [external]), {
    added: [], skipped: ["reference.tex"],
  });
  assert.equal(await readFile(path.join(root, "parts/reference.tex"), "utf8"), "External text");
});

test("shortcut overrides are checked against native commands and each other", () => {
  assert.deepEqual(validateShortcuts({ build: "Shift+CmdOrCtrl+J" }, true), { build: "CmdOrCtrl+Shift+J" });
  assert.throws(() => validateShortcuts({ build: "CmdOrCtrl+Q" }, true), /same shortcut/);
  assert.throws(() => validateShortcuts({ build: "Ctrl+K" }, false), /same shortcut/);
  assert.throws(() => validateShortcuts({ build: "CmdOrCtrl+K", "quick-open": "CmdOrCtrl+K" }, true), /same shortcut/);
  assert.throws(() => validateShortcuts({ build: "Enter" }, true), /Command or Control/);
});

test("named projects reserve a selected destination and keep existing folders intact", async t => {
  const directory = await sandbox(t);
  const populate = text => root => writeFile(path.join(root, "main.tex"), text);
  const results = await Promise.allSettled([
    createProjectDirectory(directory, "Field Guide", populate("first")),
    createProjectDirectory(directory, "Field Guide", populate("second")),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  assert.match(results.find(result => result.status === "rejected").reason.message, /already exists/);
  assert.match(await readFile(path.join(directory, "Field Guide/main.tex"), "utf8"), /^(first|second)$/);
  await assert.rejects(createProjectDirectory(directory, "../outside", populate("outside")), /valid folder name/);
  await assert.rejects(createProjectDirectory(directory, "Incomplete", async root => {
    await populate("partial")(root);
    throw new Error("Write interrupted");
  }), /Write interrupted/);
  assert.deepEqual(await readdir(directory), ["Field Guide"]);
});

test("imported LaTeX classes are copied into projects and managed separately", async t => {
  const directory = await sandbox(t);
  const library = path.join(directory, "Templates");
  const source = path.join(directory, "conference.cls");
  const contents = "\\NeedsTeXFormat{LaTeX2e}\n\\ProvidesClass{conference}\n\\LoadClass{article}\n";
  await writeFile(source, contents);
  const imported = await importTemplate(library, source);
  await assert.rejects(importTemplate(library, source), /already in your library/);
  assert.deepEqual((await listTemplates(library)).filter(entry => entry.imported), [imported]);
  const otherClass = path.join(directory, "note.cls");
  await writeFile(otherClass, contents.replace("{conference}", "{note}"));
  const batch = await importTemplates(library, [source, path.join(directory, "wrong.tex"), otherClass]);
  assert.deepEqual(batch.added.map(entry => entry.className), ["note"]);
  assert.deepEqual(batch.skipped.map(entry => entry.name), ["conference.cls", "wrong.tex"]);
  const project = await projectTemplate(library, imported.id, "Design & Research");
  assert.match(project["main.tex"], /\\documentclass\{conference\}/);
  assert.ok(project["main.tex"].includes("Design \\& Research"));
  assert.equal(project["conference.cls"], contents);
  assert.equal(await removeTemplate(library, imported.id, () => false), false);
  assert.equal(await removeTemplate(library, imported.id, () => true), true);
  await assert.rejects(projectTemplate(library, imported.id, "Missing"), /no longer in the template library/);
  assert.equal(await readFile(source, "utf8"), contents);
  assert.equal(project["conference.cls"], contents);
});

function formattedSource(source, options) {
  return latexFormatChanges(source, options).reverse().reduce(
    (current, { from, to, insert }) => current.slice(0, from) + insert + current.slice(to), source,
  );
}

test("LaTeX formatting adjusts indentation in common blocks and preserves literal text", () => {
  const lines = [
    "\\newcommand{\\literal}{%", "  braces {nested} and \\begin{unused}", "}",
    "  \\begin{document}", "\\begin{itemize}", "\t\\item   Keep  these spaces  ",
    "     % \\end{itemize}", " \\verb*|% \\begin{literal}|", "   \\begin{minted}{text}",
    "\t  } % Keep format", "   \\end{minted}", " \\begin{custom}", "  preserve   this", " \\end{custom}",
    "   \\[", "    x  +  y", "   \\]", "    \\end{itemize}", "  \\end{document}", "",
  ];
  const source = lines.join("\r\n");
  const expected = [...lines];
  expected[3] = "\\begin{document}";
  expected[5] = "  \\item   Keep  these spaces  ";
  expected[14] = "  \\[";
  expected[16] = "  \\]";
  expected[17] = "\\end{itemize}";
  expected[18] = "\\end{document}";
  const formatted = formattedSource(source, { tabSize: 2 });
  assert.equal(formatted, expected.join("\r\n"));
  assert.deepEqual(latexFormatChanges(formatted, { tabSize: 2 }), []);
});

test("LaTeX formatting keeps verified preamble edits when an environment is incomplete", () => {
  const base = "\\documentclass{custom-report}\n    \\title{An example}\n  \\setlength{\\parindent}{0pt}\n";
  const expected = "\\documentclass{custom-report}\n\\title{An example}\n\\setlength{\\parindent}{0pt}\n";
  for (const ending of ["", "\\end{enumerate}", "\\obeyspaces\n\\end{itemize}", "\\verb|unfinished\n\\end{itemize}", "\\iffalse\n\\end{itemize}"]) {
    const block = `\\begin{itemize}\n\\item Unformatted\n${ending}`;
    assert.equal(formattedSource(base + block, { tabSize: 4 }), expected + block);
  }
});

test("LaTeX formatter settings apply across existing lines, with reversible brace styles and CRLF", () => {
  const initial = [
    "\\documentclass{custom-report}", "    \\projectname{Example}", "", "", "", "    \\title{A short note}",
    "    \\setlength{\\parskip}{4pt plus 1pt}", "\\newenvironment{diagram}[1]{%",
    "  \\begin{tikzpicture}[x=1cm,", " y=1cm]", "   }{%", "  \\end{tikzpicture}", "    }",
    "\\begin{document}", "First paragraph.", "", "", "A second paragraph.",
    "   \\begin{itemize}", "\t\\item First", "   \\begin{enumerate}", "      \\item Nested",
    "  \\end{enumerate}", " \\end{itemize}", "\\end{document}", "",
  ].join("\r\n");
  const separate = { tabSize: 4, braceStyle: "separate", blankLines: "one" };
  const output = formattedSource(initial, separate);
  assert.ok(output.includes("\\projectname{Example}\r\n\r\n\\title{A short note}\r\n\r\n\\setlength{\\parskip}{4pt plus 1pt}\r\n\r\n"));
  assert.ok(output.includes("\\newenvironment{diagram}[1]%\r\n{%\r\n  \\begin{tikzpicture}[x=1cm,\r\n y=1cm]\r\n}{%\r\n  \\end{tikzpicture}\r\n}\r\n"));
  assert.ok(output.includes("First paragraph.\r\n\r\n\r\nA second paragraph."));
  assert.ok(output.includes("    \\begin{enumerate}\r\n        \\item Nested\r\n    \\end{enumerate}"));
  assert.ok(!output.replaceAll("\r\n", "").includes("\n"));
  assert.deepEqual(latexFormatChanges(output, separate), []);
  const attached = { tabSize: 8, braceStyle: "attached", blankLines: "none" };
  const expanded = formattedSource(output, attached);
  assert.ok(expanded.includes("\\setlength{\\parskip}{4pt plus 1pt}\r\n\\newenvironment{diagram}[1]{%"));
  assert.ok(expanded.includes("        \\begin{enumerate}\r\n                \\item Nested\r\n        \\end{enumerate}"));
  assert.deepEqual(latexFormatChanges(expanded, attached), []);
  const preserved = formattedSource(initial, { tabSize: 2, braceStyle: "preserve", blankLines: "preserve" });
  assert.ok(preserved.includes("\\projectname{Example}\r\n\r\n\r\n\r\n\\title"));
  assert.ok(preserved.includes(" y=1cm]\r\n   }{%"));
});

const available = ["latexmk", "pdflatex", "synctex"].every(tool => !spawnSync(tool, ["--version"], { env: texEnvironment() }).error);
test("both brace styles preserve an actual LaTeX definition's tokens", { skip: !available }, async t => {
  const parent = await sandbox(t);
  const original = [
    "\\documentclass{article}", "\\title{A note}", "\\newcommand{\\sample}[1]{%", "  #1 \\textbf{literal}%", "   }", "",
    "\\begin{document}", "\\typeout{QUIRE-COMMAND=\\meaning\\sample}", "\\sample{A}", "", "  \\sample{B}", "\\end{document}", "",
  ].join("\n");
  const variants = [original];
  variants.push(formattedSource(original, { tabSize: 4, braceStyle: "separate", blankLines: "one" }));
  variants.push(formattedSource(variants[1], { tabSize: 8, braceStyle: "attached", blankLines: "none" }));
  assert.ok(variants[1].includes("\\newcommand{\\sample}[1]%\n{%\n    #1"));
  assert.ok(variants[2].includes("\\newcommand{\\sample}[1]{%\n        #1"));
  const command = async (contents, index) => {
    const root = await createProjectDirectory(parent, `format-${index}`, staging => writeFile(path.join(staging, "main.tex"), contents));
    const result = await compileProject(root, "main.tex", "pdflatex");
    assert.equal(result.ok, true, result.log);
    const meaning = result.log.match(/^QUIRE-COMMAND=.+$/m)?.[0];
    assert.ok(meaning, result.log);
    return meaning;
  };
  const [expected, separate, attached] = await Promise.all(variants.map(command));
  assert.equal(separate, expected);
  assert.equal(attached, expected);
});
test("all starting projects compile offline with the base LaTeX classes", { skip: !available }, async t => {
  const parent = await sandbox(t);
  const templates = await listTemplates(path.join(parent, "unused"));
  for (const id of ["", ...templates.map(template => template.id)]) {
    const files = await projectTemplate(parent, id, "Zażółć & Co.$");
    const root = await createProjectDirectory(parent, id || "blank", async staging => {
      for (const [name, contents] of Object.entries(files)) await writeFile(path.join(staging, name), contents);
    });
    const result = await compileProject(root, "main.tex", "pdflatex");
    assert.equal(result.ok, true, `${id || "blank"}: ${result.log}`);
    assert.ok(result.bytes.length > 0);
  }
});

test("real LaTeX builds map included source to PDF and expose actionable errors", { skip: !available }, async t => {
  const root = await sandbox(t);
  await mkdir(path.join(root, "sections"));
  const include = "sections/measurements.tex";
  const chapter = path.join(root, include);
  await writeFile(path.join(root, "main.tex"), [
    "\\documentclass{article}", "\\begin{document}", "\\input{sections/measurements}", "\\end{document}", "",
  ].join("\n"));
  await writeFile(chapter, "\\section{Results}\n\nThe measurements give a result.\n");
  const built = await compileProject(root, "main.tex", "pdflatex");
  assert.equal(built.ok, true, built.log);
  assert.ok(built.mapping);
  const hit = await sourceToPdf(built.mapping, include, 3, 5);
  assert.ok(hit && hit.page === 1);
  const source = await pdfToSource(built.mapping, hit.page, hit.x + 20, hit.y - hit.height * .25);
  assert.equal(source?.path, include);
  assert.ok(source.line >= 2 && source.line <= 4);

  await writeFile(chapter, "\\section{Results}\n\\unknownquirecontrol\n");
  const failed = await compileProject(root, "main.tex", "pdflatex");
  assert.equal(failed.ok, false);
  assert.ok(failed.issues.some(issue =>
    issue.path === include && issue.line === 2 && issue.severity === "error" && /Undefined control sequence/.test(issue.message)));
  const log = "/outside/tmp/private.tex:1: External error\n! Build stopped";
  assert.deepEqual(buildDiagnostics(log, root, "main.tex", false),
    [{ path: "main.tex", line: null, severity: "error", message: "Build stopped" }]);
});
