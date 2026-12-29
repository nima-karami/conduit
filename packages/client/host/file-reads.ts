import { createLatest } from '@conduit/workspace/latest';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';

type ReadFile = Extract<WebviewToHost, { type: 'readFile' }>;
const latest = createLatest();

/**
 * Marks a read as it leaves. The answer to a save passes the queue that file contents wait in, so only the client
 * can tell that a content was asked for before the save.
 */
export function asRead<T extends WebviewToHost>(message: T): T | ReadFile {
  if (message.type !== 'readFile' || message.requestId !== undefined) return message;
  return { ...message, asked: latest.ask() };
}
/** Whether nothing newer is known of the file, from another read or from a save. */
export const isNewestRead = ({ doc, asked }: Extract<HostToWebview, { type: 'fileContent' }>) =>
  asked === undefined || latest.accept(doc.path, asked);
export const savedFile = (path: string) => latest.wrote(path);
