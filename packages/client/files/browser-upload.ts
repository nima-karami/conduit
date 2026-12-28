import {
  FILE_UPLOAD_LIMIT,
  UPLOAD_CHUNK_BYTES,
  type Upload,
  type UploadPart,
} from '@conduit/workspace/contracts/upload';

type SourceFile = Pick<File, 'size' | 'slice'>;
export type DroppedUpload =
  | ({ kind: 'file'; name: string } & SourceFile)
  | { kind: 'directory'; name: string; children: DroppedUpload[] };

type Captured = FileSystemEntry | File;

/** Capture entries before the browser discards the DataTransfer's item list. */
export function captureBrowserDrop(transfer: DataTransfer): Captured[] {
  const entries = Array.from(transfer.items ?? []).flatMap((item) => {
    if (item.kind !== 'file') return [];
    const entry = item.webkitGetAsEntry?.();
    const file = entry ?? item.getAsFile();
    return file ? [file] : [];
  });
  return entries.length ? entries : Array.from(transfer.files ?? []);
}

export async function readDroppedEntry(
  entry: Captured,
  signal?: AbortSignal,
): Promise<DroppedUpload> {
  signal?.throwIfAborted();
  if (!('isDirectory' in entry)) return asFile(entry);
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    return asFile(file);
  }
  if (!entry.isDirectory) throw Error('This item is neither a file nor a folder.');
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: DroppedUpload[] = [];
  for (;;) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!entries.length) return { kind: 'directory', name: entry.name, children };
    for (const child of entries) children.push(await readDroppedEntry(child, signal));
  }
}

function asFile(file: File): DroppedUpload {
  return { kind: 'file', name: file.name, size: file.size, slice: file.slice.bind(file) };
}

type Conflict = 'cancel' | 'replace' | 'rename';
interface BrowserUploadDeps {
  upload: Upload;
  conflict(name: string, remaining: number, directory: boolean): Promise<Conflict>;
  failed(name: string, why: string): void;
  starting?(name: string): void;
  signal?: AbortSignal;
}

function uploadBytes(source: DroppedUpload): number {
  if (source.kind === 'directory')
    return source.children.reduce((sum, child) => sum + uploadBytes(child), 0);
  if (source.size > FILE_UPLOAD_LIMIT)
    throw Error(`“${source.name}” exceeds the 2 GiB file limit.`);
  return source.size;
}

function base64(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000)
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(text);
}

function readChunk(blob: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  if (!signal) return blob.arrayBuffer();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void blob
      .arrayBuffer()
      .then(resolve, reject)
      .finally(() => {
        signal.removeEventListener('abort', abort);
      });
  });
}

function pause(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, 250);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Each job keeps its slot until the last reply. A large file can use the window's budget alone. */
export async function uploadDroppedItems(
  sources: readonly DroppedUpload[],
  folder: string,
  d: BrowserUploadDeps,
): Promise<string[]> {
  const landed: string[] = [];
  for (const [i, source] of sources.entries()) {
    if (d.signal?.aborted) break;
    d.starting?.(source.name);
    const at = {
      id: crypto.randomUUID(),
      folder,
      name: source.name,
      onConflict: 'refuse' as const,
    };
    let staged = false;
    async function send(part: UploadPart) {
      for (;;) {
        d.signal?.throwIfAborted();
        const result = await d.upload(part);
        if (result.ok || result.code !== 'busy') return result;
        await pause(d.signal);
      }
    }
    async function add(item: DroppedUpload, relative: string[]): Promise<void> {
      if (item.kind === 'directory') {
        const created = await send({ ...at, entry: 'directory', relative });
        if (!created.ok) throw Error(created.error);
        for (const child of item.children) await add(child, [...relative, child.name]);
        return;
      }
      for (let from = 0; ; ) {
        const end = Math.min(item.size, from + UPLOAD_CHUNK_BYTES);
        const bytes = new Uint8Array(await readChunk(item.slice(from, end), d.signal));
        const result = await send({
          ...at,
          entry: 'append',
          relative,
          base64: base64(bytes),
          last: end === item.size,
        });
        if (!result.ok) throw Error(result.error);
        if (end === item.size) break;
        from = end;
      }
    }
    try {
      const bytes = uploadBytes(source);
      staged = true;
      const result = await send({
        ...at,
        entry: 'begin',
        directory: source.kind === 'directory',
        bytes,
      });
      if (!result.ok) throw Error(result.error);
      if (source.kind === 'directory') {
        for (const item of source.children) await add(item, [item.name]);
      } else await add(source, []);
      let placed = await send({ ...at, entry: 'commit' });
      if (!placed.ok && placed.code === 'EEXIST') {
        const action = await d.conflict(
          source.name,
          sources.length - i - 1,
          placed.destIsDir === true,
        );
        if (action === 'cancel') continue;
        placed = await send({
          ...at,
          entry: 'commit',
          onConflict: action === 'replace' ? 'overwrite' : 'rename',
        });
      }
      if (!placed.ok) throw Error(placed.error);
      staged = false;
      landed.push(placed.path);
    } catch (error) {
      if (!d.signal?.aborted)
        d.failed(source.name, error instanceof Error ? error.message : String(error));
    } finally {
      // The machine clears what is left when its server starts again.
      if (staged) await d.upload({ ...at, entry: 'cancel' }).catch(() => {});
    }
  }
  return landed;
}
