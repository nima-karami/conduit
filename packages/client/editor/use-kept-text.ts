import type { Directory } from '@conduit/protocol/network/directory';
import { split } from '@conduit/workspace/contracts/machine-id';
import { FILE_GONE } from '@conduit/workspace/file-gone';
import type { FileContentDTO } from '@conduit/workspace/protocol';
import { useEffect, useRef, useState } from 'react';
import { attachSession, post, subscribe } from '../bridge';
import { dismissToast, pushToast } from '../overlays/toast-store';
import { useStableCallback } from '../use-stable-callback';
import { editing } from './editing';
import { givenBack, keptFor, notStored, onKept, type UnsavedText } from './kept-text';

const READ_AGAIN_MS = 5_000;
const READ_AGAIN_MAX_MS = 60_000;

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;

/** Offers to copy kept texts, one toast for each file. */
function createOffers(say: (name: string) => string) {
  const toasts = new Map<string, string>();
  function offer(path: string, text: string, taken: () => void): void {
    if (toasts.has(path)) return;
    const copy = () =>
      void navigator.clipboard.writeText(text).then(
        () => {
          givenBack(path);
          taken();
        },
        () => offer(path, text, taken),
      );
    const run = () => {
      toasts.delete(path);
      copy();
    };
    toasts.set(
      path,
      pushToast({
        message: say(nameOf(path)),
        variant: 'info',
        durationMs: 0,
        action: { label: 'Copy', run },
      }),
    );
  }
  function withdraw(path: string): void {
    const toast = toasts.get(path);
    if (toast !== undefined) dismissToast(toast);
    toasts.delete(path);
  }
  return {
    offer,
    withdraw,
    clear() {
      for (const path of [...toasts.keys()]) withdraw(path);
    },
  };
}

/** Signing in replaces the page, so what the browser had no room for is lost unless it is copied before. */
export function useTextLeftBehind(signedOut: boolean): void {
  useEffect(() => {
    if (!signedOut) return;
    const offers = createOffers((name) => `Signing in loses the unsaved text of ${name}`);
    for (const { path, text } of notStored()) offers.offer(path, text, () => {});
    return offers.clear;
  }, [signedOut]);
}

/** One reading of a file whose text waits for it. */
interface Reading {
  /** The machine's answer to this reading; what the app held before may be out of date. */
  doc: FileContentDTO | null;
  /** Its tab was there. */
  opened: boolean;
  delay: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Opens the files whose text outlived the last session here, with that text in them. */
export function useKeptText({
  directory,
  sessions,
  open,
  isOpen,
  show,
}: {
  directory: Directory | null;
  sessions: readonly { id: string }[];
  /** Opens the file's tab. */
  open(file: UnsavedText): void;
  isOpen(path: string): boolean;
  /** Shows the editor for a file that is gone, where its error would be. */
  show(doc: FileContentDTO): void;
}): void {
  const [waiting, setWaiting] = useState<readonly UnsavedText[]>([]);
  const readings = useRef(new Map<string, Reading>());
  /** Agents asked for since the directory last changed. */
  const askedFor = useRef({ in: directory, sessions: new Set<string>() });
  const [attaching, setAttaching] = useState(false);
  const openFile = useStableCallback(open);
  const showFile = useStableCallback(show);
  const me = directory?.me;
  const [offers] = useState(() => createOffers((name) => `Unsaved text of ${name}`));

  const stopReading = useStableCallback((path: string) => {
    clearTimeout(readings.current.get(path)?.timer);
    readings.current.delete(path);
  });
  const settle = useStableCallback((path: string) => {
    stopReading(path);
    setWaiting((before) => before.filter((file) => file.path !== path));
  });
  const offerCopy = useStableCallback(({ path, text }: UnsavedText) =>
    offers.offer(path, text, () => settle(path)),
  );

  const giveBack = useStableCallback((path: string) => {
    // A download that failed is asked for again with the next change here; the text stays kept.
    void editing.load().then(
      (code) => {
        const doc = readings.current.get(path)?.doc;
        const file = waiting.find((entry) => entry.path === path);
        if (!doc || !file) return;
        settle(path);
        if (!isOpen(path) || !code.restoreText(doc, file)) return offerCopy(file);
        if (doc.error !== undefined) {
          const { error: _gone, ...empty } = doc;
          showFile(empty);
        }
        offers.withdraw(path);
        givenBack(path);
      },
      () => {},
    );
  });

  const heard = useStableCallback((doc: FileContentDTO) => {
    const reading = readings.current.get(doc.path);
    const file = waiting.find((entry) => entry.path === doc.path);
    if (!reading || !file) return;
    clearTimeout(reading.timer);
    if (doc.error === undefined || doc.error === FILE_GONE) {
      reading.doc = doc;
      giveBack(doc.path);
      return;
    }
    // Nobody knows what the file holds now, so putting the text there could overwrite something newer.
    offerCopy(file);
    reading.timer = setTimeout(() => post({ type: 'readFile', path: doc.path }), reading.delay);
    reading.delay = Math.min(reading.delay * 2, READ_AGAIN_MAX_MS);
  });
  useEffect(
    () =>
      subscribe((message) => {
        if (message.type === 'fileContent' && message.requestId === undefined) heard(message.doc);
      }),
    [heard],
  );

  // The machine doesn't answer for a tab that was closed, so its text is offered now.
  useEffect(() => {
    for (const [path, reading] of readings.current) {
      const open = isOpen(path);
      const file = waiting.find((entry) => entry.path === path);
      if (reading.opened && !open && !reading.doc && file) {
        settle(path);
        offerCopy(file);
      }
      reading.opened = open;
    }
  });
  useEffect(() => {
    if (me) setWaiting(keptFor(me));
    // Whoever is here next must not be able to copy it.
    return () => {
      for (const path of [...readings.current.keys()]) stopReading(path);
      offers.clear();
    };
  }, [me, offers, stopReading]);
  useEffect(
    () =>
      onKept((files) => {
        const paths = new Set(files.map(({ path }) => path));
        for (const path of paths) stopReading(path);
        setWaiting((before) => [...before.filter(({ path }) => !paths.has(path)), ...files]);
      }),
    [stopReading],
  );

  useEffect(() => {
    if (!directory) return;
    if (askedFor.current.in !== directory)
      askedFor.current = { in: directory, sessions: new Set() };
    let next: string | undefined;
    for (const file of waiting) {
      const { path, session } = file;
      if (sessions.some(({ id }) => id === session)) {
        const reading = readings.current.get(path);
        if (reading?.doc) giveBack(path);
        if (reading) continue;
        readings.current.set(path, { doc: null, opened: false, delay: READ_AGAIN_MS });
        openFile(file);
        post({ type: 'readFile', path });
        continue;
      }
      // Its tab went with the agent, so both start anew when that is back.
      stopReading(path);
      const at = split(session);
      const machine = directory.machines.find(({ id }) => id === at.machine);
      // One that is offline brings its agents back.
      const away = machine && machine.access !== 'locked' && !machine.online;
      if (away) continue;
      if (!directory.sessions.some((s) => s.machine === at.machine && s.session === at.id)) {
        offerCopy(file);
      } else if (!askedFor.current.sessions.has(session)) next ??= session;
    }
    // One at a time: asking for an agent gives up the one asked for before.
    if (next === undefined || attaching) return;
    askedFor.current.sessions.add(next);
    setAttaching(true);
    void attachSession(next).finally(() => setAttaching(false));
  }, [directory, sessions, waiting, attaching, openFile, giveBack, stopReading, offerCopy]);
}
