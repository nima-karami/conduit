import { Check, ChevronRight, KeyRound as IconKeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { NamedPath } from '../../components/named-path';
import { SelectField } from '../../components/select-field';
import type { Open } from './changes';
import { Author, Dialog, Icon, Person, State, useLibrary, useLoad, when } from './common';
import { type FilePair, label, pair } from './data';
import type { LibraryMachine } from './machine';
import { wordsOf } from './refusal';
import { Diff } from './review';
import { shown } from './shown';

type Comparison = { left: number; right: number; title: string };
export function History({ compare, open }: { compare(v: Comparison): void; open: Open }) {
  const { api, head, query, filter, sort, canEdit, run } = useLibrary();
  const { data, error } = useLoad(api.network, api.history);
  if (!data) return <State error={error} />;
  const rows = data
    .filter(
      (v) =>
        (!filter.length ||
          filter.includes(
            { agent: 'Agents', person: 'People', folder: 'Folders' }[v.author.kind],
          )) &&
        v.note.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === 'name' ? a.note.localeCompare(b.note) : sort === 'reverse' ? a.n - b.n : b.n - a.n,
    );
  return (
    <div className="lib-list">
      {rows.map((v) => (
        <div key={v.n} className="lib-row">
          <span className="lib-muted lib-number">{v.n}</span>
          <button
            className="lib-link lib-grow"
            onClick={() => compare({ left: v.parent, right: v.n, title: v.note || 'History' })}
          >
            {shown(v.note) || v.n} {v.n === head?.n && <Check size={14} className="lib-ok" />}
          </button>
          {v.author.kind !== 'person' || v.author.id !== v.approvedBy ? (
            <Author actor={v.author} />
          ) : null}
          <Person id={v.approvedBy} />
          <span className="lib-date" title={new Date(v.at).toLocaleString()}>
            {when(v.at)}
          </span>
          <span className="lib-restore">
            {v.n !== head?.n && canEdit && (
              <button
                className="lib-link"
                onClick={() => run(async () => open(await api.restore(v.n, [])))}
              >
                Restore
              </button>
            )}
          </span>
        </div>
      ))}
      {!rows.length && <State empty="No versions" />}
    </div>
  );
}
/** A connected folder's file that differs from the Library's, on the machine that has the folder. */
type FolderFile = { machine: string; calls: LibraryMachine; prefix: string; path: string };
const withheld = {
  too_large: 'Files can be up to 1 MB.',
  secret: 'It holds a password or key.',
  excluded: 'This file is excluded.',
};
async function folderPairs(network: string, { calls, prefix, path }: FolderFile) {
  const sides = await calls.folderCompare({ network, prefix, path }).catch((e) => {
    throw Error(wordsOf(e));
  });
  if ('withheld' in sides) throw Error(withheld[sides.withheld]);
  const { mine, library } = sides;
  const change: FilePair = {
    path: `${prefix}/${path}`,
    action: !mine ? 'Add' : !library ? 'Delete' : 'Edit',
    ...pair(mine ?? { text: '' }, library ?? { text: '' }),
  };
  return [change];
}
export function Compare(
  props: (Comparison & { update(v: Comparison): void; erase(path: string): void }) | FolderFile,
) {
  const { api, owner } = useLibrary();
  const folder = 'calls' in props ? props : undefined;
  const between = 'calls' in props ? undefined : props;
  const versions = useLoad(api.network, api.history);
  const { data, error } = useLoad(
    JSON.stringify([
      api.network,
      between?.left,
      between?.right,
      folder?.machine,
      folder?.prefix,
      folder?.path,
    ]),
    () =>
      'calls' in props ? folderPairs(api.network, props) : api.compare(props.left, props.right),
  );
  const options =
    versions.data?.map((v) => ({ value: String(v.n), label: `${v.n} · ${when(v.at)}` })) ?? [];
  return (
    <div className="lib-list">
      <div className="lib-line">
        {between ? (
          <>
            <SelectField
              ariaLabel="Earlier version"
              options={[...options, { value: '0', label: '0' }]}
              value={String(between.left)}
              onChange={(n) =>
                between.update({ title: between.title, left: Number(n), right: between.right })
              }
            />
            <ChevronRight size={14} />
            <SelectField
              ariaLabel="Later version"
              options={options}
              value={String(between.right)}
              onChange={(n) =>
                between.update({ title: between.title, left: between.left, right: Number(n) })
              }
            />
          </>
        ) : (
          <>
            {folder?.machine}
            <ChevronRight size={14} />
            Library
          </>
        )}
      </div>
      {!data ? (
        <State error={error} />
      ) : data.length ? (
        data.map((file) => (
          <div key={file.path}>
            <Diff pair={file} />
            {owner && between && (
              <Icon
                name={`Erase ${shown(file.path)} from history`}
                onClick={() => between.erase(file.path)}
              >
                <Trash2 size={14} />
              </Icon>
            )}
          </div>
        ))
      ) : (
        <State empty="No differences" />
      )}
    </div>
  );
}
export function Erase({
  path,
  initial,
  close,
  done,
}: {
  path: string;
  initial?: string[];
  close(): void;
  done(): void;
}) {
  const { api, entries, run, busy, owner } = useLibrary();
  const [file, pick] = useState(path);
  const [excluded, omit] = useState<string[]>();
  const { data, error } = useLoad(owner ? file : '', async () =>
    owner && file ? api.eraseOptions(file) : undefined,
  );
  const offered = data ? [...data.recommended, ...data.sameContent] : [];
  const skipped = excluded ?? offered.filter((p) => !(initial ?? data?.paths ?? []).includes(p));
  const selected = offered.filter((p) => !skipped.includes(p));
  const checkbox = (p: string) => (
    <label key={p}>
      <input
        type="checkbox"
        disabled={busy}
        checked={selected.includes(p)}
        onChange={(e) => omit(e.target.checked ? skipped.filter((x) => x !== p) : [...skipped, p])}
      />
      <NamedPath path={shown(p)} name={shown(label(p))} />
    </label>
  );
  if (!owner) return null;
  if (!file)
    return (
      <Dialog title="Erase from history" close={close}>
        {entries.map((e) => (
          <button key={e.path} className="lib-link" onClick={() => pick(e.path)}>
            <NamedPath path={shown(e.path)} name={shown(label(e.path))} />
          </button>
        ))}
      </Dialog>
    );
  return (
    <Dialog
      title={`Erase ${shown(label(file))} from history?`}
      close={close}
      actions={
        <button
          className="btn btn--danger"
          disabled={busy || !data?.recommended.some((p) => selected.includes(p))}
          onClick={() =>
            run(async () => {
              if (data) {
                await api.erase(file, selected, data);
                done();
              }
            })
          }
        >
          <IconKeyRound size={14} />
          Erase
        </button>
      }
    >
      <span className="lib-muted">
        It is removed from every version and can’t be restored. If it held a password or key,
        replace that too.
      </span>
      {!data ? (
        <State error={error} />
      ) : (
        <>
          {data.recommended.map(checkbox)}
          {data.sameContent.length > 0 && (
            <>
              <strong>Other files with matching content</strong>
              <span className="lib-muted">
                These may include pending changes. Select a file only if you want to erase all its
                versions too.
              </span>
              {data.sameContent.map(checkbox)}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
