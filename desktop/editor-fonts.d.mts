export type EditorFont = "plex" | "jetbrains" | "fira" | "source" | "system";
export const editorFonts: [EditorFont, string][];
export function isEditorFont(value: unknown): value is EditorFont;
