import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export class AttachmentMarkError extends Error {
  constructor(cause: unknown) {
    super('Could not write Zone.Identifier', { cause });
    this.name = 'AttachmentMarkError';
  }
}

export async function saveMessageAttachment(
  destination: string,
  bytes: Uint8Array,
  guest: boolean,
  platform = process.platform,
): Promise<void> {
  if (!guest || platform !== 'win32') {
    await writeFile(destination, bytes);
    return;
  }

  // Publish the file only after its Internet-zone stream exists.
  const staging = await mkdtemp(join(dirname(destination), '.conduit-attachment-'));
  const file = join(staging, 'download');
  try {
    await writeFile(file, bytes);
    try {
      await writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
    } catch (error) {
      throw new AttachmentMarkError(error);
    }
    await rename(file, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
