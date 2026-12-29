import * as z from '@conduit/protocol/zod-mini';

const unsavedText = z.strictObject({
  path: z.string(),
  session: z.string(),
  /** What the file held when the person began to change it. */
  baseline: z.string(),
  text: z.string(),
  /** The file was already known to differ from what the person began with, and they hadn't decided yet. */
  conflict: z.boolean(),
});
export type UnsavedText = z.infer<typeof unsavedText>;

const PREFIX = 'conduit.unsaved-text:';
const entry = z.strictObject({ person: z.string(), file: unsavedText });
type Entry = z.infer<typeof entry>;

function read(): Map<string, Entry> {
  const found = new Map<string, Entry>();
  for (const key of Object.keys(sessionStorage)) {
    if (!key.startsWith(PREFIX)) continue;
    try {
      const kept = entry.parse(JSON.parse(sessionStorage.getItem(key) ?? ''));
      found.set(kept.file.path, kept);
    } catch {
      sessionStorage.removeItem(key);
    }
  }
  return found;
}

// Signing in replaces the page, so the tab's own storage carries the text over. It goes with the tab.
const held = read();
/** Paths the browser had no room for. */
const unstored = new Set<string>();
let signingIn = false;
const listeners = new Set<(files: readonly UnsavedText[]) => void>();

function drop(path: string): void {
  held.delete(path);
  unstored.delete(path);
  sessionStorage.removeItem(PREFIX + path);
}

function hold(kept: Entry): void {
  const { path } = kept.file;
  drop(path);
  held.set(path, kept);
  // An entry of its own: one large file must not take the others with it.
  try {
    sessionStorage.setItem(PREFIX + path, JSON.stringify(kept));
  } catch {
    unstored.add(path);
  }
}

function dropOthers(person: string): void {
  for (const [path, kept] of [...held]) if (kept.person !== person) drop(path);
}

/** Its agent went without the person closing it: the text waits until both are here again. */
export function keepText(person: string, files: readonly UnsavedText[]): void {
  if (files.length === 0) return;
  dropOthers(person);
  // Small ones first, so that as many as possible find room.
  for (const file of [...files].sort((a, b) => a.text.length - b.text.length))
    hold({ person, file });
  for (const listener of listeners) listener(files);
}

export function onKept(listener: (files: readonly UnsavedText[]) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Text left by anyone else is dropped: they are not the one signed in here now. */
export function keptFor(person: string): readonly UnsavedText[] {
  dropOthers(person);
  return [...held.values()].map(({ file }) => file);
}

/** What would be lost if the page were replaced now. */
export function notStored(): readonly UnsavedText[] {
  return [...held.values()].flatMap(({ file }) => (unstored.has(file.path) ? [file] : []));
}

export function givenBack(path: string): void {
  drop(path);
}

/** The next time the page goes is for a sign-in, which brings the text back. */
export function leavingToSignIn(): void {
  signingIn = unstored.size === 0;
}

export function asksBeforeLeaving(): boolean {
  const asks = held.size > 0 && !signingIn;
  signingIn = false;
  return asks;
}
