export const templates = [
  { id: "article", label: "Article", className: "quire-article", description: "A short, section-based document." },
  { id: "report", label: "Report", className: "quire-report", description: "A longer document with chapters and a title page." },
  { id: "book", label: "Book", className: "quire-book", description: "A manuscript with front matter and chapters." },
  { id: "letter", label: "Letter", className: "quire-letter", description: "A letter with a greeting and sign-off." },
];

export function texText(text) {
  const escapes = { "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}" };
  return text.replace(/[\\#$%&_{}^~]/g, character => escapes[character] ?? "\\" + character);
}
