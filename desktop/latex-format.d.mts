export const indentWidths: readonly [2, 4, 8];
export const braceStyles: readonly ["preserve", "attached", "separate"];
export const blankLineStyles: readonly ["preserve", "compact", "one", "none"];
export type FormatStyle = {
  braceStyle: typeof braceStyles[number];
  blankLines: typeof blankLineStyles[number];
};
export type FormatOptions = FormatStyle & { tabSize: typeof indentWidths[number] };
export const defaultFormatStyle: FormatStyle;
export function latexFormatChanges(source: string, options: Pick<FormatOptions, "tabSize"> & Partial<FormatStyle>): { from: number; to: number; insert: string }[];
