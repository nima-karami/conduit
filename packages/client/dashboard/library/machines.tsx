import { ChannelClosed } from '@conduit/protocol/network/channel';
import type { Choice } from '@conduit/workspace/contracts/client-host';
import { Check, Monitor, Server } from 'lucide-react';
import { useState } from 'react';
import { Toggle } from '../../components/toggle';
import { Dialog, State, useLibrary, useLoad } from './common';
import type { FolderMachine } from './folder-machines';
import type { Harness, Preview } from './machine';
import { Diff } from './review';
import { shown } from './shown';

const harnesses = ['claude', 'codex'] as const;
const harnessName = { claude: 'Claude Code', codex: 'Codex' };
type Conflict = {
  on: FolderMachine;
  token: string;
  mine: string | null;
  library: string | null;
  harness: Harness;
  path: string;
};
export function Machines() {
  const { api, machines, dir, busy, refresh, run } = useLibrary();
  const { data, error } = useLoad(api.network, api.machines);
  const [preview, set] = useState<{ on: FolderMachine; plan: Preview }>(),
    [choices, choose] = useState<Choice[]>([]),
    [conflict, compare] = useState<Conflict>(),
    [off, disable] = useState<FolderMachine>();
  const close = () => {
    set(undefined);
    choose([]);
    compare(undefined);
    disable(undefined);
  };
  const done = () => {
    close();
    refresh();
  };
  const nameOf = (on: FolderMachine) =>
    shown(dir.machines.find((one) => one.id === on.id)?.name ?? '');
  const titled = (title: string, on: FolderMachine) =>
    on.browse ? `${title} on ${nameOf(on)}` : title;
  /** A machine whose answer was lost may have done it all the same: `isDone` asks what it has now. */
  async function settle(job: () => Promise<void>, isDone: () => Promise<boolean>) {
    try {
      await job();
    } catch (error) {
      if (!(error instanceof ChannelClosed)) throw error;
      const found = await isDone().catch(() => false);
      if (!found) {
        refresh();
        throw error;
      }
    }
    done();
  }
  function review(on: FolderMachine, harness?: Harness, next: Choice[] = []) {
    run(async () => {
      const plan = await on.calls.preview({ network: api.network, choices: next });
      const problem = plan.conflicts.find((c) => c.harness === harness && c.reason === 'conflict');
      if (problem && plan.conflicts.length === 1 && !plan.files.length) {
        const { harness, path } = problem;
        const result = await on.calls.compare({ network: api.network, harness, path });
        compare({ ...result, on, harness, path });
        return;
      }
      choose(next);
      set({ on, plan });
    });
  }
  const confirm = ({ on, plan }: { on: FolderMachine; plan: Preview }) =>
    settle(
      () => on.calls.confirm({ network: api.network, token: plan.token, choices }),
      async () => {
        const now = await on.calls.preview({ network: api.network, choices });
        set({ on, plan: now });
        const left = now.files.length + now.conflicts.length + now.interrupted.length;
        // With nothing to write before, only the machine's own report tells that sync is on.
        return (
          left === 0 &&
          (plan.files.length > 0 ||
            (await api.machines()).some((r) => r.machine === on.id && r.version !== null))
        );
      },
    );
  const discard = ({ on }: { on: FolderMachine }, harness: Harness) =>
    settle(
      () => on.calls.discard({ network: api.network, harness }),
      async () => {
        const now = await on.calls.preview({ network: api.network, choices });
        set({ on, plan: now });
        return !now.interrupted.includes(harness);
      },
    );
  const resolve = ({ on, token, harness, path }: Conflict, choice: Choice['choice']) =>
    settle(
      () => on.calls.resolve({ network: api.network, token, decision: { path, harness, choice } }),
      async () => {
        const { conflicts } = await on.calls.preview({ network: api.network, choices: [] });
        if (!conflicts.some((c) => c.harness === harness && c.path === path)) return true;
        const now = await on.calls.compare({ network: api.network, harness, path });
        compare({ ...now, on, harness, path });
        return false;
      },
    );
  if (!data) return <State error={error} />;
  const devices = dir.machines.filter(
    (m) => m.owner === dir.me || data.some((row) => row.machine === m.id),
  );
  const syncing = (on: FolderMachine) =>
    harnesses.filter((h) =>
      data.some((r) => r.machine === on.id && r.harness === h && r.version !== null),
    );
  // Also after a lost answer: the question must not come back when sync is on again.
  if (off && !syncing(off).length) disable(undefined);
  return (
    <div className="lib-list">
      <div className="lib-machine lib-muted">
        <span />
        {harnesses.map((h) => (
          <span key={h}>{harnessName[h]}</span>
        ))}
        <span>Sync</span>
      </div>
      {devices.map((device) => {
        const rows = data.filter((r) => r.machine === device.id);
        const enabled = rows.some((r) => r.version !== null && r.state !== 'not_installed');
        const on =
          device.owner === dir.me ? machines.find((one) => one.id === device.id) : undefined;
        const reason = on
          ? on.browse?.unavailable
          : `Only ${shown(dir.people.find((p) => p.id === device.owner)?.name ?? 'its owner')} can do this`;
        const Glyph = 'form' in device && device.form === 'lite' ? Server : Monitor;
        return (
          <div key={device.id} className="lib-machine">
            <strong className="lib-line">
              <Glyph size={15} />
              <span className="lib-name" title={shown(device.name)}>
                {shown(device.name)}
              </span>
            </strong>
            {harnesses.map((h) => {
              const row = rows.find((r) => r.harness === h);
              if (!row || (!enabled && row.state === 'waiting')) return <span key={h} />;
              const name = `${harnessName[h]} · ${row.state.replaceAll('_', ' ')}${row.version === null ? '' : ` · ${row.version}`}`;
              return (
                <span key={h} title={name}>
                  {row.state === 'up_to_date' ? (
                    <Check size={16} aria-label={name} className="lib-ok" />
                  ) : row.state === 'conflict' || row.state === 'waiting' ? (
                    <button
                      className="btn btn--ghost btn--sm"
                      disabled={!on || !!reason || busy}
                      onClick={() => on && review(on, h)}
                    >
                      Review
                    </button>
                  ) : (
                    row.state.replaceAll('_', ' ')
                  )}
                </span>
              );
            })}
            <span title={reason ?? 'Sync'}>
              <Toggle
                value={enabled}
                ariaLabel={`Sync ${shown(device.name)}${reason ? `: ${reason}` : ''}`}
                disabled={!on || !!reason || busy}
                onChange={(want) => on && (want ? review(on) : disable(on))}
              />
            </span>
          </div>
        );
      })}
      {off && (
        <Dialog title={titled('Turn off sync', off)} close={close}>
          {syncing(off).map((h) => (
            <button
              key={h}
              className="btn btn--ghost"
              onClick={() =>
                run(async () => {
                  await off.calls.off({ network: api.network, harness: h }).finally(refresh);
                  done();
                })
              }
            >
              {harnessName[h]}
            </button>
          ))}
        </Dialog>
      )}
      {preview && (
        <Dialog
          title={titled('Preview', preview.on)}
          wide
          close={close}
          actions={
            <button
              className="btn btn--primary"
              disabled={
                busy ||
                !!preview.plan.interrupted.length ||
                (!preview.plan.files.length && !!preview.plan.conflicts.length)
              }
              onClick={() => run(() => confirm(preview))}
            >
              Confirm
            </button>
          }
        >
          {preview.plan.interrupted.map((h) => (
            <div key={h}>
              {harnessName[h]}{' '}
              <button className="btn btn--danger" onClick={() => run(() => discard(preview, h))}>
                Discard
              </button>
            </div>
          ))}
          {preview.plan.conflicts.map((c) => (
            <div key={c.harness}>
              {shown(c.path)} · {c.reason}
              {c.reason === 'conflict' &&
                (['mine', 'library'] as const).map((choice) => (
                  <button
                    className="btn btn--ghost"
                    key={choice}
                    onClick={() =>
                      review(preview.on, undefined, [
                        ...choices,
                        { harness: c.harness, path: c.path, choice },
                      ])
                    }
                  >
                    {choice === 'mine' ? 'Keep mine' : 'Use Library'}
                  </button>
                ))}
            </div>
          ))}
          {preview.plan.files.map((f) => (
            <Diff
              key={f.harness + f.path}
              pair={{ path: f.path, before: f.before ?? '', after: f.after ?? '' }}
            />
          ))}
        </Dialog>
      )}
      {conflict && (
        <Dialog
          title={`${shown(conflict.path)} changed`}
          wide
          close={close}
          cancel="Later"
          actions={(['mine', 'library'] as const).map((choice) => (
            <button
              key={choice}
              disabled={busy}
              className={choice === 'mine' ? 'btn' : 'btn btn--primary'}
              onClick={() => run(() => resolve(conflict, choice))}
            >
              {choice === 'mine' ? 'Keep mine' : 'Use Library'}
            </button>
          ))}
        >
          <div className="lib-pair">
            {(['before', 'after'] as const).map((side) => (
              <div key={side}>
                <strong>{side === 'before' ? nameOf(conflict.on) : 'Library'}</strong>
                <Diff
                  side={side}
                  pair={{ path: '', before: conflict.mine ?? '', after: conflict.library ?? '' }}
                />
              </div>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
