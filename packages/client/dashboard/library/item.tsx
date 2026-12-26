import type { FileChange } from '@conduit/protocol/network/library';
import { safeLibraryPath } from '@conduit/protocol/network/library-policy';
import { Clock, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { DashPanel } from '../../shell/dashboard-panel';
import type { Open } from './changes';
import { Dialog, Icon, State, useLibrary, useLoad } from './common';
import { covers, type Entry, label } from './data';
import { shown } from './shown';
import { useProposal } from './use-proposal';

export function Item({
  entry,
  startEdit,
  open,
  erase,
}: {
  entry: Entry;
  open: Open;
  startEdit(entry: Entry, content: { text: string } | { base64: string }): void;
  erase(path: string): void;
}) {
  const { api, head, canEdit, owner, dir, collections } = useLibrary();
  const [action, choose] = useState<Action>();
  const [info, show] = useState(false);
  const { path } = entry;
  const { data, error } = useLoad(entry.oid, () => api.file(head?.n ?? 0, path));
  const editable =
    owner ||
    (canEdit &&
      collections.some(
        (c) =>
          covers(c, path) && c.people.some((p) => p.id === dir.me && p.level === 'read-propose'),
      ));
  return (
    <DashPanel as="article" surface="col-1" shows={entry.path} className="lib-item">
      <div className="lib-row">
        <strong className="lib-grow">{shown(label(path))}</strong>
        <Icon name="File details" onClick={() => show(!info)}>
          <Clock size={14} />
        </Icon>
        {editable && data && (
          <Icon name="Edit" onClick={() => startEdit(entry, data)}>
            <Pencil size={14} />
          </Icon>
        )}
      </div>
      {info && (
        <div className="lib-line">
          {shown(path)} · {entry.size.toLocaleString()} bytes
          {editable &&
            actions.map((a) => (
              <button className="btn btn--ghost" key={a} onClick={() => choose(a)}>
                {a}
              </button>
            ))}
          {owner && (
            <Icon name="Erase from history" onClick={() => erase(path)}>
              <Trash2 size={14} />
            </Icon>
          )}
        </div>
      )}
      {action && (
        <FileDraft action={action} entry={entry} open={open} close={() => choose(undefined)} />
      )}
      {!data ? (
        <State error={error} />
      ) : 'text' in data ? (
        <div className="lib-prose">
          {Array.from(body(data.text).matchAll(/[\s\S]+?(?=\r?\n\r?\n|$)/g)).map((match) => {
            const p = match[0].replace(/^\r?\n\r?\n/, '');
            const heading = /^#{1,6} (.+?)(?:\r?\n|$)/.exec(p);
            return (
              <p key={match.index}>
                {heading ? (
                  <>
                    <strong>{heading[1]}</strong>
                    {'\n'}
                    {p.slice(heading[0].length)}
                  </>
                ) : (
                  p
                )}
              </p>
            );
          })}
        </div>
      ) : (
        <a
          download={shown(label(path))}
          href={`data:application/octet-stream;base64,${data.base64}`}
        >
          Download
        </a>
      )}
    </DashPanel>
  );
}

// Front matter describes the file to agents; a reader gets what comes after it.
const body = (text: string) => shown(text.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n)*/, ''), true);

const actions = ['Rename', 'Move', 'Delete'] as const;
type Action = (typeof actions)[number];

function FileDraft({
  entry,
  action,
  close,
  open,
}: {
  entry: Entry;
  action: Action;
  close(): void;
  open: Open;
}) {
  const { head, busy, run, entries } = useLibrary();
  const [original] = useState(() => ({
    path: entry.path,
    previous: entry.oid,
    base: head?.n ?? 0,
  }));
  const { path, previous, base } = original;
  const { propose, note } = useProposal(open, close);
  const name = path.slice(path.lastIndexOf('/') + 1);
  const folder = path.slice(0, path.length - name.length);
  const [value, setValue] = useState(action === 'Rename' ? name : folder.slice(0, -1));
  const [reason, setReason] = useState('');
  const to = action === 'Rename' ? folder + value : value ? value + '/' + name : name;
  const invalid =
    action !== 'Delete' &&
    (!safeLibraryPath(to) ||
      entries.some((e) => e.path === to) ||
      (action === 'Rename' && value.includes('/')));
  const submit = () =>
    run(async () => {
      const change: FileChange =
        action === 'Delete'
          ? { kind: 'delete', path, previous }
          : { kind: 'rename', from: path, to, previous };
      await propose(base, [change], reason);
    });
  return (
    <Dialog
      title={`${action} ${shown(name)}`}
      close={close}
      actions={
        <button className="btn btn--primary" disabled={busy || invalid} onClick={submit}>
          Propose
        </button>
      }
    >
      <code>{shown(path)}</code>
      {action === 'Delete' ? (
        <span>This file will be deleted when the change is approved.</span>
      ) : (
        <>
          <label>
            {action === 'Rename' ? 'New name' : 'Destination folder (leave blank for Library root)'}
            <input
              className="modal__input"
              aria-label="Destination"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          {to !== path && <span>{invalid ? 'Choose an unused, valid path.' : shown(to)}</span>}
        </>
      )}
      <input
        className="modal__input"
        aria-label="Reason"
        placeholder="Reason"
        maxLength={2000}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {note && <span role="status">{note}</span>}
    </Dialog>
  );
}
