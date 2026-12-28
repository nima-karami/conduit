import { safeDownloadName } from '@conduit/workspace/contracts/download';
import { split } from '@conduit/workspace/contracts/machine-id';
import { callsOn, isDesktop, nativeFileDownload } from '../bridge';
import { dismissToast, pushToast } from '../overlays/toast-store';
import {
  DownloadError,
  type DownloadSink,
  downloadBytes,
  streamSavedFile,
} from './download-stream';

const MEMORY_LIMIT = 64 * 1024 * 1024;
const HANDOFF_MS = 60_000;
const STAGING_NAME = 'conduit-downloads';
let pending = Promise.resolve();

async function savedBrowserDirectory(create = true) {
  const root = await navigator.storage?.getDirectory?.();
  return root?.getDirectoryHandle(STAGING_NAME, { create });
}

async function cleanup(directory: FileSystemDirectoryHandle) {
  // The async iterator is implemented by the browser in addition to the DOM handle methods.
  const entries = directory as FileSystemDirectoryHandle &
    AsyncIterable<[string, FileSystemHandle]>;
  for await (const [name] of entries) {
    if (navigator.locks)
      await navigator.locks.request(
        `${STAGING_NAME}/${name}`,
        { ifAvailable: true },
        async (lock) => {
          // The next start tries again.
          if (lock) await directory.removeEntry(name).catch(() => {});
        },
      );
    else {
      const file = await directory
        .getFileHandle(name)
        .then((h) => h.getFile())
        .catch(() => null);
      if (file && Date.now() - file.lastModified > HANDOFF_MS)
        // The next start tries again.
        await directory.removeEntry(name).catch(() => {});
    }
  }
}

export async function clearBrowserDownloads() {
  if (isDesktop) return;
  // Private storage can be switched off. Then nothing is left over.
  const directory = await savedBrowserDirectory(false).catch(() => undefined);
  if (directory) {
    // The next start tries again.
    await cleanup(directory).catch(() => {});
    if (!navigator.locks)
      setTimeout(() => {
        // The next start tries again.
        void cleanup(directory).catch(() => {});
      }, HANDOFF_MS);
  }
}

async function lease(name: string) {
  if (!navigator.locks) return () => {};
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await new Promise<void>((ready, reject) => {
    void navigator.locks
      .request(`${STAGING_NAME}/${name}`, async () => {
        ready();
        await held;
      })
      .catch(reject);
  });
  return release;
}

function handOff(name: string, file: Blob, dispose: () => void) {
  // Blob URLs with this MIME type are attachments even if the source is HTML or SVG.
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      dispose();
    }, HANDOFF_MS);
  }
}

async function browserSink(name: string, size: number): Promise<DownloadSink> {
  const dir = await savedBrowserDirectory().catch((error: unknown) => {
    if (
      error instanceof DOMException &&
      ['SecurityError', 'NotSupportedError'].includes(error.name)
    )
      return undefined;
    throw error;
  });
  if (!dir) {
    if (size > MEMORY_LIMIT)
      throw Error('This browser can download files up to 64 MiB without private storage.');
    const parts: Blob[] = [];
    return {
      async write(base64) {
        parts.push(new Blob([downloadBytes(base64)]));
      },
      async finish() {
        handOff(name, new Blob(parts, { type: 'application/octet-stream' }), () => {});
      },
      async cancel() {
        parts.length = 0;
      },
    };
  }
  const estimate = await navigator.storage.estimate?.();
  if (
    estimate?.quota !== undefined &&
    estimate.usage !== undefined &&
    estimate.quota - estimate.usage < size
  )
    throw Error('There is not enough disk space.');
  const stage = crypto.randomUUID();
  const release = await lease(stage);
  const remove = async () => {
    // The next start removes it.
    await dir.removeEntry(stage).catch(() => {});
    release();
  };
  try {
    const handle = await dir.getFileHandle(stage, { create: true });
    const writer = await handle.createWritable();
    return {
      async write(base64) {
        await writer.write(downloadBytes(base64));
      },
      async finish() {
        await writer.close();
        const file = await handle.getFile();
        handOff(name, file.slice(0, size, 'application/octet-stream'), () => {
          void remove();
        });
      },
      async cancel() {
        // The error that ended the download is the one to report.
        await writer.abort().catch(() => {});
        await remove();
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}

async function desktopSink(name: string, size: number): Promise<DownloadSink | null> {
  const opened = await nativeFileDownload({ op: 'start', name, size });
  if (!opened) throw Error('Download is unavailable in this window.');
  if (!opened.ok) {
    if (opened.error) throw Error(opened.error);
    return null;
  }
  const { id } = opened;
  if (!id) throw Error('The download did not open.');
  return {
    async write(base64) {
      const answer = await nativeFileDownload({ op: 'write', id, base64 });
      if (!answer?.ok) throw Error(answer?.error ?? 'Could not write the download.');
    },
    async finish() {
      const answer = await nativeFileDownload({ op: 'finish', id });
      if (!answer?.ok) throw Error(answer?.error ?? 'Could not save the download.');
    },
    async cancel() {
      await nativeFileDownload({ op: 'cancel', id });
    },
  };
}

export function downloadFile(path: string) {
  const work = pending.then(() => runDownload(path));
  // The caller has the failure. The next download only waits for this one.
  pending = work.catch(() => {});
  return work;
}

async function runDownload(path: string) {
  const { id, machine } = split(path);
  if (!machine) return;
  const name = safeDownloadName(id);
  const controller = new AbortController();
  let toast: string | undefined;
  const timer = setTimeout(() => {
    toast = pushToast({
      message: `Downloading ${name}…`,
      variant: 'info',
      durationMs: 0,
      close: { label: 'Cancel download', run: () => controller.abort() },
    });
  }, 2000);
  try {
    await streamSavedFile({
      path: id,
      read: callsOn(machine).readFileChunk,
      sink: (size) => (isDesktop ? desktopSink(name, size) : browserSink(name, size)),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error instanceof DownloadError && error.failure.code === 'changed') {
      pushToast({
        message: `${name} changed while downloading.`,
        variant: 'error',
        action: {
          label: 'Try again',
          run: () => {
            void downloadFile(path);
          },
        },
      });
    } else {
      const message =
        error instanceof DOMException && error.name === 'QuotaExceededError'
          ? 'There is not enough disk space.'
          : error instanceof Error
            ? error.message
            : String(error);
      pushToast({ message: `Couldn't download ${name}: ${message}`, variant: 'error' });
    }
  } finally {
    clearTimeout(timer);
    if (toast) dismissToast(toast);
  }
}
