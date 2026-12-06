import path from 'node:path';

export function backUpCorrupt(
  file: string,
  exists: (file: string) => boolean,
  rename: (from: string, to: string) => void,
  warn: (message: string, detail: { file: string; backup: string }) => void,
): void {
  const backup = file.replace(/\.json$/, '.corrupt.json');
  if (!exists(backup)) rename(file, backup);
  warn(`${path.basename(file)} is corrupt`, { file, backup });
}
