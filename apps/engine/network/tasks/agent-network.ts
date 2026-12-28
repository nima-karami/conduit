import type { DatabaseSync } from 'node:sqlite';
import type { AccessCheck, Principal } from '@conduit/protocol/network/access';
import { CLOCK_SKEW_MS } from '@conduit/protocol/network/channel';
import type { NetworkPeer } from '@conduit/protocol/network/peer';
import { personMessageLetter } from '@conduit/protocol/network/person-mail-request';
import { sessionId } from '@conduit/protocol/network/result';
import { type AgentCall, agentCall, type CallOutcome } from '@conduit/protocol/network/tasks';
import { verifyDeviceCertificate } from '@conduit/protocol/network/verify';
import { createMailbox } from '../mail/mailbox';
import type { ChannelHandler, NetworkLog } from '../session/accept';
import { type Resolver, route } from '../session/dispatch';
import { createAgentPeers } from './agent-peers';
import { createAttachmentStore } from './attachment-store';
import { ATTACHMENT_PARTS_PENDING, createAgentCalls, refuse } from './calls';
import { same } from './chain';
import { createPersonMessages, PERSON_MESSAGE_SOURCE } from './person-message';
import type { createTaskStore } from './task-store';

type Calls = Parameters<typeof createAgentCalls>[0];
type Mail = Parameters<typeof createMailbox>[0];
/** What this engine does for agents on other machines. */
export type AgentPort = Pick<Calls, 'start' | 'exists' | 'deliver' | 'run'>;
interface Deps
  extends AgentPort,
    Pick<Calls, 'owner' | 'named' | 'targetName' | 'attachmentStore'>,
    Pick<Mail, 'cloud' | 'issuer' | 'keys' | 'certificate' | 'cloudKeys'> {
  /** Queued person mail may arrive before access catches up on reconnect. */
  confirmMailAccess?(): Promise<boolean>;
  db: DatabaseSync;
  tasks: ReturnType<typeof createTaskStore>;
  peer: NetworkPeer;
  access: AccessCheck & Pick<Mail, 'blocked'>;
  changed(): void;
  warn(): void;
  log?: NetworkLog;
}
/** Agents here and on other machines, for as long as this engine is signed in. */
export function createAgentNetwork(d: Deps) {
  const { peer, access } = d;
  const machine = peer.device;
  let closed = false;
  const stop = new AbortController();
  const remote = createAgentPeers(peer, d.log);
  const onMachine = { kind: 'machine', id: machine } as const;

  async function authorizeReport(call: AgentCall, to: string, certificate?: string) {
    if (call.body.tool !== 'submit_worker_report') return { ok: true } as const;
    const known = call.task && d.tasks.exact(call.task);
    if (!known) return { ok: false, error: 'no_access' } as const;
    const lead = known.chain[known.chain.length - 2];
    const worker = known.chain[known.chain.length - 1];
    if (
      worker.machine !== machine ||
      lead.machine !== to ||
      !same(lead, call.body.to) ||
      !same(worker, call.from)
    )
      return { ok: false, error: 'no_access' } as const;
    const grant = d.tasks.grant(known.id);
    let person = grant?.person;
    if (!person) {
      // Old tasks knew the lead by machine only. Recover its person from the signed certificate.
      if (!certificate) {
        const found = await d.cloud.call('GET peers/:id', {
          params: { id: to },
          signal: stop.signal,
        });
        if (!found.ok) return found;
        if (found.value.revoked) return { ok: false, error: 'no_access' } as const;
        certificate = found.value.certificate;
      }
      const verified = await verifyDeviceCertificate(certificate, await d.cloudKeys(), {
        issuer: d.issuer,
        device: to,
        now: Date.now(),
        skew: CLOCK_SKEW_MS,
        evenEnded: true,
      });
      if (!verified.ok || verified.value.kind !== 'engine')
        return { ok: false, error: 'no_access' } as const;
      person = verified.value.person;
    }
    const who = { via: 'agent', person, device: lead.machine, session: lead.session } as const;
    if (grant?.action === 'session.start') {
      const allowed = access.decide(who, 'task.cancel', onMachine);
      if (!allowed.ok) return allowed;
    }
    return access.decide(who, 'task.cancel', { kind: 'session', ...worker });
  }

  const attachmentStore =
    d.attachmentStore ?? createAttachmentStore(d.db, Date.now, { owner: d.owner });
  const personMessage = createPersonMessages({
    owner: d.owner,
    machine,
    access,
    store: attachmentStore,
    exists: d.exists,
    deliver: d.deliver,
    closed: () => closed,
    async personName(person) {
      const answer = await d.cloud.call('GET directory', { signal: stop.signal });
      return answer.ok ? answer.value.people.find((row) => row.id === person)?.name : undefined;
    },
  });
  const calls = createAgentCalls({
    ...d,
    attachmentStore,
    machine,
    async ask(to, call, signal) {
      const allowed = await authorizeReport(call, to);
      if (!allowed.ok)
        return ['stale', 'remote_off', 'cloud_unreachable', 'timeout', 'signed_out'].includes(
          allowed.error,
        )
          ? 'offline'
          : refuse(allowed.error);
      return remote.ask(to, call, signal);
    },
    mayDeliver: (who, session) =>
      access.decide(who, 'message', { kind: 'session', machine, session }).ok,
    postBatch: (batch, to, expiresAt) =>
      mailbox.postBatch(
        batch.map((call) => ({ id: call.id, body: call })),
        to,
        expiresAt,
      ),
    post: (call, to, expiresAt) => mailbox.post(call.id, call, to, expiresAt),
  });
  const resolve: Resolver = (frame, _name, who) => {
    if (frame.kind !== 'agent') return null;
    const { body } = frame.body;
    if (body.tool === 'run') {
      // The tool here also takes a list. Only the one that is checked may be named.
      const { session: one, sessions, children } = body.args;
      const named = sessionId.safeParse(one);
      if (!named.success || sessions !== undefined || children !== undefined) return null;
      return [{ kind: 'session', machine, session: named.data }];
    }
    if (body.tool === 'submit_worker_report') {
      if (body.to.machine !== machine) return null;
      const task = frame.body.task;
      if (
        task?.state === 'active' &&
        task.chain.length >= 2 &&
        same(task.chain[task.chain.length - 2], body.to)
      )
        d.tasks.heard(task, frame.body.from);
      return calls.taskFor(frame.body) ? [{ kind: 'session', ...body.to }] : null;
    }
    if (body.tool !== 'cancel_task') return null;
    const target = calls.taskFor(frame.body);
    if (!target) return null;
    const grant = d.tasks.grant(target.known.id);
    if (grant && grant.person !== who.person) return null;
    const session = { kind: 'session', ...target.to } as const;
    return grant?.action === 'session.start' ? [session, onMachine] : [session];
  };
  let confirmedMailAccess: Promise<boolean> | undefined;
  let confirmingMailAccess = false;
  const mailbox = createMailbox({
    ...d,
    signal: stop.signal,
    blocked: access.blocked,
    async authorize(body, to, certificate) {
      const call = agentCall.safeParse(body);
      if (!call.success) return { ok: false, error: 'invalid' };
      const result = await authorizeReport(call.data, to, certificate);
      return !result.ok && result.error === 'remote_off' ? { ok: false, error: 'stale' } : result;
    },
    /** The same rules as for a call that comes over a channel. */
    async take(from, body, envelope) {
      if (from.kind === 'client') {
        const letter = personMessageLetter.safeParse(body);
        if (!letter.success) return 'refused';
        confirmedMailAccess ??= (async () => {
          confirmingMailAccess = true;
          try {
            return (await d.confirmMailAccess?.()) ?? false;
          } finally {
            confirmingMailAccess = false;
          }
        })();
        if (!(await confirmedMailAccess) || closed) return 'waits';
        const { session, command } = letter.data;
        const expiry =
          command.op === 'part' ? command.part.expiresAt : command.attachments?.expiresAt;
        if (
          (command.op === 'send' && command.message !== envelope.id) ||
          (expiry !== undefined && expiry + CLOCK_SKEW_MS !== envelope.rememberUntil)
        )
          return 'refused';
        const answer = await personMessage(
          { via: 'client', device: from.sub, person: from.person },
          session,
          command,
        );
        if (answer.ok)
          return command.op === 'part'
            ? { state: 'partStored', message: command.part.message }
            : 'delivered';
        if (
          command.op === 'send' &&
          answer.error === 'stale' &&
          answer.message === ATTACHMENT_PARTS_PENDING
        )
          return { state: 'waitingForParts', message: command.message };
        return ['limit', 'stale'].includes(answer.error) ? 'waits' : 'refused';
      }
      const call = agentCall.safeParse(body);
      // Nobody waits for the answer to a letter, so only what needs none comes in one.
      if (!call.success || ['open_session', 'run'].includes(call.data.body.tool)) return 'refused';
      const asked = route(machine, from, { kind: 'rpc', name: 'agent' }, call.data, resolve);
      if (asked?.who.via !== 'agent') return 'refused';
      // The task may have ended with the first copy, and the right to speak with it.
      const task = asked.action === 'task.report' || asked.action === 'task.cancel';
      if (!task && calls.had(call.data)) return 'delivered';
      if (!asked.resources) return 'refused';
      for (const resource of asked.resources) {
        const may = access.decide(asked.who, asked.action, resource);
        if (!may.ok) return may.error === 'no_access' ? 'refused' : 'waits';
      }
      if (task && calls.had(call.data)) return 'delivered';
      const answer = await calls.receive(call.data, asked.who);
      const { body: command } = call.data;
      if (answer.ok && command.tool === 'send_message_part')
        return { state: 'partStored', message: command.part.message };
      if (
        !answer.ok &&
        command.tool === 'send_message' &&
        command.attachments &&
        answer.error === 'stale' &&
        answer.message === ATTACHMENT_PARTS_PENDING
      )
        return { state: 'waitingForParts', message: call.data.id };
      // Its receiver takes no more just now, or messages are off. A letter can wait for that.
      if (answer.ok) return 'delivered';
      return ['limit', 'stale'].includes(answer.error) ? 'waits' : 'refused';
    },
    returned(id) {
      const known = calls.returned(id);
      return known && { body: known.call, to: known.to, expiresAt: known.expiresAt };
    },
    delivered: calls.delivered,
    undelivered: calls.undelivered,
  });
  let reading: Promise<void> | undefined;
  let again = false;
  /** One at a time. News that comes meanwhile is looked at after it. */
  function collect() {
    if (closed) return;
    again = true;
    reading ??= (async () => {
      while (again && !closed) {
        again = false;
        await calls.flush();
        confirmedMailAccess = undefined;
        await mailbox.collect();
      }
    })()
      .catch(() => {
        if (!closed) d.warn();
      })
      .finally(() => {
        reading = undefined;
      });
  }
  const off = [
    peer.onEvent((event) => {
      if (event.t === 'mail') collect();
    }),
    peer.onState(() => {
      if (peer.state() === 'online') collect();
    }),
    // What had to wait for the newest access.
    access.onChanged(() => {
      calls.discardWaitingAttachments((ref) => {
        const who: Principal =
          ref.from === PERSON_MESSAGE_SOURCE
            ? { via: 'client', person: ref.person, device: ref.sender }
            : { via: 'agent', person: ref.person, device: ref.sender, session: ref.from };
        const result = access.decide(who, 'message', {
          kind: 'session',
          machine,
          session: ref.recipient,
        });
        return !result.ok && result.error === 'no_access';
      });
      if (!confirmingMailAccess) collect();
    }),
  ];
  collect();
  return {
    calls,
    personMessage,
    collect,
    resolve,
    open(channel: { send(body: string): Promise<void> }): ChannelHandler {
      const working = new Map<string, AbortController>();
      return {
        async handle(frame, who, _files, hold) {
          if (frame.kind !== 'agent' || who.via !== 'agent') throw Error('Not an agent call');
          const { id, body } = frame.body;
          const answer = (outcome: CallOutcome) => channel.send(JSON.stringify({ id, ...outcome }));
          if (body.tool === 'run' && body.name === 'attach_folder') {
            // The right to the machine doesn't cover a session that only its owner may touch.
            const session = resolve(frame, '', who)?.[0];
            if (!session || !access.decide(who, 'type', session).ok)
              return answer(refuse('no_access'));
          }
          const stopped = working.get(id) ?? new AbortController();
          working.set(id, stopped);
          hold(
            calls
              .receive(frame.body, who, stopped.signal)
              .finally(() => working.delete(id))
              .then(answer),
          );
        },
        restrict() {},
        cancel(id) {
          working.get(id)?.abort();
        },
        dispose() {
          for (const stopped of working.values()) stopped.abort();
        },
      };
    },
    async close() {
      closed = true;
      stop.abort();
      for (const forget of off) forget();
      await reading;
    },
  };
}
