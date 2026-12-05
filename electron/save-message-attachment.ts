import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export async function saveMessageAttachment(
  destination: string,
  bytes: Uint8Array,
  guest: boolean,
): Promise<void> {
  if (!guest || process.platform !== 'win32') {
    await writeFile(destination, bytes);
    return;
  }

  // Publish the file only after its Internet-zone stream exists.
  const staging = await mkdtemp(join(dirname(destination), '.conduit-attachment-'));
  const file = join(staging, 'download');
  try {
    await writeFile(file, bytes);
    await writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
    await rename(file, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
