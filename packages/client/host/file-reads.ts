import { createLatest } from '@conduit/workspace/latest';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';

type Read = Extract<WebviewToHost, { type: 'readFile' | 'readDir' | 'git:blame' }>;
type Answer = Extract<HostToWebview, { type: 'fileContent' | 'git:blameResult' }>;
const contents = createLatest(Date.now());
const blames = createLatest(Date.now());
/** Shared with the kept trees, which also learn of folders from a walk. */
export const folderReads = createLatest(Date.now());

/**
 * Marks a read as it leaves. The answer to a save passes the queue that file contents wait in, so only the client
 * can tell that a content was asked for before the save.
 */
export function asRead<T extends WebviewToHost>(message: T): T | Read {
  if (message.type === 'readDir') return { ...message, asked: folderReads.ask() };
  if (message.type === 'git:blame') return { ...message, asked: blames.ask() };
  if (message.type !== 'readFile' || message.requestId !== undefined) return message;
  return { ...message, asked: contents.ask() };
}
/** Whether nothing newer is known of the file, from another read or from a save. */
export function isNewestRead(answer: Answer): boolean {
  if (answer.asked === undefined) return true;
  return answer.type === 'fileContent'
    ? contents.accept(answer.doc.path, answer.asked)
    : blames.accept(answer.path, answer.asked);
}
export const savedFile = (path: string) => contents.wrote(path);
/** Whether an answer was dropped for a save. The file can have changed on disk after that, so it is read once more. */
export const droppedForSave = (path: string) => contents.isWritten(path);
