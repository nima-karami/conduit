import { randomUUID } from 'node:crypto';
import { type FileHandle, lstat, mkdtemp, open, rename, rm, statfs } from 'node:fs/promises';
import path from 'node:path';
import { DOWNLOAD_CHUNK_BYTES, safeDownloadName } from '@conduit/workspace/contracts/download';
import { FILE_UPLOAD_LIMIT } from '@conduit/workspace/contracts/upload';
import { inTurn, moveNew } from '@conduit/workspace/workbench/place-new';
import { type BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain } from 'electron';
import { z } from 'zod';

const reserve = BigInt(1024 ** 3);
const request = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('start'),
    name: z.string().max(512),
    size: z.int().min(0).max(FILE_UPLOAD_LIMIT),
  }),
  z.strictObject({
    op: z.literal('write'),
    id: z.uuid(),
    base64: z.base64().max(Math.ceil(DOWNLOAD_CHUNK_BYTES / 3) * 4),
  }),
  z.strictObject({ op: z.enum(['finish', 'cancel']), id: z.uuid() }),
]);

async function identity(file: string) {
  try {
    const stat = await lstat(file, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

type Job = {
  id: string;
  size: number;
  bytes: number;
  target: string;
  old: string | null;
  staging: string;
  file: FileHandle;
  removeListeners(): void;
  cancelled: boolean;
  turn: Promise<unknown>;
};

export function installFileDownloads(
  appWindow: (event: IpcMainInvokeEvent) => BrowserWindow | undefined,
  failed: (error: unknown) => void,
) {
  const jobs = new Map<number, Job>();
  const choosing = new Set<number>();

  async function clean(windowId: number, job: Job) {
    job.removeListeners();
    // A finished download has closed it already.
    await job.file.close().catch(() => {});
    await rm(job.staging, { recursive: true, force: true });
    if (jobs.get(windowId) === job) jobs.delete(windowId);
  }

  ipcMain.handle('desktop-file-download', async (event, input: unknown) => {
    const owner = appWindow(event);
    const parsed = request.safeParse(input);
    if (!owner || !parsed.success) return { ok: false, error: 'Invalid download request.' };
    const op = parsed.data;
    const windowId = owner.id;
    const wc = owner.webContents;
    if (op.op === 'start') {
      if (jobs.has(windowId) || choosing.has(windowId))
        return { ok: false, error: 'A download is already open.' };
      choosing.add(windowId);
      let staging: string | undefined;
      try {
        const chosen = await dialog.showSaveDialog(owner, {
          defaultPath: safeDownloadName(op.name),
          title: 'Save download',
        });
        if (chosen.canceled || !chosen.filePath || !appWindow(event)) return { ok: false };
        const target = chosen.filePath;
        const old = await identity(target);
        const folder = path.dirname(target);
        const free = await statfs(folder, { bigint: true });
        if (free.bavail * free.bsize < BigInt(op.size) + reserve)
          return { ok: false, error: 'There is not enough disk space.' };
        staging = await mkdtemp(path.join(folder, '.conduit-download-'));
        const file = await open(path.join(staging, 'copy'), 'wx', 0o600);
        const id = randomUUID();
        const close = () => {
          job.cancelled = true;
          // Nobody waits for it any more. At worst the temporary folder stays.
          void job.turn.then(() => clean(windowId, job)).catch(() => {});
        };
        const navigate = (
          navigation: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
        ) => {
          if (navigation.isMainFrame && !navigation.isSameDocument) close();
        };
        const job: Job = {
          id,
          target,
          old,
          staging,
          file,
          size: op.size,
          bytes: 0,
          cancelled: false,
          turn: Promise.resolve(),
          removeListeners() {
            owner.off('closed', close);
            wc.off('render-process-gone', close);
            wc.off('did-start-navigation', navigate);
          },
        };
        if (owner.isDestroyed() || wc.isDestroyed()) {
          await clean(windowId, job);
          return { ok: false };
        }
        owner.once('closed', close);
        wc.once('render-process-gone', close);
        wc.on('did-start-navigation', navigate);
        jobs.set(windowId, job);
        return { ok: true, id };
      } catch (error) {
        failed(error);
        // At worst the temporary folder stays.
        if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
        return { ok: false, error: 'Could not prepare the download.' };
      } finally {
        choosing.delete(windowId);
      }
    }

    const job = jobs.get(windowId);
    if (!job || job.id !== op.id) return { ok: false, error: 'This download has ended.' };
    if (op.op === 'cancel') job.cancelled = true;
    const result = job.turn.then(async () => {
      if (op.op === 'cancel') {
        await clean(windowId, job);
        return { ok: true };
      }
      if (job.cancelled) return { ok: false, error: 'This download has ended.' };
      try {
        if (op.op === 'write') {
          const bytes = Buffer.from(op.base64, 'base64');
          if (job.bytes + bytes.length > job.size) throw Error('Too much data.');
          await job.file.writeFile(bytes);
          job.bytes += bytes.length;
        } else {
          if (job.bytes !== job.size) throw Error('The download is incomplete.');
          await job.file.sync();
          await job.file.close();
          const file = path.join(job.staging, 'copy');
          await inTurn(path.dirname(job.target), async () => {
            if ((await identity(job.target)) !== job.old || job.cancelled)
              throw Error('The destination changed.');
            if (job.old === null) await moveNew(file, job.target, { hidden: true });
            else await rename(file, job.target);
          });
          await clean(windowId, job);
        }
        return { ok: true };
      } catch (error) {
        // Once cancelled, a failure is what was asked for.
        if (!job.cancelled) failed(error);
        job.cancelled = true;
        // At worst the temporary folder stays.
        await clean(windowId, job).catch(() => {});
        return { ok: false, error: 'Could not save the download.' };
      }
    });
    job.turn = result;
    return result;
  });
}
