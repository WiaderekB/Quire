const indentable = new Set([
  "document", "abstract", "itemize", "enumerate", "description", "figure", "table", "tabular", "tabularx", "array",
  "center", "flushleft", "flushright", "quote", "quotation", "minipage", "titlepage", "letter", "thebibliography",
  "equation", "align", "aligned", "alignat", "gather", "gathered", "multline", "split", "subequations", "cases",
  "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
  "figure*", "table*", "tabular*", "equation*", "align*", "alignat*", "gather*", "multline*",
]);
const sensitive = /^(?:catcode|obeyspaces|obeylines|obeytabs|endlinechar|scantokens|ExplSyntaxOn)$/;
const conditional = /^(?:if[A-Za-z@]*|else|fi)$/;
const inlineLiteral = /^(?:lstinline|mintinline|url|path)$/;
const environmentName = /^[ \t]*\{([A-Za-z][\w.*:@-]*)\}/;
const opaqueEnd = /^[ \t]*\\end[ \t]*\{([^}]+)\}[ \t]*(?:%.*)?$/;
const declarationNames = new Set([
  "documentclass", "usepackage", "RequirePackage", "PassOptionsToPackage", "PassOptionsToClass",
  "title", "author", "date", "setlength", "addtolength", "newlength", "newcounter", "setcounter",
  "newcommand", "renewcommand", "providecommand", "DeclareRobustCommand", "newenvironment", "renewenvironment",
]);
const definitionHeader = /^\\(?:(?:newcommand|renewcommand|providecommand|DeclareRobustCommand)\*?[ \t]*\{\\[A-Za-z@]+\}|(?:newenvironment|renewenvironment)\*?[ \t]*\{[\w@*-]+\})(?:[ \t]*\[\d\](?:[ \t]*\[[^{}\[\]\\%]*\])?)?[ \t]*/;
const closingBrace = /^\}(?:\{)?[ \t]*(?:%.*)?$/;
const rawCommands = /^(?:begin|end|verb|lstinline|mintinline|url|path|begingroup|endgroup)$/;
export const indentWidths = [2, 4, 8];
export const braceStyles = ["preserve", "attached", "separate"];
export const blankLineStyles = ["preserve", "compact", "one", "none"];
export const defaultFormatStyle = { braceStyle: "attached", blankLines: "compact" };

export function latexFormatChanges(source, { tabSize, braceStyle = defaultFormatStyle.braceStyle, blankLines = defaultFormatStyle.blankLines }) {
  const unit = " ".repeat(tabSize);
  const edits = [];
  const environments = [];
  const lex = /\\([A-Za-z@]+|.)|[%{}]/g;
  const lines = source.split("\n");
  let depth = 0;
  let groups = 0;
  let offset = 0;
  let opaque = "";
  let complete = 0;
  let preamble = false;
  let previousDeclaration;
  let declaration;
  let definition;
  const completedEdits = () => edits.slice(0, complete).sort((a, b) => a.from - b.from || a.to - b.to);

  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, "");
    const from = offset;
    offset += raw.length + 1;
    if (opaque) {
      if (opaqueEnd.exec(line)?.[1] === opaque) opaque = "";
      continue;
    }

    const leading = /^[ \t]*/.exec(line)[0];
    const text = line.slice(leading.length);
    if (!text) continue;
    if (text.startsWith("%")) {
      previousDeclaration = undefined;
      continue;
    }
    if (text.includes("^^")) return completedEdits();

    let level = depth;
    const rootCommand = groups === 0 ? /^\\([A-Za-z@]+)/.exec(text)?.[1] : undefined;
    let format = groups === 0 && (environments.length > 0 || !!rootCommand);
    let definitionIndent;
    let moveBrace;
    if (groups && definition?.bodyEdits && !(groups === 1 && closingBrace.test(text))) {
      const closing = /^}*/.exec(text)[0].length;
      const insert = unit.repeat(Math.max(1, groups - closing));
      if (leading !== insert) definitionIndent = { from, to: from + leading.length, insert };
    }
    if (definition?.nextLine === index) {
      if (braceStyle === "attached") {
        moveBrace = { from: definition.joinFrom, to: from + leading.length, insert: "" };
      } else if (braceStyle === "separate") {
        format = true;
      }
    } else if (!depth && !groups && declarationNames.has(rootCommand)) {
      const header = definitionHeader.exec(text)?.[0];
      const tail = header && text.slice(header.length);
      const eol = raw.endsWith("\r") ? "\r\n" : "\n";
      const bodyEdits = rootCommand.endsWith("environment") ? undefined : [];
      if (tail?.startsWith("{")) {
        definition = { bodyEdits };
        if (braceStyle === "separate" && index < lines.length - 1) {
          const at = from + leading.length + header.length;
          moveBrace = { from: at, to: at, insert: "%" + eol };
        }
      } else if (header && /^(?:%[ \t]*)?$/.test(tail) && lines[index + 1]?.trimStart().startsWith("{")) {
        definition = { nextLine: index + 1, joinFrom: from + leading.length + header.trimEnd().length, bodyEdits };
      }
    }

    const braceLine = !!definition && groups === 1 && closingBrace.test(text) && braceStyle !== "preserve";
    if (braceLine) format = true;
    let codeEnd = line.length;
    let literal = false;
    lex.lastIndex = leading.length;
    for (let token; (token = lex.exec(line));) {
      const [character, command] = token;
      if (character === "%") { codeEnd = token.index; break; }
      if (character === "{") {
        if (++groups > 128) return completedEdits();
        continue;
      }
      if (character === "}") {
        if (--groups < 0) return completedEdits();
        continue;
      }
      if (sensitive.test(command) || (!groups && conditional.test(command))) return completedEdits();
      if (groups && definition?.bodyEdits && rawCommands.test(command)) definition.bodyEdits = undefined;
      if (command === "verb") {
        const start = lex.lastIndex + Number(line[lex.lastIndex] === "*");
        const delimiter = line[start];
        if (!delimiter || /\s/.test(delimiter)) return completedEdits();
        const end = line.indexOf(delimiter, start + 1);
        if (end === -1) return completedEdits();
        lex.lastIndex = end + 1;
        format = false;
        literal = true;
        continue;
      }
      if (inlineLiteral.test(command)) {
        // Delimiters, braces and percent signs in literal arguments are data.
        if (groups || /\\(?:begin|end|catcode|obeyspaces|obeylines|obeytabs|endlinechar|scantokens|ExplSyntaxOn)\b/.test(line.slice(lex.lastIndex))) return completedEdits();
        format = false;
        literal = true;
        break;
      }
      if (groups !== 0 || !["begin", "end", "[", "]"].includes(command)) continue;

      const display = command === "[" || command === "]";
      const argument = display ? null : environmentName.exec(line.slice(lex.lastIndex));
      if (!display && !argument) return completedEdits();
      const name = argument?.[1] ?? "\\[";
      lex.lastIndex += argument?.[0].length ?? 0;
      const opening = command === "begin" || command === "[";
      if (!display && !indentable.has(name)) {
        if (!opening) return completedEdits();
        const ending = `\\end{${name}}`;
        const tail = line.slice(lex.lastIndex).split(/(?<!\\)%/, 1)[0].trimEnd();
        if (tail.includes(ending) && !tail.endsWith(ending)) return completedEdits();
        opaque = tail.endsWith(ending) ? "" : name;
        format = false;
        break;
      }

      if (opening) {
        environments.push(name);
        if (name === "document") preamble = false;
        if (name !== "document") depth++;
        if (depth > 128) return completedEdits();
      } else {
        if (environments.pop() !== name) return completedEdits();
        if (name !== "document") depth--;
        if (token.index === leading.length) level = depth;
      }
      format ||= token.index === leading.length;
    }

    if (moveBrace && groups > 0) edits.push(moveBrace);
    if (format && !(groups > 0 && moveBrace?.to === from + leading.length)) {
      const insert = unit.repeat(level);
      if (leading !== insert) edits.push({ from, to: from + leading.length, insert });
    }
    if (definitionIndent) definition.bodyEdits?.push(definitionIndent);

    const code = line.slice(leading.length, codeEnd).trimEnd();
    const waitingForBody = definition?.nextLine === index + 1;
    if (rootCommand === "documentclass" && !environments.length && /^[^{}]*\{[^{}]+\}$/.test(code)) preamble = true;
    if (blankLines !== "preserve" && preamble && !environments.length && !literal && !opaque) {
      if (rootCommand) {
        const bracketed = /^\\[A-Za-z@]+\*?[ \t]*[\[{]/.test(code);
        declaration = bracketed ? { index, from, known: declarationNames.has(rootCommand) } : undefined;
      }
      if (!groups && !waitingForBody) {
        if (declaration && /[}\]]$/.test(code)) {
          const before = previousDeclaration;
          if (before) {
            const gap = declaration.index - before.index - 1;
            const wanted = before.known && declaration.known && blankLines === "none" ? 0 :
              before.known && declaration.known && blankLines === "one" ? 1 : Math.min(gap, 1);
            if (wanted !== gap) edits.push({ from: before.to, to: declaration.from, insert: before.eol.repeat(wanted) });
          }
          previousDeclaration = { index, to: offset, known: declaration.known, eol: raw.endsWith("\r") ? "\r\n" : "\n" };
        } else {
          previousDeclaration = undefined;
        }
        declaration = undefined;
      }
    } else {
      previousDeclaration = undefined;
      declaration = undefined;
    }

    if (!groups && !waitingForBody) {
      for (const edit of definition?.bodyEdits ?? []) edits.push(edit);
      definition = undefined;
    }
    // Keep verified top-level lines even while the user is still writing a block.
    if (!depth && !groups && !opaque && !waitingForBody) complete = edits.length;
  }

  return completedEdits();
}
