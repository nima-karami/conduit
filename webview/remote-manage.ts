import type { AgentOp } from '../src/contracts/link-protocol';
import type { RemoteAgentReply } from '../src/contracts/server-protocol';
import type { ConfirmState } from './components/confirm-dialog';
import { placementPrompt } from './placement-confirm';
import { type RemoteKey, type RemoteSessionRow, remoteKeyId } from './remote-sessions';
import type { PushToastInput } from './toast-store';

type StartOp = Extract<AgentOp, { op: 'start' }>;
type RenameOp = Extract<AgentOp, { op: 'rename' }>;
type MoveOp = Extract<AgentOp, { op: 'move' }>;
type RowEdit = { op: AgentOp; pending: boolean };

export function createRemoteManage(o: {
  request(machineId: string, attempt: string, op: AgentOp): Promise<RemoteAgentReply>;
  confirm(state: ConfirmState): void;
  toast(input: PushToastInput): void;
  describe(key: RemoteKey, op: AgentOp): { agent: string; space: string };
  newId?: () => string;
  beforeRemove(key: RemoteKey): Promise<boolean>;
  onRemoved(key: RemoteKey): void;
}) {
  const newId = o.newId ?? (() => crypto.randomUUID());
  const edits = new Map<string, RowEdit>();
  const listeners = new Set<() => void>();
  let version = 0;
  let lastStart: { key: string; attempt: string } | undefined;

  const changed = () => {
    version++;
    for (const listener of listeners) listener();
  };

  function request(machineId: string, attempt: string, op: AgentOp): Promise<RemoteAgentReply> {
    return o.request(machineId, attempt, op).catch(() => ({
      ok: false,
      error: 'peer_unreachable',
      message: 'The machine is not connected.',
    }));
  }

  function matches(row: RemoteSessionRow, op: RenameOp | MoveOp): boolean {
    return op.op === 'rename'
      ? row.session.label === op.name
      : (row.session.space?.sharedId ?? null) === op.space;
  }

  async function run(key: RemoteKey, op: AgentOp, attempt = newId()): Promise<boolean> {
    const id = remoteKeyId(key);
    if (edits.get(id)?.pending) return false;
    const edit: RowEdit = { op, pending: true };
    edits.set(id, edit);
    changed();

    if (op.op === 'remove' && !(await o.beforeRemove(key))) {
      edits.delete(id);
      changed();
      return false;
    }
    let reply = await request(key.machineId, attempt, op);
    while (!reply.ok && reply.error === 'needs_confirmation' && reply.confirm && op.op === 'move') {
      const { guests, guestIds, rules } = reply.confirm;
      const { agent, space } = o.describe(key, op);
      const prompt = placementPrompt(
        {
          reason: 'needs_confirmation',
          rules,
          gains: guests.map((name, index) => ({ name, linkId: guestIds[index] })),
        },
        agent,
        space,
      );
      const accepted = await new Promise<boolean>((resolve) =>
        o.confirm({
          title: prompt.title,
          message: prompt.lines.join('\n'),
          confirmLabel: 'Move',
          focusCancel: true,
          onConfirm: () => resolve(true),
          onCancel: () => resolve(false),
        }),
      );
      if (!accepted) {
        edits.delete(id);
        changed();
        return false;
      }
      op = { ...op, confirm: prompt.confirm };
      reply = await request(key.machineId, attempt, op);
    }

    if (reply.ok && (op.op === 'rename' || op.op === 'move')) edit.pending = false;
    else edits.delete(id);
    changed();
    if (!reply.ok) {
      o.toast({
        variant: 'error',
        message: reply.message,
        ...(reply.error !== 'launch_unconfirmed' && {
          action: { label: 'Try again', run: () => void run(key, op, attempt) },
        }),
      });
    }
    if (reply.ok && op.op === 'remove') o.onRemoved(key);
    return reply.ok;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => version,
    run,
    overlay(row: RemoteSessionRow): RemoteSessionRow {
      const op = edits.get(row.id)?.op;
      if (!op || (op.op !== 'rename' && op.op !== 'move') || matches(row, op)) return row;
      const session =
        op.op === 'rename'
          ? { ...row.session, label: op.name }
          : {
              ...row.session,
              space:
                op.space === null
                  ? null
                  : {
                      sharedId: op.space,
                      name: o.describe(row.key, op).space,
                    },
            };
      return { ...row, session };
    },
    reconcile(rows: readonly RemoteSessionRow[]): void {
      if (edits.size === 0) return;
      const byId = new Map(rows.map((row) => [row.id, row]));
      let removed = false;
      for (const [id, edit] of edits) {
        if (edit.pending) continue;
        const row = byId.get(id);
        if (!row || ((edit.op.op === 'rename' || edit.op.op === 'move') && matches(row, edit.op))) {
          edits.delete(id);
          removed = true;
        }
      }
      if (removed) changed();
    },
    async startOn(machineId: string, op: StartOp): Promise<RemoteAgentReply> {
      const { confirm: _confirm, ...intent } = op;
      const key = JSON.stringify([machineId, intent]);
      const attempt = lastStart?.key === key ? lastStart.attempt : newId();
      lastStart = { key, attempt };
      const reply = await request(machineId, attempt, op);
      if ((reply.ok || reply.error === 'launch_unconfirmed') && lastStart?.attempt === attempt)
        lastStart = undefined;
      return reply;
    },
  };
}

export type RemoteManage = ReturnType<typeof createRemoteManage>;
