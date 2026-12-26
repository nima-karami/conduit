import {
  type LspCallType,
  type LspMessage,
  type LspResult,
  type LspServerStatus,
  parseLspEnvelope,
} from '@conduit/workspace/lsp-protocol';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { isServerDown } from './server-calls';

type Answer = LspResult<LspCallType>;
type Send = (message: LspMessage) => Promise<Answer>;
interface Doc {
  message: LspMessage<'lsp:open'>;
  opened: Promise<Answer>;
  settle(answer: Answer): void;
}

function refusal(type?: LspCallType): Answer {
  switch (type) {
    case 'lsp:open':
      return { serverKey: null, state: 'no-root' };
    case 'lsp:request':
      return { kind: 'unavailable', reason: 'server-error' };
    case 'lsp:statusSnapshot':
      return { servers: [], languages: [] };
    case 'lsp:trustState':
      return { trusted: [], prompt: null };
    case 'lsp:trustRequest':
      return { ok: false, promptId: null };
    default:
      return { ok: false };
  }
}

/**
 * What one window has open with the language servers. The page opens a document once and never again, so after the engine
 * restarted this opens it there. The engine doesn't see a page reload either: this closes what the old page had.
 */
export function createWindowLanguages(d: {
  /** Resolves when the engine has this window, rejects while the engine is away. */
  ready(): Promise<unknown>;
  minimized(): boolean;
  deliver(message: HostToWebview): void;
  failed(error: unknown): void;
}) {
  const docs = new Map<string, Doc>();
  const statuses = new Map<string, LspServerStatus>();
  const requests = new Set<string>();
  const gone = new Set<string>();
  const waiting = new Set<() => void>();
  let page: string | null = null;
  let visible: string[] | null = null;
  let live: Send | null = null;
  let lost = false;
  let closed = false;

  const shown = (): LspMessage => ({
    type: 'lsp:visible',
    paths: d.minimized() ? [] : (visible ?? []),
  });
  function failed(error: unknown): void {
    if (!isServerDown(error)) d.failed(error);
  }
  function tell(message: LspMessage): void {
    live?.(message).catch(failed);
  }
  function openIn(send: Send, doc: Doc): void {
    send(doc.message).then(doc.settle, (error: unknown) => {
      // The next connection opens it and answers.
      if (isServerDown(error)) return;
      doc.settle(refusal('lsp:open'));
      d.failed(error);
    });
  }
  function wake(): void {
    for (const resolve of waiting) resolve();
    waiting.clear();
  }

  function forget(): void {
    for (const requestId of requests) tell({ type: 'lsp:cancel', requestId });
    for (const [path, doc] of docs) {
      tell({ type: 'lsp:close', path });
      doc.settle(refusal('lsp:open'));
    }
    requests.clear();
    docs.clear();
    if (visible) {
      visible = null;
      tell(shown());
    }
  }

  /** False for a page that a reload replaced: its last messages can arrive after the first of the new one. */
  function current(epoch: string): boolean {
    if (gone.has(epoch)) return false;
    if (page !== null && page !== epoch) {
      gone.add(page);
      forget();
    }
    page = epoch;
    return true;
  }

  async function ask(message: LspMessage): Promise<Answer> {
    await d.ready();
    if (!live || closed) return refusal(message.type);
    return live(message);
  }

  /** Without its answer the page would treat every file as one that no server knows. */
  async function insist(message: LspMessage, epoch: string): Promise<Answer> {
    while (!closed && page === epoch) {
      const back = new Promise<void>((resolve) => waiting.add(resolve));
      try {
        return await ask(message);
      } catch (error) {
        if (!isServerDown(error)) {
          d.failed(error);
          break;
        }
        await back;
      }
    }
    return refusal(message.type);
  }

  async function attempt(message: LspMessage): Promise<Answer> {
    try {
      return await ask(message);
    } catch (error) {
      failed(error);
      return refusal(message.type);
    }
  }

  function open(message: LspMessage<'lsp:open'>): Promise<Answer> {
    let settle = (_answer: Answer) => {};
    const opened = new Promise<Answer>((resolve) => {
      settle = resolve;
    });
    docs.get(message.path)?.settle(refusal('lsp:open'));
    const doc = { message, opened, settle };
    docs.set(message.path, doc);
    if (live) openIn(live, doc);
    return opened;
  }

  /** What is remembered goes with the next connection. */
  function remembered(message: LspMessage): Promise<Answer> {
    if (live) return attempt(message);
    d.ready().catch(failed);
    return Promise.resolve({ ok: true });
  }

  async function handle(raw: unknown): Promise<Answer> {
    const envelope = parseLspEnvelope(raw);
    if (!envelope || closed || !current(envelope.epoch)) return refusal(envelope?.msg.type);
    const { epoch, msg } = envelope;
    switch (msg.type) {
      case 'lsp:open': {
        const opened = open(msg);
        if (!live) d.ready().catch(failed);
        return opened;
      }
      case 'lsp:change': {
        const doc = docs.get(msg.path);
        if (!doc) return refusal(msg.type);
        doc.message = { ...doc.message, version: msg.version, text: msg.text };
        return remembered(msg);
      }
      case 'lsp:close':
        docs.get(msg.path)?.settle(refusal('lsp:open'));
        docs.delete(msg.path);
        return remembered(msg);
      case 'lsp:visible':
        visible = msg.paths;
        return remembered(shown());
      case 'lsp:statusSnapshot': {
        const answer = await insist(msg, epoch);
        if ('servers' in answer) for (const s of answer.servers) statuses.set(s.serverKey, s);
        return answer;
      }
      case 'lsp:trustState':
        return insist(msg, epoch);
      case 'lsp:request':
        requests.add(msg.requestId);
        try {
          return await attempt(msg);
        } finally {
          requests.delete(msg.requestId);
        }
      default:
        return attempt(msg);
    }
  }

  return {
    handle,

    /** The engine has this window. Everything goes out at once, so a later message can't overtake it. */
    connected(send: Send): void {
      if (live || closed) return;
      live = send;
      for (const doc of docs.values()) openIn(send, doc);
      if (visible) tell(shown());
      if (lost && page !== null)
        send({ type: 'lsp:trustState' }).then((answer) => {
          if ('trusted' in answer) d.deliver({ type: 'lsp:trust', ...answer });
        }, failed);
      lost = false;
      wake();
    },

    /** The engine ends its servers with the connection. */
    disconnected(): void {
      if (!live) return;
      live = null;
      lost = true;
      for (const status of statuses.values())
        d.deliver({
          type: 'lsp:status',
          root: status.root,
          status: { ...status, state: 'stopped', pid: null, progress: undefined },
        });
      statuses.clear();
    },

    delivered(message: HostToWebview): void {
      if (message.type !== 'lsp:status') return;
      const { status } = message;
      if (status.state === 'stopped') statuses.delete(status.serverKey);
      else statuses.set(status.serverKey, status);
    },

    minimized(): void {
      if (visible) tell(shown());
    },

    close(): void {
      closed = true;
      for (const doc of docs.values()) doc.settle(refusal('lsp:open'));
      docs.clear();
      wake();
    },
  };
}
