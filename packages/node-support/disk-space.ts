import { statfs } from 'node:fs/promises';

export async function freeDiskBytes(folder: string): Promise<bigint> {
  const disk = await statfs(folder, { bigint: true });
  return disk.bavail * disk.bsize;
}
