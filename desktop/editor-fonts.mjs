export const editorFonts = [
  ["plex", "IBM Plex Mono"],
  ["jetbrains", "JetBrains Mono"],
  ["fira", "Fira Code"],
  ["source", "Source Code Pro"],
  ["system", "System monospace"],
];

export const isEditorFont = value => editorFonts.some(([id]) => id === value);
