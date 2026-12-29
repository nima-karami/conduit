import type { SessionAddress } from '@conduit/protocol/network/directory';
import {
  ATTACHMENT_PART_BYTES,
  type AttachmentManifest,
  type AttachmentPart,
  type PersonMessageCommand,
} from '@conduit/protocol/network/message-attachments';
import type { PersonMailRequest } from '@conduit/protocol/network/person-mail-request';
import {
  finality,
  type NetworkErrorCode,
  type NetworkResult,
} from '@conduit/protocol/network/result';
import { type CallOutcome, MAIL_LIFETIME_MS } from '@conduit/protocol/network/tasks';
import { qualify } from '@conduit/workspace/contracts/machine-id';
import { post, subscribe } from '../bridge';
import { reason } from '../host/remote-session';

type Send = Extract<PersonMessageCommand, { op: 'send' }>;
export type PersonMessageFile = { id: string; file: File };

export function readMessageFile(file: File): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/**
 * The Cloud keeps the message until the machine takes it. Not while its owner has remote access off, which may
 * be for weeks: the person hears that now.
 */
const canWait = (error: NetworkErrorCode) =>
  finality(error, 'call') === 'passing' || error === 'machine_needs_update';

function ask(sessionId: string, command: PersonMessageCommand): Promise<CallOutcome> {
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (result: CallOutcome) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(result);
    };
    const unsubscribe = subscribe((reply) => {
      if (reply.type === 'mcp:personMessageResult' && reply.requestId === requestId)
        finish(reply.result);
    });
    const timer = setTimeout(
      () => finish({ ok: false, error: 'timeout', message: 'The machine did not answer.' }),
      15_000,
    );
    post({ type: 'mcp:personMessage', requestId, sessionId, command });
  });
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 8192)
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(binary);
}

/** Parts stay private until the destination accepts the complete message. */
export async function sendPersonMessage(
  to: SessionAddress,
  draft: Pick<Send, 'message' | 'text' | 'subject' | 'kind' | 'priority'>,
  files: readonly PersonMessageFile[],
  expiresAt: number = Date.now() + MAIL_LIFETIME_MS - 120_000,
  queue?: (request: PersonMailRequest) => Promise<NetworkResult<unknown>>,
): Promise<CallOutcome> {
  const session = qualify(to.machine, to.session);
  const manifest: AttachmentManifest = [];
  const letters: AttachmentPart[] = [];
  for (const item of files) {
    const bytes = await readMessageFile(item.file);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const parts = Math.max(1, Math.ceil(bytes.byteLength / ATTACHMENT_PART_BYTES));
    manifest.push({
      id: item.id,
      name: item.file.name,
      size: bytes.byteLength,
      sha256: Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''),
      parts,
    });
    for (let index = 0; index < parts; index++) {
      const start = index * ATTACHMENT_PART_BYTES;
      letters.push({
        message: draft.message,
        file: item.id,
        index,
        expiresAt,
        data: base64(
          new Uint8Array(bytes, start, Math.min(ATTACHMENT_PART_BYTES, bytes.byteLength - start)),
        ),
      });
    }
  }
  const totalBytes = manifest.reduce((sum, file) => sum + file.size, 0);
  const declared = letters.map((part) => ({ ...part, totalBytes }));
  const { personMailRequest } = await import('@conduit/protocol/network/person-mail-request');
  const parsed = personMailRequest.safeParse({
    to: to.machine,
    session: to.session,
    expiresAt,
    send: {
      op: 'send',
      ...draft,
      ...(manifest.length ? { attachments: { expiresAt, files: manifest } } : {}),
    },
    parts: declared,
  });
  if (!parsed.success)
    return { ok: false, error: 'invalid', message: 'Check the message and attachment names.' };

  const send = async () => {
    for (const part of declared) {
      const result = await ask(session, { op: 'part', part });
      if (!result.ok) return result;
    }
    return ask(session, parsed.data.send);
  };
  const answer = await send();
  if (answer.ok || !queue || !canWait(answer.error)) return answer;
  const mailed = await queue(parsed.data);
  if (mailed.ok) return { ok: true, value: { waiting: true } };
  return {
    ok: false,
    error: mailed.error === 'no_access' ? 'no_access' : 'machine_offline',
    message: reason(mailed.error),
  };
}
