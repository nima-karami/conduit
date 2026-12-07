import path from 'node:path';

export function backUpCorrupt(
  file: string,
  exists: (file: string) => boolean,
  rename: (from: string, to: string) => void,
  warn: (message: string, detail: { file: string; backup: string }) => void,
): boolean {
  const backup = file.replace(/\.json$/, '.corrupt.json');
  const backedUp = !exists(backup);
  if (backedUp) rename(file, backup);
  warn(`${path.basename(file)} is corrupt`, { file, backup });
  return backedUp;
}
