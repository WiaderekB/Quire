const indentable = new Set([
  "document", "abstract", "itemize", "enumerate", "description", "figure", "table", "tabular", "tabularx", "array",
  "center", "flushleft", "flushright", "quote", "quotation", "minipage", "titlepage", "letter", "thebibliography",
  "equation", "align", "aligned", "alignat", "gather", "gathered", "multline", "split", "subequations", "cases",
  "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "smallmatrix",
  "figure*", "table*", "tabular*", "equation*", "align*", "alignat*", "gather*", "multline*",
]);
const sensitive = /^(?:catcode|obeyspaces|obeylines|obeytabs|endlinechar|scantokens|ExplSyntaxOn)$/;
const inlineLiteral = /^(?:lstinline|mintinline|url|path)$/;
const environmentName = /^[ \t]*\{([A-Za-z][\w.*:@-]*)\}/;
const opaqueEnd = /^[ \t]*\\end[ \t]*\{([^}]+)\}[ \t]*(?:%.*)?$/;

export function latexIndentChanges(source, tabSize) {
  const unit = " ".repeat(tabSize);
  const edits = [];
  const environments = [];
  const lex = /\\([A-Za-z@]+|.)|[%{}]/g;
  let depth = 0;
  let groups = 0;
  let offset = 0;
  let opaque = "";

  for (const raw of source.split("\n")) {
    const line = raw.replace(/\r$/, "");
    const from = offset;
    offset += raw.length + 1;
    if (opaque) {
      if (opaqueEnd.exec(line)?.[1] === opaque) opaque = "";
      continue;
    }

    const leading = /^[ \t]*/.exec(line)[0];
    const text = line.slice(leading.length);
    if (!text || text.startsWith("%")) continue;

    let level = depth;
    let format = groups === 0 && environments.length > 0;
    lex.lastIndex = leading.length;
    for (let token; (token = lex.exec(line));) {
      const [character, command] = token;
      if (character === "%") break;
      if (character === "{") { groups++; continue; }
      if (character === "}") {
        if (--groups < 0) return [];
        continue;
      }
      if (sensitive.test(command)) return [];
      if (command === "verb") {
        const start = lex.lastIndex + Number(line[lex.lastIndex] === "*");
        const delimiter = line[start];
        if (!delimiter || /\s/.test(delimiter)) return [];
        const end = line.indexOf(delimiter, start + 1);
        if (end === -1) return [];
        lex.lastIndex = end + 1;
        format = false;
        continue;
      }
      if (inlineLiteral.test(command)) {
        // Delimiters, braces and percent signs in literal arguments are data.
        if (/\\(?:begin|end|catcode|obeyspaces|obeylines|obeytabs|endlinechar|scantokens|ExplSyntaxOn)\b/.test(line.slice(lex.lastIndex))) return [];
        format = false;
        break;
      }
      if (groups !== 0 || !["begin", "end", "[", "]"].includes(command)) continue;

      const display = command === "[" || command === "]";
      const argument = display ? null : environmentName.exec(line.slice(lex.lastIndex));
      if (!display && !argument) return [];
      const name = argument?.[1] ?? "\\[";
      lex.lastIndex += argument?.[0].length ?? 0;
      const opening = command === "begin" || command === "[";
      if (!display && !indentable.has(name)) {
        if (!opening) return [];
        const ending = `\\end{${name}}`;
        const tail = line.slice(lex.lastIndex).trimEnd();
        if (tail.includes(ending) && !tail.endsWith(ending)) return [];
        opaque = tail.endsWith(ending) ? "" : name;
        format = false;
        break;
      }

      if (opening) {
        environments.push(name);
        if (name !== "document") depth++;
        if (depth > 128) return [];
      } else {
        if (environments.pop() !== name) return [];
        if (name !== "document") depth--;
        if (token.index === leading.length) level = depth;
      }
      format ||= token.index === leading.length;
    }

    if (format) {
      const insert = unit.repeat(level);
      if (leading !== insert) edits.push({ from, to: from + leading.length, insert });
    }
  }

  // An unfinished or ambiguous document is saved exactly as it was entered.
  return environments.length || groups || opaque ? [] : edits;
}
