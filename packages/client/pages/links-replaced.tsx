import type { NetworkResult } from '@conduit/protocol/network/result';
import type { LinksReplaced } from '@conduit/workspace/contracts/links-replaced';
import { parseAddress } from '@conduit/workspace/network/addresses';
import { Monitor, Paperclip } from 'lucide-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { ModalLayer } from '../components/modal-layer';
import { PersonMark } from '../components/person-mark';
import { IconCheck, IconClose, IconCopy } from '../icons';
import { displayHandle } from '../messages/display-handle';
import { useMovingRows } from '../motion/moving-rows';
import { useFocusTrap } from '../overlays/use-focus-trap';
import { problem } from './entry-page';
import { LINKS_STR as STR } from './links-replaced-strings';
import './links-replaced.css';

export interface LinksReplacedProps {
  notice: LinksReplaced;
  /** What to run on a machine to bring it back. Null for a system Conduit can't tell. */
  command(system: string | null): string | null;
  invite?(name: string): void;
  /** Only while signed out. */
  signIn?: () => void;
  /** One row, or null for the whole notice. */
  dismiss(id: string | null): Promise<NetworkResult<unknown>>;
  onClose(): void;
}

export function LinksReplacedDialog({
  notice,
  command,
  invite,
  signIn,
  dismiss,
  onClose,
}: LinksReplacedProps) {
  const dialog = useRef<HTMLDivElement>(null);
  const { restoreFocus } = useFocusTrap(dialog);
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    restoreFocus();
    onClose();
  }
  const rows = useRef<HTMLUListElement>(null);
  // Held here: an old machine's code is never written into the page.
  const ids = useRef(new WeakMap<Element, string>());
  const known = (id: string) => (row: HTMLLIElement | null) => {
    if (row) ids.current.set(row, id);
  };
  const removing = useMovingRows(
    rows,
    [...notice.machines, ...notice.people].map(({ id }) => id),
    (row) => ids.current.get(row) ?? null,
    false,
    '[data-row]',
  );
  async function drop(id: string | null) {
    if (id !== null) removing(id);
    setBusy(true);
    setError(null);
    const done = await dismiss(id);
    setBusy(false);
    if (!done.ok) setError(problem(done.error));
    else if (id === null) close();
  }
  const dismissRow = (id: string, name: string) =>
    !signIn && (
      <button
        type="button"
        className="iconbtn"
        disabled={busy}
        aria-label={STR.dismissOne(name)}
        title={STR.dismissOne(name)}
        onClick={() => void drop(id)}
      >
        <IconClose size={14} />
      </button>
    );
  const recipientLabel = (to: string) =>
    to
      .split(',')
      .map((recipient) => {
        const handle = recipient.trim();
        const address = parseAddress(handle);
        if (!address) return displayHandle(handle.split('@')[0]);
        const { machine } = address;
        const name =
          notice.people.find(({ id }) => id === `guest:${machine}`)?.name ??
          notice.machines.find(({ id }) => id === machine)?.name;
        return name && name !== machine && !name.startsWith('machine:')
          ? displayHandle(handle, null, null, name)
          : displayHandle(address.handle);
      })
      .join(', ');
  return (
    <ModalLayer pops onDismiss={close}>
      <div
        ref={dialog}
        className="modal modal--upgrade"
        role="dialog"
        aria-modal
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__head">
          <span id={titleId} className="modal__title">
            {STR.title}
          </span>
        </div>
        <div className="links-replaced__body">
          <p className="links-replaced__error" role="alert">
            {error}
          </p>
          <ul ref={rows} className="links-replaced__dismissable">
            {notice.machines.map(({ id, name, system }) => {
              const line = command(system);
              return (
                <li key={id} ref={known(id)} data-row>
                  <Monitor size={16} aria-hidden />
                  <bdi className="links-replaced__name">{name}</bdi>
                  {line && <CopyButton text={line} label={STR.copyCommand(name)} />}
                  {dismissRow(id, name)}
                </li>
              );
            })}
            {notice.people.map((person) => (
              <li key={person.id} ref={known(person.id)} data-row>
                <PersonMark person={person} decorative />
                <bdi className="links-replaced__name">{person.name}</bdi>
                {!signIn && invite && (
                  <button
                    type="button"
                    className="btn btn--sm"
                    aria-label={STR.inviteOne(person.name)}
                    onClick={() => invite(person.name)}
                  >
                    {STR.invite}
                  </button>
                )}
                {dismissRow(person.id, person.name)}
              </li>
            ))}
          </ul>
          <Lost title={STR.undelivered} rows={notice.undelivered}>
            {({ to, text, subject, attachmentNames }) => {
              const recipient = recipientLabel(to);
              return (
                <>
                  <div className="links-replaced__message">
                    <bdi title={recipient}>{recipient}</bdi>
                    {subject && <strong dir="auto">{subject}</strong>}
                    {text && <span className="links-replaced__text">{text}</span>}
                    {attachmentNames?.length ? (
                      <span dir="auto">
                        <Paperclip size={12} aria-hidden="true" /> {attachmentNames.join(', ')}
                      </span>
                    ) : null}
                  </div>
                  {text && <CopyButton text={text} label={STR.copyMessage(recipient)} />}
                </>
              );
            }}
          </Lost>
          <Lost title={STR.rules} rows={notice.rules}>
            {(rule) => <span className="links-replaced__text">{rule}</span>}
          </Lost>
          <Lost title={STR.unreadable} rows={notice.unreadable}>
            {(file) => <span className="links-replaced__text">{file}</span>}
          </Lost>
        </div>
        <div className="modal__foot modal__foot--end">
          <div className="modal__actions">
            <button type="button" className="btn" autoFocus={!signIn} onClick={close}>
              {STR.later}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              autoFocus={!!signIn}
              onClick={signIn ?? (() => void drop(null))}
            >
              {signIn ? STR.signIn : STR.dismiss}
            </button>
          </div>
        </div>
      </div>
    </ModalLayer>
  );
}

function Lost<T>({
  title,
  rows,
  children,
}: {
  title: string;
  rows: readonly T[];
  children(row: T): ReactNode;
}) {
  if (!rows.length) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows have no id and never move
          <li key={i}>{children(row)}</li>
        ))}
      </ul>
    </>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const name = copied ? STR.copied : label;
  return (
    <button
      type="button"
      className="iconbtn"
      aria-label={name}
      title={name}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false),
        )
      }
    >
      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
    </button>
  );
}
