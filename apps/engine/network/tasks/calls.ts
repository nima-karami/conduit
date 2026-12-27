import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { networkTransaction } from '@conduit/node-support/database';
import type { Principal } from '@conduit/protocol/network/access';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import type { SessionAddress } from '@conduit/protocol/network/directory';
import { type NetworkErrorCode, sessionId } from '@conduit/protocol/network/result';
import {
  type AgentCall,
  agentCall,
  type CallOutcome,
  MAIL_LIFETIME_MS,
  type OpenSessionArgs,
  type RoutedTool,
} from '@conduit/protocol/network/tasks';
import { z } from 'zod';
import { MAX_BODY_BYTES } from '../../conduit-mcp/tools';
import { type AttachmentGroup, createAttachmentStore } from './attachment-store';
import {
  createAttachmentOutbox,
  type MessageAttachment,
  splitAttachments,
} from './attachment-transfer';
import { createCallLimits } from './call-limits';
import { same } from './chain';
import type { createTaskStore } from './task-store';

type Agent = Extract<Principal, { via: 'agent' }>;
export interface Delivery {
  /** The same for a second copy, so that it is shown once. */
  id: string;
  from: SessionAddress;
  /** Null: the agent it was for has ended, so it is for the person. */
  to: string | null;
  kind: 'message' | 'report' | 'cancelled' | 'undelivered' | 'uncancelled';
  author?: {
    owner: boolean;
    name: string;
    subject?: string;
    kind?: 'inform' | 'request' | 'question' | 'done';
    priority?: 'fyi' | 'normal' | 'urgent';
  };
  attachments?: readonly MessageAttachment[];
  mayDeliver?(): boolean;
  text: string;
}
interface Deps {
  attachmentStore?: ReturnType<typeof createAttachmentStore>;
  /** This engine in the Cloud. */
  machine: string;
  /** The person it belongs to. */
  owner: string;
  db: DatabaseSync;
  tasks: ReturnType<typeof createTaskStore>;
  /**
   * Hands a call to that machine and gives its answer. `offline`: it never got there. `lost`: it may have, and
   * nobody knows what became of it.
   */
  ask(
    machine: string,
    call: AgentCall,
    /** Ends the call there too. */
    signal?: AbortSignal,
  ): Promise<CallOutcome | 'offline' | 'lost'>;
  /** Leaves a call for a machine that is away. Asked again with the same id until it is taken or refused. */
  post(call: AgentCall, to: string, expiresAt: number): Promise<{ ok: true } | Refusal>;
  /** The same request gives the same session. */
  start(
    who: Agent,
    args: OpenSessionArgs,
    request: string,
    confirmed?: readonly string[],
  ): Promise<CallOutcome>;
  named?(session: string, space: string): readonly string[];
  postBatch?(
    calls: readonly AgentCall[],
    to: string,
    expiresAt: number,
  ): Promise<{ ok: true } | Refusal>;
  mayDeliver?(who: Agent, session: string): boolean;
  targetName?(machine: string): string | undefined;
  exists(session: string): Promise<boolean>;
  /** Null once it is stored, or why it isn't. The same id again changes nothing. */
  deliver(message: Delivery): Promise<NetworkErrorCode | null>;
  /** Uses one of the tools here. The value is the tool's own answer, a refusal by the tool included. */
  run(
    who: Agent,
    tool: RoutedTool,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<CallOutcome>;
  /** A task began or ended. */
  changed(): void;
  /** Something stored here can't be sent. */
  warn(): void;
}
type Refusal = { ok: false; error: NetworkErrorCode };

const words: Partial<Record<NetworkErrorCode, string>> = {
  would_loop:
    'That agent is already above you in this task. Send it a message instead of giving it the task.',
  chain_too_long: 'This task has been passed on too often. Do it yourself, or report back.',
  task_required: 'Say which of your tasks this belongs to in parentTask, or "none".',
  machine_offline: 'That machine is offline. Nothing was started.',
  session_ended: 'That agent has ended.',
  conflict: 'That id was already used for something else.',
  limit: 'That is too much at once for that machine. Nothing was done, so try again in a minute.',
  mailbox_full: 'Too much is waiting for that machine already.',
  disk_full: 'The other machine is out of disk space for this attachment.',
  daily_limit: 'You have sent too many files to that machine today.',
  no_access: 'You have no access to that.',
  not_found: 'There is no such task or agent.',
  invalid:
    'That is not valid here. The text may be too long, or hold characters that cannot be sent.',
};
export const ATTACHMENT_PARTS_PENDING = 'This message is waiting for attachment parts.';
export const refuse = (error: NetworkErrorCode): Extract<CallOutcome, { ok: false }> => ({
  ok: false,
  error,
  message: words[error] ?? error,
});
/** A tool is never sent again, so its answer is kept only for a copy that is already on its way. */
const RUN_KEPT_MS = 3_600_000;
/** Finished work, which is lost when it is refused. */
const REPORT_BYTES = 256 * 1024;
/** Null when it is short enough. */
function tooLong(tool: AgentCall['body']['tool'], text: string): CallOutcome | null {
  const most = tool === 'submit_worker_report' ? REPORT_BYTES : MAX_BODY_BYTES;
  if (Buffer.byteLength(text) <= most) return null;
  return {
    ok: false,
    error: 'invalid',
    message: `The text is over ${most / 1024} KB. Shorten it.`,
  };
}
/** Nothing is wrong with the call itself. */
const away = (error: NetworkErrorCode) =>
  ['cloud_unreachable', 'timeout', 'signed_out', 'stale'].includes(error);
/** What they show stays with whoever asked, and a repeat should see it as it is by then. */
const reading: readonly RoutedTool[] = ['read_screen', 'list_agents'];
const waitingAnswer = JSON.stringify({ ok: true, value: { waiting: true } });
const outcome = z.custom<CallOutcome>((value) => typeof value === 'object' && value !== null);
function digestOf(call: AgentCall) {
  // A retry identifies the same start even if the current consent has changed.
  const body =
    call.body.tool === 'open_session' ? { tool: call.body.tool, args: call.body.args } : call.body;
  return createHash('sha256')
    .update(JSON.stringify({ ...call, body }))
    .digest('hex');
}
function stored(text: string): AgentCall | null {
  try {
    return agentCall.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
const started = z.object({ session: sessionId });

/** Whatever agents on different machines ask of each other. One id has one effect, whichever way it travels. */
export function createAgentCalls(d: Deps) {
  const { db, tasks, machine } = d;
  db.exec(`PRAGMA secure_delete=ON;
 CREATE TABLE IF NOT EXISTS engine_received(
 machine TEXT NOT NULL,id TEXT NOT NULL,digest TEXT NOT NULL,answer TEXT NOT NULL,until INTEGER NOT NULL,
 PRIMARY KEY(machine,id)) STRICT;
 CREATE TABLE IF NOT EXISTS engine_sent(
 id TEXT PRIMARY KEY,machine TEXT NOT NULL,digest TEXT NOT NULL,call TEXT,answer TEXT,expires INTEGER NOT NULL
 ) STRICT`);
  // Longer than any mail lives, or a late copy would count as new.
  const kept = () => Date.now() + MAIL_LIFETIME_MS + 86_400_000;
  db.prepare('DELETE FROM engine_received WHERE until<=?').run(Date.now());
  db.prepare(
    'DELETE FROM engine_sent WHERE (call IS NULL OR answer IS NOT NULL) AND expires<=?',
  ).run(Date.now() - 86_400_000);
  const receivedBefore = db.prepare('SELECT * FROM engine_received WHERE machine=? AND id=?');
  const receive_ = db.prepare('INSERT INTO engine_received VALUES(?,?,?,?,?)');
  const sentBefore = db.prepare('SELECT * FROM engine_sent WHERE id=?');
  const send_ = db.prepare('INSERT INTO engine_sent VALUES(?,?,?,?,NULL,?)');
  /** Its text goes as soon as nobody has to send it again. */
  const settle = db.prepare('UPDATE engine_sent SET answer=?,call=NULL WHERE id=?');
  const wait = db.prepare('UPDATE engine_sent SET answer=? WHERE id=?');
  const forget = db.prepare('DELETE FROM engine_sent WHERE id=?');
  const unsent = db.prepare(
    'SELECT * FROM engine_sent WHERE call IS NOT NULL AND answer IS NULL ORDER BY expires',
  );
  const incoming = d.attachmentStore ?? createAttachmentStore(db, Date.now, { owner: d.owner });
  const outgoing = createAttachmentOutbox(db);
  const limits = createCallLimits(db, d.owner);
  const running = new Map<string, { digest: string; answer: Promise<CallOutcome> }>();

  /** One at a time for each id, and the first answer for every repeat. */
  function once(
    key: string,
    digest: string,
    before: Record<string, unknown> | undefined,
    work: () => Promise<CallOutcome>,
  ) {
    const active = running.get(key);
    if ((active?.digest ?? before?.digest ?? digest) !== digest)
      return Promise.resolve(refuse('conflict'));
    if (active) return active.answer;
    if (typeof before?.answer === 'string')
      return Promise.resolve(outcome.parse(JSON.parse(before.answer)));
    const answer = work().finally(() => running.delete(key));
    running.set(key, { digest, answer });
    return answer;
  }

  function taskFor(call: AgentCall) {
    if (call.task?.state !== 'active') return null;
    const known = tasks.exact(call.task);
    if (!known) return null;
    const lead = known.chain[known.chain.length - 2];
    const worker = known.chain[known.chain.length - 1];
    if (call.body.tool === 'submit_worker_report')
      return same(call.from, worker) && same(call.body.to, lead) && lead.machine === machine
        ? { known, to: lead }
        : null;
    if (call.body.tool === 'cancel_task')
      return same(call.from, lead) && worker.machine === machine ? { known, to: worker } : null;
    return null;
  }

  function group(
    who: Agent,
    to: SessionAddress,
    message: string,
    expiresAt: number,
  ): AttachmentGroup {
    return {
      sender: who.device,
      person: who.person,
      from: who.session,
      recipient: to.session,
      message,
      expiresAt,
    };
  }
  async function handle(call: AgentCall, who: Agent, signal: AbortSignal): Promise<CallOutcome> {
    const { from, task, body, id } = call;
    const deliver = (to: string | null, kind: Delivery['kind'], text: string) =>
      d.deliver({ id, from, to, kind, text });
    switch (body.tool) {
      case 'open_session': {
        if (task) {
          const may = tasks.accepts(task, from, machine);
          if (!may.ok) return refuse(may.error);
        }
        const made = body.confirmed?.length
          ? await d.start(who, body.args, id, body.confirmed)
          : await d.start(who, body.args, id);
        if (!made.ok || !task) return made;
        const to = { machine, session: started.parse(made.value).session };
        const taken = tasks.receive({ ...task, chain: [...task.chain, to] }, from, to, {
          person: who.person,
          action: 'session.start',
        });
        return taken.ok ? made : refuse(taken.error);
      }
      case 'send_message_part': {
        const { part, to } = body;
        const ref = group(who, to, part.message, part.expiresAt);
        if (
          task ||
          id !== namedId(`${part.message} ${part.file} ${part.index}`) ||
          to.machine !== machine
        )
          return refuse('invalid');
        if (signal.aborted || d.mayDeliver?.(who, to.session) === false) {
          incoming.discard(ref);
          return refuse('no_access');
        }
        if (!(await d.exists(to.session))) {
          incoming.discard(ref);
          return refuse('session_ended');
        }
        if (signal.aborted || d.mayDeliver?.(who, to.session) === false) {
          incoming.discard(ref);
          return refuse('no_access');
        }
        const mayStore = () => !signal.aborted && d.mayDeliver?.(who, to.session) !== false;
        const saved = await incoming.append(
          ref,
          {
            file: part.file,
            index: part.index,
            bytes: Buffer.from(part.data, 'base64'),
            totalBytes: part.totalBytes,
          },
          mayStore,
        );
        return saved === 'stored'
          ? { ok: true, value: {} }
          : refuse(saved === 'refused' ? 'invalid' : saved);
      }
      case 'discard_message_parts': {
        if (task || id !== namedId(`discard ${body.message}`) || body.to.machine !== machine)
          return refuse('invalid');
        incoming.discard(group(who, body.to, body.message, body.expiresAt));
        return { ok: true, value: {} };
      }
      case 'send_message': {
        const ref = body.attachments && group(who, body.to, id, body.attachments.expiresAt);
        if (!(await d.exists(body.to.session))) {
          if (ref) incoming.discard(ref);
          return refuse('session_ended');
        }
        const mayDeliver = () => !signal.aborted && d.mayDeliver?.(who, body.to.session) !== false;
        let attachments: readonly MessageAttachment[] | undefined;
        if (ref && body.attachments) {
          if (!mayDeliver()) {
            incoming.discard(ref);
            return refuse('no_access');
          }
          const ready = incoming.assemble(ref, body.attachments.files);
          if (ready.status === 'waiting')
            return { ...refuse('stale'), message: ATTACHMENT_PARTS_PENDING };
          if (ready.status === 'refused') return refuse('invalid');
          if (ready.status === 'disk_full' || ready.status === 'daily_limit')
            return refuse(ready.status);
          if (ready.status === 'delivered') return { ok: true, value: {} };
          if (ready.status !== 'ready') return refuse('invalid');
          const reserved = await incoming.reserveDelivery(ref, ready.files, mayDeliver);
          if (reserved !== 'stored') return refuse(reserved === 'refused' ? 'invalid' : reserved);
          attachments = ready.files;
        }
        if (task) {
          const taken = tasks.receive(task, from, body.to, {
            person: who.person,
            action: 'message',
          });
          if (!taken.ok) {
            if (ref) incoming.discard(ref);
            return refuse(taken.error);
          }
        }
        const refused = attachments
          ? await d.deliver({
              id,
              from,
              to: body.to.session,
              kind: 'message',
              text: body.text,
              attachments,
              mayDeliver,
            })
          : await deliver(body.to.session, 'message', body.text);
        if (ref) {
          if (!refused) incoming.finish(ref);
          else if (refused !== 'limit' && refused !== 'stale') incoming.discard(ref);
          else incoming.releaseDelivery(ref);
        }
        return refused ? refuse(refused) : { ok: true, value: {} };
      }
      case 'submit_worker_report': {
        const target = taskFor(call);
        if (!target) return refuse('no_access');
        const { known, to } = target;
        const digest = digestOf({ ...call, id: known.id });
        return once(`report ${known.id}`, digest, undefined, async () => {
          const receipt = tasks.report(known.id);
          if (receipt && receipt.digest !== digest) return refuse('conflict');
          if (!receipt?.done) {
            const lead = await d.exists(to.session);
            if (!lead && who.person !== d.owner) return refuse('no_access');
            // The same delivery id lets an interrupted report be retried without a second copy.
            if (!receipt) tasks.reserveReport(known.id, digest, id);
            const refused = await d.deliver({
              id: receipt ? String(receipt.delivery) : id,
              from,
              to: lead ? to.session : null,
              kind: 'report',
              text: body.text,
            });
            if (refused) return refuse(refused);
            tasks.reported(known.id);
          }
          if (known.state === 'active') tasks.finish(known.id, from);
          return { ok: true, value: {} };
        });
      }
      case 'cancel_task': {
        const target = taskFor(call);
        if (!target) return refuse('no_access');
        const { known, to } = target;
        if (known.state === 'done') return { ok: true, value: {} };
        const done = tasks.cancel(known.id, from);
        if (!done.ok) return refuse(done.error);
        if (await d.exists(to.session)) await deliver(to.session, 'cancelled', '');
        return { ok: true, value: {} };
      }
      case 'run':
        return d.run(who, body.name, body.args, signal);
    }
  }
  /** `who` may do this: that was decided before, on the same rules for every way in. */
  function receive(
    input: AgentCall,
    who: Agent,
    /** Ends a tool that is still at work. Nothing else can be stopped halfway. */
    signal = new AbortController().signal,
  ): Promise<CallOutcome> {
    const call = agentCall.parse(input);
    if (call.from.machine !== who.device || call.from.session !== who.session)
      return Promise.resolve(refuse('no_access'));
    const digest = digestOf(call);
    const before = receivedBefore.get(who.device, call.id);
    return once(`in ${who.device} ${call.id}`, digest, before, async () => {
      const run = call.body.tool === 'run';
      const long = 'text' in call.body && tooLong(call.body.tool, call.body.text);
      if (long) return long;
      const read = call.body.tool === 'run' && reading.includes(call.body.name);
      const undone =
        who.device === machine ? () => {} : limits.enter(who, read ? 'read' : run ? 'act' : 'call');
      if (!undone) return refuse('limit');
      let answer: CallOutcome | undefined;
      try {
        answer = await handle(call, who, signal);
      } finally {
        if (!answer?.ok) undone();
      }
      if (read) return answer;
      // A refusal had no effect, and the next try may be allowed.
      if (answer.ok)
        receive_.run(
          who.device,
          call.id,
          digest,
          JSON.stringify(answer),
          run ? Date.now() + RUN_KEPT_MS : kept(),
        );
      d.changed();
      return answer;
    });
  }
  const mine = (from: SessionAddress, person: string): Agent => ({
    via: 'agent',
    person,
    device: machine,
    session: from.session,
  });

  function attachmentRefusal(error: NetworkErrorCode, machine: string) {
    return {
      ...refuse(error),
      message: `Attachments are too large while ${d.targetName?.(machine) ?? 'that machine'} is offline. Send fewer or smaller files, or wait for it to return.`,
    };
  }

  async function tryMailbox(call: AgentCall, to: string, expiresAt: number) {
    const parts = outgoing.parts(call.id);
    if (!parts.length) return d.post(call, to, expiresAt);
    return (
      d.postBatch?.([...parts, call], to, expiresAt) ?? {
        ok: false as const,
        error: 'limit' as const,
      }
    );
  }
  async function tryChannel(call: AgentCall, to: string, parts: readonly AgentCall[]) {
    for (const part of parts) {
      const result = await d.ask(to, part);
      if (result === 'offline' || result === 'lost' || !result.ok) return result;
    }
    return d.ask(to, call);
  }

  function discardParts(call: AgentCall, to: string, expiresAt: number) {
    if (call.body.tool !== 'send_message' || !call.body.attachments) return;
    const discard: AgentCall = {
      id: namedId(`discard ${call.id}`),
      from: call.from,
      task: null,
      body: { tool: 'discard_message_parts', to: call.body.to, message: call.id, expiresAt },
    };
    void d
      .ask(to, discard)
      .then((result) =>
        result === 'offline' || result === 'lost' ? d.post(discard, to, expiresAt) : null,
      )
      .catch(d.warn);
  }

  async function mail(call: AgentCall, to: string, expiresAt: number): Promise<CallOutcome> {
    const posted = await tryMailbox(call, to, expiresAt);
    const waiting: CallOutcome = { ok: true, value: { waiting: true } };
    if (posted.ok) {
      wait.run(waitingAnswer, call.id);
      return waiting;
    }
    // The Cloud is away too. It is kept here and goes out when that is over.
    if (away(posted.error)) return waiting;
    discardParts(call, to, expiresAt);
    forget.run(call.id);
    if (
      call.body.tool === 'send_message' &&
      call.body.attachments &&
      (posted.error === 'limit' || posted.error === 'mailbox_full')
    )
      return attachmentRefusal(posted.error, to);
    return refuse(posted.error);
  }
  /** For what may arrive later: a message, a report, a cancelled task. */
  async function send(
    call: AgentCall,
    to: string,
    person: string,
    parts: readonly AgentCall[] = [],
  ): Promise<CallOutcome> {
    // Its receiver would refuse it, so it is never stored either.
    if (!agentCall.safeParse(call).success) return refuse('invalid');
    const digest = digestOf(call);
    return once(`out ${call.id}`, digest, sentBefore.get(call.id), async () => {
      if (to === machine) {
        const sender = mine(call.from, person);
        for (const part of parts) {
          const result = await receive(part, sender);
          if (!result.ok) return result;
        }
        return receive(call, sender);
      }
      const before = sentBefore.get(call.id);
      // It may have arrived. Only its receiver can tell, and a letter is checked against what it had.
      if (before && !parts.length) return mail(call, to, Number(before.expires));
      // The Cloud judges it by its own clock.
      const expiresAt =
        call.body.tool === 'send_message' && call.body.attachments
          ? call.body.attachments.expiresAt
          : Date.now() + MAIL_LIFETIME_MS - CLOCK_SKEW_MS;
      if (!before)
        networkTransaction(db, () => {
          send_.run(call.id, to, digest, JSON.stringify(call), expiresAt);
          if (parts.length) outgoing.put(call.id, parts);
        });
      const answer = await tryChannel(call, to, parts);
      if (answer === 'offline' || answer === 'lost') return mail(call, to, expiresAt);
      if (answer.ok) settle.run(JSON.stringify(answer), call.id);
      else {
        discardParts(call, to, expiresAt);
        forget.run(call.id);
      }
      return answer;
    });
  }

  /**
   * It will never arrive. Its sender hears so, and a report goes to the sender's own person instead. False when
   * neither could be told yet.
   */
  async function undelivered(id: string) {
    id = outgoing.lookup(id)?.message ?? id;
    const row = sentBefore.get(id);
    if (typeof row?.call !== 'string') return true;
    const { from, task, body } = agentCall.parse(JSON.parse(row.call));
    const original = 'text' in body ? body.text : '';
    const text =
      body.tool === 'send_message' && body.attachments
        ? `The other machine did not accept the files. You can send the message again.\n\n${original}`
        : original;
    if (body.tool === 'submit_worker_report' && (await toPerson(id, from, text))) return false;
    if (await d.exists(from.session)) {
      const news =
        body.tool === 'cancel_task'
          ? ({ kind: 'uncancelled', text: task?.id ?? '' } as const)
          : ({ kind: 'undelivered', text } as const);
      if (await d.deliver({ id, from, to: from.session, ...news })) return false;
    }
    discardParts(agentCall.parse(JSON.parse(row.call)), String(row.machine), Number(row.expires));
    forget.run(id);
    return true;
  }
  const toPerson = (id: string, from: SessionAddress, text: string) =>
    d.deliver({ id: namedId(`person ${id}`), from, to: null, kind: 'report', text });

  return {
    receive,
    taskFor,
    /** Starts an agent on another machine and gives it a task. The same request again gives the same agent. */
    async open(
      from: SessionAddress,
      to: string,
      args: OpenSessionArgs,
      request: string,
      parent?: string,
    ): Promise<CallOutcome> {
      const before = tasks.get(request);
      const plan = before
        ? { ok: true as const, value: before }
        : tasks.plan(from, { machine: to, session: request }, parent, request);
      if (!plan.ok) return refuse(plan.error);
      const { chain } = plan.value;
      if (!same(chain[chain.length - 2], from)) return refuse('conflict');
      const confirmed = args.space ? d.named?.(from.session, args.space) : undefined;
      const call: AgentCall = {
        id: request,
        from,
        task: { id: request, chain: chain.slice(0, -1), state: 'active' },
        body: {
          tool: 'open_session',
          args,
          ...(confirmed?.length && { confirmed: [...confirmed] }),
        },
      };
      const first = !before && tasks.asking(request, to, chain.slice(0, -1));
      const answer = await once(`open ${request}`, digestOf(call), undefined, async () => {
        const said =
          to === machine ? await receive(call, mine(from, d.owner)) : await d.ask(to, call);
        if (said === 'offline') return refuse('machine_offline');
        if (said !== 'lost') return said;
        return {
          ok: false,
          error: 'timeout',
          message: `Nobody knows yet whether the agent was started. Call open_session again with requestId "${request}" to find out. That never starts a second one.`,
        };
      });
      if (!answer.ok) {
        // Asked before, it may have started then, whatever is refused now.
        if (first && answer.error !== 'timeout') tasks.unasked(request);
        return answer;
      }
      const made = started.safeParse(answer.value);
      if (!made.success)
        return {
          ok: false,
          error: 'invalid',
          message:
            'That machine gave an answer that this one cannot read. The agent may have started, so look with list_sessions first.',
        };
      const { session } = made.data;
      if (!before) {
        const given = tasks.keep({
          id: request,
          chain: [...chain.slice(0, -1), { machine: to, session }],
          state: 'active',
        });
        if (!given.ok) return refuse(given.error);
        d.changed();
      }
      return { ok: true, value: { session, task: request } };
    },
    /** Uses a tool on another machine. Never sent twice: a second one would type or close again. */
    async run(
      from: SessionAddress,
      to: string,
      name: RoutedTool,
      args: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<CallOutcome> {
      const body = { tool: 'run', name, args } as const;
      const answer = await d.ask(to, { id: randomUUID(), from, task: null, body }, signal);
      if (answer === 'offline')
        return {
          ok: false,
          error: 'machine_offline',
          message: 'That machine is offline. Nothing was done.',
        };
      if (answer === 'lost')
        return {
          ok: false,
          error: 'timeout',
          message:
            'That machine did not answer. It may have been done, so look before you repeat it.',
        };
      return answer;
    },
    /** With `parent` it gives the task to that agent; without, it only says something. */
    async message(
      from: SessionAddress,
      to: SessionAddress,
      text: string,
      request: string,
      person: string,
      parent?: string,
      files: readonly MessageAttachment[] = [],
    ): Promise<CallOutcome> {
      const long = tooLong('send_message', text);
      if (long) return long;
      let task: AgentCall['task'] = null;
      if (parent !== undefined) {
        const plan = tasks.plan(from, to, parent, request);
        if (!plan.ok) return refuse(plan.error);
        task = plan.value;
      }
      const call = { id: request, from, task, body: { tool: 'send_message', to, text } } as const;
      const expiresAt = Number(
        sentBefore.get(request)?.expires ?? Date.now() + MAIL_LIFETIME_MS - CLOCK_SKEW_MS,
      );
      const bundle = files.length ? splitAttachments(call, files, expiresAt, namedId) : undefined;
      if (bundle === null) return refuse('invalid');
      const answer = await send(
        bundle
          ? { ...call, body: { ...call.body, attachments: { files: bundle.manifest, expiresAt } } }
          : call,
        to.machine,
        person,
        bundle?.parts,
      );
      if (!answer.ok || !task) return answer;
      const kept = tasks.keep(task);
      if (!kept.ok) return refuse(kept.error);
      d.changed();
      const said = z.object({ waiting: z.literal(true) }).safeParse(answer.value);
      return { ok: true, value: { ...said.data, task: request } };
    },
    hasTasks: (from: SessionAddress) => tasks.active(from).length > 0,
    /** Who gave this agent the tasks that it still works on. */
    taskParents: (agent: SessionAddress): SessionAddress[] =>
      tasks.active(agent).flatMap(({ chain }) => {
        const parent = chain[chain.length - 2];
        return parent && same(chain[chain.length - 1], agent) ? [parent] : [];
      }),
    needsParent(from: SessionAddress, to: SessionAddress) {
      const active = tasks.active(from);
      return (
        active.length > 0 && !active.some(({ chain }) => chain.some((agent) => same(agent, to)))
      );
    },
    async report(
      from: SessionAddress,
      task: string,
      text: string,
      request: string,
      person: string,
    ): Promise<CallOutcome> {
      const long = tooLong('submit_worker_report', text);
      if (long) return long;
      const known = tasks.get(task);
      if (!known || !same(known.chain[known.chain.length - 1], from)) return refuse('not_found');
      const to = known.chain[known.chain.length - 2];
      const call: AgentCall = {
        id: request,
        from,
        task: { ...known, state: 'active' },
        body: { tool: 'submit_worker_report', to, text },
      };
      const answer = await send(call, to.machine, person);
      // Someone else's lead that ended takes its right to be told with it. `not_found`: it never asked for this
      // worker.
      if (!answer.ok && ['no_access', 'session_ended', 'not_found'].includes(answer.error)) {
        const failed = await toPerson(request, from, text);
        if (failed) return refuse(failed);
        tasks.cancel(task, to);
        d.changed();
        return {
          ok: false,
          error: answer.error,
          message: `${
            answer.error === 'session_ended'
              ? 'The agent that gave you this task has ended.'
              : 'The agent that gave you this task cannot be told any more.'
          } Nothing was delivered to it. Your report went to your own person.`,
        };
      }
      if (answer.ok && known.state === 'active') {
        tasks.finish(task, from);
        d.changed();
      }
      return answer;
    },
    async cancel(from: SessionAddress, task: string, person: string): Promise<CallOutcome> {
      const known = tasks.get(task);
      if (!known || !same(known.chain[known.chain.length - 2], from)) return refuse('not_found');
      if (known.state === 'done') return { ok: true, value: {} };
      const to = known.chain[known.chain.length - 1];
      // Named after the task, so a second press is the same call.
      const call: AgentCall = {
        id: task,
        from,
        task: { ...known, state: 'active' },
        body: { tool: 'cancel_task' },
      };
      if (to.machine !== machine) {
        const answer = await send({ ...call, id: namedId(`cancel ${task}`) }, to.machine, person);
        // Whoever has nothing of it any more, or may no longer be told, doesn't keep it from ending here.
        const gone = !answer.ok && ['not_found', 'no_access'].includes(answer.error);
        if (!answer.ok && !gone) return answer;
        tasks.cancel(task, from);
        d.changed();
        if (answer.ok) return { ok: true, value: {} };
        return {
          ok: false,
          error: answer.error,
          message:
            'The worker never heard that you cancelled this task, so it may still be running. The task has ended here.',
        };
      }
      return receive({ ...call, id: namedId(`cancel ${task}`) }, mine(from, person));
    },
    /** What was never handed over goes to the Cloud now, after a restart or once it is reachable again. */
    discardWaitingAttachments(check: (ref: AttachmentGroup) => boolean) {
      incoming.discardWhen(check);
    },
    async flush() {
      incoming.expire();
      for (const { id: listed } of unsent.all()) {
        const id = String(listed);
        if (running.has(`out ${id}`)) continue;
        // It may have been answered while the ones before it went out.
        const row = sentBefore.get(id);
        if (typeof row?.call !== 'string') continue;
        const call = stored(row.call);
        // The others still have to go. This one ends with its lifetime.
        if (!call) {
          d.warn();
          continue;
        }
        const to = String(row.machine);
        const parts = outgoing.parts(id);
        if (parts.length) {
          const direct = await tryChannel(call, to, parts);
          if (direct !== 'offline' && direct !== 'lost') {
            if (direct.ok) settle.run(JSON.stringify(direct), id);
            else if (!['limit', 'stale'].includes(direct.error)) await undelivered(id);
            continue;
          }
        }
        const posted = await tryMailbox(call, to, Number(row.expires));
        if (posted.ok) wait.run(waitingAnswer, id);
        // Its sender was told that it waits, so it has to hear when that is over.
        else if (posted.error !== 'mailbox_full' && !away(posted.error)) await undelivered(id);
      }
    },
    /** Mail that came back. Null once it is no longer known. */
    returned(id: string) {
      const part = outgoing.lookup(id);
      const row = sentBefore.get(part?.message ?? id);
      if (typeof row?.call !== 'string') return null;
      return {
        call: part?.call ?? agentCall.parse(JSON.parse(row.call)),
        to: String(row.machine),
        expiresAt: Number(row.expires),
      };
    },
    undelivered,
    /** Nobody has to send it again, so its text goes. */
    delivered(id: string) {
      if (outgoing.lookup(id)) return;
      settle.run(JSON.stringify({ ok: true, value: {} }), id);
    },
    /** A copy of what was carried out before. */
    had(call: AgentCall) {
      return receivedBefore.get(call.from.machine, call.id)?.digest === digestOf(call);
    },
  };
}
/** What was still to be sent, of a machine that has left the network. */
export function forgetUnsent(db: DatabaseSync) {
  db.exec('PRAGMA secure_delete=ON');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='engine_sent'").get())
    db.exec('DELETE FROM engine_sent');
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='message_attachment_groups'").get())
    db.exec("DELETE FROM message_attachment_groups WHERE state='waiting'");
}
/** The same id for the same name. Version 8: a UUID whose contents are its maker's own choice. */
export function namedId(name: string) {
  const hex = createHash('sha256').update(name).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
