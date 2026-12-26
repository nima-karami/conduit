/** A diff row's line numbers in words, for the sign's tooltip where the numbers don't fit. */
export function lineNumberTitle(oldLine: number | null, newLine: number | null): string {
  if (newLine === null) return `Removed line ${oldLine}`;
  if (oldLine === null || oldLine === newLine) return `Line ${newLine}`;
  return `Line ${oldLine} → ${newLine}`;
}
