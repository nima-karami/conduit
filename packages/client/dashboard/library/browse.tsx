import {
  ArrowLeft,
  Book,
  File,
  Folder,
  FolderSearch,
  Laptop,
  Library,
  Monitor,
  MonitorOff,
  TriangleAlert,
  Unlink,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { useSlidingFill } from '../../motion/sliding-fill';
import { type Group, useUnfolding } from '../../motion/unfolding';
import { DashPanel } from '../../shell/dashboard-panel';
import { Access } from './access';
import { Editor } from './add-folder';
import type { Open } from './changes';
import { Dialog, Icon, State, useLibrary } from './common';
import { covers, type Entry, label } from './data';
import type { FolderMachine } from './folder-machines';
import { Compare } from './history';
import { Item } from './item';
import type { LocalStatus } from './machine';
import { PickFolder } from './pick-folder';
import { shown } from './shown';

const FOLDERS: Group = { blocks: '.lib-tree > div', lines: '.lib-tree > div > * + *' };

type ConnectedFolder = LocalStatus['folders'][number];
type Connection = { on: FolderMachine; prefix: string };
type Compared = { machine: string; prefix: string; path: string };
/** What the person chose to read: a file, or a conflict to compare. */
export type LibraryChoice = { path: string; comparing?: Compared };

const nameOf = (on: FolderMachine, dir: ReturnType<typeof useLibrary>['dir']) =>
  shown(on.browse?.name ?? dir.machines.find((m) => m.id === on.id)?.name ?? 'This computer');

function FolderRows({
  on,
  folder,
  compared,
  compare,
  disconnect,
  locate,
  resolve,
}: {
  on: FolderMachine;
  folder: ConnectedFolder;
  compared?: Compared;
  compare: (file: Compared) => void;
  disconnect: () => void;
  locate: () => void;
  resolve: (path: string, choice: 'mine' | 'library') => void;
}) {
  const { dir } = useLibrary();
  const disabled = !!on.browse?.unavailable;
  const machineName = nameOf(on, dir);
  const { prefix } = folder;
  const Machine = disabled ? MonitorOff : Monitor;
  return (
    <div>
      <div className="lib-node lib-leaf lib-folder-row">
        <Folder size={14} aria-hidden="true" />
        <span className="lib-node-name" title={shown(prefix)}>
          {shown(prefix.split('/').at(-1) ?? prefix)}
        </span>
        {folder.state === 'unavailable' && (
          <Icon name="Locate" disabled={disabled} onClick={locate}>
            <FolderSearch size={14} />
          </Icon>
        )}
        <span className="lib-node-actions">
          <span
            className="lib-machine-mark"
            title={machineName}
            role="img"
            aria-label={disabled ? `${machineName}, offline` : machineName}
          >
            <Machine size={14} aria-hidden="true" />
          </span>
          <span className="lib-folder-disconnect">
            <Icon name="Disconnect" disabled={disabled} onClick={disconnect}>
              <Unlink size={14} />
            </Icon>
          </span>
        </span>
      </div>
      {folder.conflicts.map((path) => {
        const current =
          compared?.machine === on.id && compared.prefix === prefix && compared.path === path;
        return (
          <div key={path} className="lib-node lib-conflict-row" data-current={current}>
            <TriangleAlert size={14} role="img" aria-label="Conflict" />
            <button
              type="button"
              className="lib-link lib-node-name"
              title={shown(path)}
              aria-current={current ? 'true' : undefined}
              onClick={() => compare({ machine: on.id, prefix, path })}
            >
              {shown(path.split('/').at(-1) ?? path)}
            </button>
            <span className="lib-node-actions">
              <Icon name="Keep mine" disabled={disabled} onClick={() => resolve(path, 'mine')}>
                <Laptop size={14} />
              </Icon>
              <Icon name="Use Library" disabled={disabled} onClick={() => resolve(path, 'library')}>
                <Library size={14} />
              </Icon>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function Browse({
  choice: { path: selected, comparing },
  choose,
  open,
  erase,
  folder,
}: {
  choice: LibraryChoice;
  choose(choice: LibraryChoice): void;
  open: Open;
  erase(path: string): void;
  folder(on: FolderMachine, existing: string): void;
}) {
  const tree = useRef<HTMLDivElement>(null);
  useSlidingFill(tree, '.lib-node[aria-current], .lib-conflict-row[data-current="true"]');
  const { entries, collections, filter, query, sort, api, machines, run, refresh, dir } =
    useLibrary();
  /** A machine that lost an answer may have done it all the same: read what it has now. */
  const act = (job: () => Promise<unknown>) => run(() => job().finally(refresh));
  const [collapsed, fold] = useState<string[]>([]);
  useUnfolding(tree, collapsed.join('\n'), FOLDERS);
  const pick = (path: string) => choose({ path });
  const [disconnect, ask] = useState<Connection>();
  const [locating, locate] = useState<Connection>();
  const [draft, setDraft] = useState<{ entry: Entry; initial: string; upload: boolean }>();
  const groups = new Map<
    string,
    { entries: Entry[]; folders: { on: FolderMachine; folder: ConnectedFolder }[] }
  >();
  const groupFor = (name: string) => {
    const group = groups.get(name) ?? { entries: [], folders: [] };
    groups.set(name, group);
    return group;
  };
  const search = query.toLowerCase();
  for (const e of entries) {
    const type =
      e.kind === 'skill' ? 'Skills' : e.kind === 'instructions' ? 'Instructions' : 'Documents';
    const group =
      collections.find((c) => covers(c, e.path) && c.paths.some((p) => p !== e.path))?.name ?? type;
    if (
      (filter.length && !filter.includes(type)) ||
      !`${group} ${e.path}`.toLowerCase().includes(search)
    )
      continue;
    groupFor(group).entries.push(e);
  }
  for (const on of machines) {
    for (const folder of on.status?.folders ?? on.offlineFolders ?? []) {
      const { prefix, conflicts } = folder;
      const collection =
        collections.find((c) => c.paths.includes(prefix)) ??
        collections.find((c) => covers(c, prefix));
      const name = collection?.name ?? 'Documents';
      if (`${name} ${prefix} ${conflicts.join(' ')}`.toLowerCase().includes(search))
        groupFor(name).folders.push({ on, folder });
    }
  }
  const offered = machines.flatMap((on) =>
    (on.status?.imports ?? []).map((i) => ({ on, id: i.id, name: shown(i.name) })),
  );
  const visible = [...groups.values()].flatMap((group) => group.entries);
  // A file in conflict is read by comparing it, never as the Library's side alone.
  const conflicted = new Set(
    [...groups.values()].flatMap((group) =>
      group.folders.flatMap(({ folder }) => folder.conflicts.map((p) => `${folder.prefix}/${p}`)),
    ),
  );
  const entry =
    visible.find((e) => e.path === selected) ?? visible.find((e) => !conflicted.has(e.path));
  const compared = machines.find(
    (on) =>
      on.id === comparing?.machine &&
      (on.status?.folders ?? on.offlineFolders)?.some(
        (f) => f.prefix === comparing.prefix && f.conflicts.includes(comparing.path),
      ),
  );
  return (
    <div className="lib-browse" data-picked={!!selected || !!compared}>
      <DashPanel surface="col-0" ref={tree} className="lib-tree">
        {offered.map(({ on, id, name }) => {
          const twice = offered.some((one) => one.on !== on && one.name === name);
          return (
            <button
              key={`${on.id} ${id}`}
              className="btn btn--ghost"
              title={on.browse && shown(on.browse.name)}
              onClick={() => folder(on, id)}
            >
              {`Add ${name}${twice && on.browse ? ` from ${shown(on.browse.name)}` : ''} to Library`}
            </button>
          );
        })}
        {[...groups].map(([name, { entries: list, folders }]) => {
          const closed = collapsed.includes(name);
          if (sort === 'name') list.sort((a, b) => label(a.path).localeCompare(label(b.path)));
          if (sort === 'reverse') list.reverse();
          return (
            <div key={name}>
              <button
                className="lib-node"
                aria-expanded={!closed}
                onClick={() =>
                  fold(closed ? collapsed.filter((n) => n !== name) : [...collapsed, name])
                }
              >
                <Folder size={14} />
                <span className="lib-node-name">{shown(name)}</span>
              </button>
              {!closed && (
                <>
                  {folders.map(({ on, folder: f }) => (
                    <FolderRows
                      key={`${on.id} ${f.prefix}`}
                      on={on}
                      folder={f}
                      compared={compared && comparing}
                      compare={(file) => choose({ path: '', comparing: file })}
                      disconnect={() => ask({ on, prefix: f.prefix })}
                      locate={() =>
                        on.browse
                          ? locate({ on, prefix: f.prefix })
                          : act(() => on.calls.locate({ network: api.network, prefix: f.prefix }))
                      }
                      resolve={(path, choice) =>
                        act(() =>
                          on.calls.resolveFolder({
                            network: api.network,
                            prefix: f.prefix,
                            path,
                            choice,
                          }),
                        )
                      }
                    />
                  ))}
                  {list
                    .filter((e) => !conflicted.has(e.path))
                    .map((e) => (
                      <button
                        className="lib-node lib-leaf"
                        title={shown(e.path)}
                        key={e.path}
                        aria-current={!compared && e === entry ? 'true' : undefined}
                        onClick={() => pick(e.path)}
                      >
                        {e.kind === 'skill' ? <Book size={14} /> : <File size={14} />}
                        <span className="lib-node-name">{shown(label(e.path))}</span>
                      </button>
                    ))}
                </>
              )}
            </div>
          );
        })}
        {!groups.size && <State empty={entries.length ? 'No matches' : 'No files'} />}
      </DashPanel>
      {compared && comparing ? (
        <DashPanel surface="col-1" className="lib-reader">
          <div className="lib-back">
            <Icon name="Back" onClick={() => pick('')}>
              <ArrowLeft size={16} />
            </Icon>
          </div>
          <Compare
            key={JSON.stringify(comparing)}
            machine={nameOf(compared, dir)}
            calls={compared.calls}
            prefix={comparing.prefix}
            path={comparing.path}
          />
        </DashPanel>
      ) : entry ? (
        <div className="lib-reader">
          <div className="lib-back">
            <Icon name="Back" onClick={() => pick('')}>
              <ArrowLeft size={16} />
            </Icon>
          </div>
          <Item
            key={entry.path}
            entry={entry}
            open={open}
            startEdit={(entry, data) =>
              setDraft({
                entry,
                initial: 'text' in data ? data.text : '',
                upload: 'base64' in data,
              })
            }
            erase={erase}
          />
          <Access key={entry.oid} path={entry.path} />
        </div>
      ) : null}
      {disconnect && (
        <Dialog
          title={`Disconnect ${shown(disconnect.prefix)}?`}
          close={() => ask(undefined)}
          actions={
            <button
              className="btn btn--danger"
              onClick={() =>
                act(async () => {
                  const { on, prefix } = disconnect;
                  await on.calls.disconnect({ network: api.network, prefix });
                  ask(undefined);
                })
              }
            >
              Disconnect
            </button>
          }
        />
      )}
      {locating?.on.browse && (
        <PickFolder
          machine={locating.on.browse}
          close={() => locate(undefined)}
          choose={(root) =>
            act(async () => {
              const { on, prefix } = locating;
              await on.calls.locate({ network: api.network, prefix, root });
              // Another one may have been opened since.
              locate((now) => (now === locating ? undefined : now));
            })
          }
        />
      )}
      {draft && <Editor {...draft} close={() => setDraft(undefined)} open={open} />}
    </div>
  );
}
