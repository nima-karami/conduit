import type { SessionEntry } from '@conduit/protocol/network/directory';
import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import { useRef, useState, useSyncExternalStore } from 'react';
import { ProgramMark } from '../../agent-marks/live-mark';
import { useDirectory, useNetworkStore } from '../../shell/seams';
import { NameDialog } from '../name-dialog';
import { type Space, sessionKey } from './agent-tree';
import { AGENTS_STR } from './agents-strings';

/** The navigation asks for the dialog and the section draws it, so what is asked lives between them. */
function createAsked() {
  let asked = false;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    asked = next;
    for (const listener of listeners) listener();
  };
  return {
    open: () => set(true),
    close: () => set(false),
    read: () => asked,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export const newSpaceAsked = createAsked();
export const useNewSpaceAsked = () =>
  useSyncExternalStore(newSpaceAsked.subscribe, newSpaceAsked.read);

export function SpaceNameDialog({ space, onClose }: { space: Space; onClose: () => void }) {
  const { cloud } = useNetworkStore();
  return (
    <NameDialog
      title={AGENTS_STR.renameSpace}
      action={AGENTS_STR.save}
      initial={space.name}
      onClose={onClose}
      onSave={async (name) => {
        const saved = await cloud.call('PATCH spaces/:id', {
          params: { id: space.id },
          body: { name },
        });
        return saved.ok ? null : AGENTS_STR.renameFailed(space.name);
      }}
    />
  );
}

export function NewSpaceDialog({
  onMade,
  onClose,
}: {
  onMade: (space: Space) => void;
  onClose: () => void;
}) {
  const { cloud } = useNetworkStore();
  const directory = useDirectory();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  /** Made by an attempt that then failed to move an agent, so trying again doesn't make another. */
  const made = useRef<Space | null>(null);
  const moved = useRef(new Set<string>());
  const spaces = new Map(directory?.spaces.map((space) => [space.id, space.name]));
  // Only the agent's own person can put it in a space.
  const mine = (directory?.sessions ?? [])
    .filter((entry) => entry.access === 'owner')
    .sort((a, b) => b.lastActivity - a.lastActivity);

  const create = async (name: string): Promise<string | null> => {
    const network = directory?.networks.find((entry) => entry.owner === directory.me);
    if (!network) return AGENTS_STR.createFailed;
    if (made.current && made.current.name !== name) {
      const renamed = await cloud.call('PATCH spaces/:id', {
        params: { id: made.current.id },
        body: { name },
      });
      if (!renamed.ok) return AGENTS_STR.renameFailed(made.current.name);
      made.current = renamed.value;
    }
    if (!made.current) {
      const created = await cloud.call('POST spaces', { body: { name, network: network.id } });
      if (!created.ok) return AGENTS_STR.createFailed;
      made.current = created.value;
    }
    const { id } = made.current;
    const failed = async (entry: SessionEntry) => {
      const key = sessionKey(entry);
      if (!chosen.has(key) || moved.current.has(key)) return null;
      const { machine, session } = entry;
      const result = await cloud.call('PUT spaces/:id/sessions', {
        params: { id },
        body: { machine, session, in: true, people: [] },
      });
      if (!result.ok) return entry.title;
      moved.current.add(key);
      return null;
    };
    const [left] = (await Promise.all(mine.map(failed))).filter((title) => title !== null);
    if (left !== undefined) return AGENTS_STR.moveFailed(left, name);
    return null;
  };

  return (
    <NameDialog
      title={AGENTS_STR.newSpace}
      action={AGENTS_STR.create}
      initial=""
      onSave={create}
      onSaved={() => made.current && onMade(made.current)}
      onClose={onClose}
    >
      {mine.length > 0 && (
        <fieldset className="new-space__agents">
          <legend className="ns__label">{AGENTS_STR.title}</legend>
          {mine.map((entry) => {
            const key = sessionKey(entry);
            return (
              <label key={key} className="new-space__agent">
                <input
                  type="checkbox"
                  checked={chosen.has(key)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(key);
                    else next.delete(key);
                    setChosen(next);
                  }}
                />
                <ProgramMark
                  icon={{ type: 'kind', kind: agentIconKindFromText(entry.harness) ?? 'terminal' }}
                  size={18}
                />
                <span className="agent-row__title">{entry.title}</span>
                <span className="new-space__from">{entry.space && spaces.get(entry.space)}</span>
              </label>
            );
          })}
        </fieldset>
      )}
    </NameDialog>
  );
}
