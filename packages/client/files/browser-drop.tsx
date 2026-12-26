import type { Directory } from '@conduit/protocol/network/directory';
import { split } from '@conduit/workspace/contracts/machine-id';
import type { Upload } from '@conduit/workspace/contracts/upload';
import { useContext, useSyncExternalStore } from 'react';
import { callsOn } from '../bridge';
import { dismissToast, pushToast } from '../overlays/toast-store';
import { remoteSessionLookup } from '../sessions/session-access';
import { type NetworkStore, NetworkStoreContext } from '../shell/seams';
import {
  ConflictDialog,
  type ConflictPrompt,
  type ConflictResolution,
} from '../source-control/conflict-dialog';
import { captureBrowserDrop, readDroppedEntry, uploadDroppedItems } from './browser-upload';
import { fileNameOf } from './file-tree';

type Job = {
  entries: ReturnType<typeof captureBrowserDrop>;
  targetDir: string;
  machine: string;
  folder: string;
  network: NetworkStore | null;
  sessionId: string;
  seenSession: boolean;
  machineName: string;
};
const queued: Job[] = [];
let active: AbortController | null = null;
let conflict: { prompt: ConflictPrompt; resolve(answer: ConflictResolution): void } | null = null;
const conflictListeners = new Set<() => void>();
const refreshListeners = new Set<(dir: string, count: number) => void>();
const notifyConflict = () => {
  for (const listener of conflictListeners) listener();
};

export function subscribeToBrowserDrops(listener: (dir: string, count: number) => void) {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
}

function askConflict(prompt: ConflictPrompt, signal: AbortSignal) {
  return new Promise<ConflictResolution>((resolve) => {
    const cancel = () => finish({ action: 'cancel', applyToAll: false });
    const finish = (answer: ConflictResolution) => {
      signal.removeEventListener('abort', cancel);
      conflict = null;
      notifyConflict();
      resolve(answer);
    };
    if (signal.aborted) {
      cancel();
      return;
    }
    conflict = { prompt, resolve: finish };
    signal.addEventListener('abort', cancel, { once: true });
    notifyConflict();
  });
}

function directorySession(directory: Directory | null, sessionId: string) {
  const at = split(sessionId);
  return directory?.sessions.find((s) => s.machine === at.machine && s.session === at.id);
}

async function run(job: Job, cancel: AbortSignal) {
  const interrupted = new AbortController();
  const signal = AbortSignal.any([cancel, interrupted.signal]);
  let current = job.entries[0].name;
  let seenSession = job.seenSession;
  let machineName = job.machineName;
  const failed = (name: string, why: string) =>
    pushToast({ message: `Couldn't add ${name}: ${why}`, variant: 'error' });
  const stop = (reason: 'offline' | 'access') => {
    if (signal.aborted) return;
    failed(
      current,
      reason === 'offline'
        ? `Could not reach ${machineName}.`
        : 'You no longer have access to upload here.',
    );
    interrupted.abort();
  };
  const checkAccess = () => {
    const directory = job.network?.directory() ?? null;
    const machine = directory?.machines.find((m) => m.id === job.machine);
    const session = directorySession(directory, job.sessionId);
    machineName = machine?.name ?? session?.machineName ?? machineName;
    if (
      !directory ||
      job.network?.status() === 'offline' ||
      (machine && 'online' in machine && !machine.online)
    ) {
      stop('offline');
    } else if (
      (seenSession && !session) ||
      session?.access === 'view' ||
      (!session && remoteSessionLookup(directory)(job.sessionId)?.level === 'view')
    ) {
      stop('access');
    }
    if (session) seenSession = true;
  };
  const unsubscribe = job.network?.subscribe(checkAccess);
  const upload = callsOn(job.machine).upload;
  try {
    checkAccess();
    await transfer(
      job,
      signal,
      failed,
      (name) => {
        current = name;
      },
      async (part) => {
        const result = await upload(part);
        if (!result.ok && (result.code === 'offline' || result.code === 'access'))
          stop(result.code);
        return result;
      },
    );
  } finally {
    unsubscribe?.();
  }
}

async function transfer(
  job: Job,
  signal: AbortSignal,
  failed: (name: string, why: string) => void,
  starting: (name: string) => void,
  upload: Upload,
) {
  const sources = [];
  for (const entry of job.entries) {
    if (signal.aborted) return;
    try {
      starting(entry.name);
      sources.push(await readDroppedEntry(entry, signal));
    } catch (error) {
      if (!signal.aborted)
        failed(entry.name, error instanceof Error ? error.message : String(error));
    }
  }
  let sticky: ConflictResolution['action'] | null = null;
  const landed = await uploadDroppedItems(sources, job.folder, {
    upload,
    signal,
    async conflict(name, remaining, directory) {
      let action = sticky;
      if (!action) {
        const answer = await askConflict(
          { name, targetName: fileNameOf(job.targetDir), destIsDir: directory, remaining },
          signal,
        );
        action = answer.action;
        if (answer.applyToAll) sticky = action;
      }
      return action === 'keep-both' ? 'rename' : action;
    },
    failed,
    starting,
  });
  if (landed.length)
    for (const listener of refreshListeners) listener(job.targetDir, landed.length);
}

async function drain() {
  if (active) return;
  const controller = new AbortController();
  active = controller;
  let toast: string | undefined;
  const timer = setTimeout(() => {
    toast = pushToast({
      message: 'Uploading files…',
      variant: 'info',
      durationMs: 0,
      close: {
        label: 'Cancel uploads',
        run() {
          queued.length = 0;
          controller.abort();
        },
      },
    });
  }, 2000);
  try {
    for (let job = queued.shift(); job; job = queued.shift()) {
      await run(job, controller.signal);
      if (controller.signal.aborted) break;
    }
  } finally {
    clearTimeout(timer);
    if (toast) dismissToast(toast);
    active = null;
    if (queued.length) void drain();
  }
}

export function useBrowserDrop(sessionId: string) {
  const network = useContext(NetworkStoreContext);
  return (transfer: DataTransfer, targetDir: string) => {
    const target = split(targetDir);
    if (!target.machine) return;
    const directory = network?.directory() ?? null;
    const session = directorySession(directory, sessionId);
    if (session?.access === 'view') return;
    const entries = captureBrowserDrop(transfer);
    if (!entries.length) return;
    queued.push({
      entries,
      targetDir,
      machine: target.machine,
      folder: target.id,
      network,
      sessionId,
      seenSession: !!session,
      machineName:
        directory?.machines.find((m) => m.id === target.machine)?.name ??
        session?.machineName ??
        'the other machine',
    });
    void drain();
  };
}

function subscribeConflict(listener: () => void) {
  conflictListeners.add(listener);
  return () => {
    conflictListeners.delete(listener);
  };
}

const getConflict = () => conflict;

export function BrowserDropDialog() {
  const pending = useSyncExternalStore(subscribeConflict, getConflict);
  return pending && <ConflictDialog prompt={pending.prompt} onResolve={pending.resolve} />;
}
