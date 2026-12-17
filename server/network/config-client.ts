import { CONFIG_MIN_MINOR, type LinkFrame } from '../../src/contracts/link-protocol';
import type { ConfigOp, ConfigReply, ConfigResult } from '../../src/contracts/machine-config';
import { CONFIG_OP_MS, type ServerEvents } from '../../src/contracts/server-protocol';

type RequestFrame = Extract<LinkFrame, { t: 'config.req' }>;
type ResultFrame = Extract<LinkFrame, { t: 'config.res' }>;
type ChangedFrame = Extract<LinkFrame, { t: 'config.changed' }>;

interface ConfigClientDeps {
  peer(machineId: string): { state: 'up' | 'down' | 'revoked'; minor: number | null };
  send(machineId: string, frame: RequestFrame): boolean | null;
  emit(data: ServerEvents['remote.configChanged']): void;
  newId(): string;
  after(fn: () => void, ms: number): () => void;
}

const RESULT_OP: Record<ConfigOp['op'], ConfigResult['op']> = {
  'settings.get': 'settings',
  'settings.set': 'settings',
  'file.get': 'file',
  'file.set': 'file',
  'launchers.get': 'launchers',
  'launchers.rescan': 'launchers',
  'launchers.add': 'launchers',
  'launchers.remove': 'launchers',
  'setup.get': 'setup',
  'setup.plan': 'setupPlan',
  'setup.apply': 'setupApplied',
  'sessionRules.get': 'sessionRules',
  'sessionRules.set': 'sessionRules',
  'activity.get': 'activity',
};

function matches(op: ConfigOp, result: ConfigResult): boolean {
  return (
    result.op === RESULT_OP[op.op] &&
    (result.op !== 'file' ||
      ((op.op === 'file.get' || op.op === 'file.set') && op.file === result.file))
  );
}

function offline(state: 'up' | 'down' | 'revoked'): ConfigReply {
  return state === 'revoked'
    ? { ok: false, error: 'peer_revoked', message: 'This machine revoked the link.' }
    : { ok: false, error: 'peer_unreachable', message: 'This machine is disconnected.' };
}

export function createConfigClient(d: ConfigClientDeps) {
  const pending = new Map<
    string,
    {
      machineId: string;
      op: ConfigOp;
      finish(reply: ConfigReply): void;
    }
  >();

  return {
    request(machineId: string, op: ConfigOp): Promise<ConfigReply> {
      const peer = d.peer(machineId);
      if (peer.state !== 'up' || peer.minor === null) return Promise.resolve(offline(peer.state));
      if (peer.minor < CONFIG_MIN_MINOR) {
        return Promise.resolve({
          ok: false,
          error: 'peer_incompatible',
          message: 'Update Conduit on this machine to manage its configuration here.',
        });
      }
      return new Promise((resolve) => {
        const id = d.newId();
        const finish = (reply: ConfigReply) => {
          pending.delete(id);
          cancel();
          resolve(reply);
        };
        const cancel = d.after(
          () =>
            finish({
              ok: false,
              error: 'no_answer',
              message: 'This machine did not answer in time.',
            }),
          op.op === 'setup.apply' ? 60_000 : CONFIG_OP_MS,
        );
        pending.set(id, { machineId, op, finish });
        if (d.send(machineId, { t: 'config.req', id, op }) !== true)
          finish(offline(d.peer(machineId).state));
      });
    },

    result(machineId: string, frame: ResultFrame): void {
      const request = pending.get(frame.id);
      if (!request || request.machineId !== machineId) return;
      if (
        frame.ok
          ? !matches(request.op, frame.result)
          : frame.current && !matches(request.op, frame.current)
      )
        return;
      const { t: _type, id: _id, ...reply } = frame;
      request.finish(reply);
    },

    changed(machineId: string, frame: ChangedFrame): void {
      const { state, minor } = d.peer(machineId);
      if (state === 'up' && minor !== null && minor >= CONFIG_MIN_MINOR) {
        d.emit({ machineId, revs: frame.revs });
      }
    },

    linkDown(machineId: string): void {
      for (const request of pending.values()) {
        if (request.machineId === machineId) request.finish(offline(d.peer(machineId).state));
      }
    },

    stop(): void {
      for (const request of pending.values()) request.finish(offline('down'));
    },
  };
}
