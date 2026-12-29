import type { Directory } from '@conduit/protocol/network/directory';
import type { Actor } from '@conduit/protocol/network/library';
import { Bot, SquareTerminal, X } from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { ModalLayer } from '../../components/modal-layer';
import { PersonMark } from '../../components/person-mark';
import { Waiting } from '../../loading/loading';
import type { client, Loaded } from './data';
import type { FolderMachine } from './folder-machines';
import type { LibraryMachine, LocalStatus } from './machine';
import { shutOut } from './refusal';
import { shown } from './shown';
export type Client = ReturnType<typeof client>;
export type Model = Loaded & {
  api: Client;
  dir: Directory;
  machine?: LibraryMachine;
  local?: LocalStatus;
  /** This computer first, if it has folders of its own. */
  machines: readonly FolderMachine[];
  owner: boolean;
  canApprove: boolean;
  canEdit: boolean;
  canShare: boolean;
  query: string;
  filter: string[];
  sort: string;
  busy: boolean;
  error: string;
  dismiss(): void;
  /** A dialog that is open shows the error itself: its Tab key never leaves it. */
  dialogs(change: 1 | -1): void;
  /** The change whose review was left, until its row has the focus again. */
  left: { current: string | undefined };
  version: string;
  refresh(): void;
  /**
   * `wanted` turns false once the person left what the job was for. Call what it returns when they leave before
   * the answer comes: this job then changes nothing here any more.
   */
  run(job: (wanted: () => boolean) => Promise<unknown>): () => void;
};
export const LibraryContext = createContext<Model | null>(null);
export function useLibrary() {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw Error('Library unavailable.');
  return ctx;
}
export function useLoad<T>(key: string, fetch: () => Promise<T>, refresh?: string) {
  const model = useContext(LibraryContext);
  const version = refresh ?? model?.version;
  const ref = useRef(fetch);
  ref.current = fetch;
  const [result, set] = useState<{
    key: string;
    version?: string;
    data?: T;
    error?: string;
    /** This person may not see it (any more). */
    lost?: boolean;
  }>();
  useEffect(() => {
    let live = true;
    ref.current().then(
      (data) => {
        if (live) set({ key, version, data });
      },
      (e) => {
        if (live)
          set((previous) => ({
            key,
            version,
            error: e.message,
            lost: shutOut(e),
            data: previous?.key === key && !shutOut(e) ? previous.data : undefined,
          }));
      },
    );
    return () => {
      live = false;
    };
  }, [key, version]);
  return result?.key === key ? result : { key };
}
export function State({ error, empty }: { error?: string; empty?: string }) {
  if (error === undefined && empty === undefined)
    return <Waiting kind="rows" label="Loading…" room={240} />;
  return (
    <div className="lib-state" role={error ? 'alert' : 'status'}>
      {error ?? empty}
    </div>
  );
}
export function Icon({
  name,
  children,
  onClick,
  disabled,
}: {
  name: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="iconbtn"
      disabled={disabled}
      aria-label={name}
      title={name}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
export function Dialog({
  title,
  close,
  children,
  actions,
  wide = false,
  cancel = 'Cancel',
}: {
  title: string;
  close: () => void;
  children?: ReactNode;
  actions?: ReactNode;
  wide?: boolean;
  cancel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const model = useContext(LibraryContext);
  const dialogs = model?.dialogs;
  useEffect(() => {
    dialogs?.(1);
    return () => dialogs?.(-1);
  }, [dialogs]);
  useEffect(() => {
    const previous = document.activeElement;
    const el = ref.current;
    el?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);
  return (
    <ModalLayer pops onDismiss={close}>
      <div
        role="dialog"
        ref={ref}
        tabIndex={-1}
        aria-label={title}
        aria-modal="true"
        className="modal lib-dialog"
        style={{ width: wide ? 640 : 480 }}
        onKeyDown={(e) => {
          if (e.key !== 'Tab') return;
          const nodes = [
            ...e.currentTarget.querySelectorAll<HTMLElement>(
              'input,button:not(:disabled),textarea,[tabindex="0"]',
            ),
          ];
          if (
            e.shiftKey &&
            (document.activeElement === nodes[0] || document.activeElement === ref.current)
          ) {
            e.preventDefault();
            nodes.at(-1)?.focus();
          } else if (!e.shiftKey && document.activeElement === nodes.at(-1)) {
            e.preventDefault();
            nodes[0]?.focus();
          }
        }}
      >
        <div className="modal__head">
          <div className="modal__title">{title}</div>
        </div>
        {children && <div className="modal__body lib-dialog-body">{children}</div>}
        {model?.error && <ErrorMessage message={model.error} close={model.dismiss} />}
        <div className="modal__foot lib-dialog-foot">
          <span />
          <div className="modal__actions">
            <button className="btn" onClick={close}>
              {cancel}
            </button>
            {/* Every one of them needs the Cloud, and what was typed stays for when it is back. */}
            {model?.savedAt === undefined && actions}
          </div>
        </div>
      </div>
    </ModalLayer>
  );
}
export function Person({ id }: { id: string }) {
  const { dir } = useLibrary();
  const person = dir.people.find((p) => p.id === id);
  return <PersonMark person={{ id, name: shown(person?.name ?? 'Former member') }} />;
}
export const authorName = (dir: Directory, actor: Actor) => shown(nameOf(dir, actor));
function nameOf(dir: Directory, actor: Actor) {
  if (actor.kind === 'agent')
    return (
      dir.sessions.find((s) => s.machine === actor.machine && s.session === actor.session)?.title ??
      actor.session
    );
  if (actor.kind === 'folder')
    return dir.machines.find((m) => m.id === actor.machine)?.name ?? 'Folder';
  return dir.people.find((p) => p.id === actor.id)?.name ?? 'Former member';
}
export function Author({ actor }: { actor: Actor }) {
  const { dir } = useLibrary();
  if (actor.kind === 'person') return <Person id={actor.id} />;
  const name = authorName(dir, actor);
  const Glyph = actor.kind === 'agent' ? SquareTerminal : Bot;
  return (
    <span aria-label={name} title={name} role="img">
      <Glyph size={18} />
    </span>
  );
}
export function when(at: number) {
  const now = new Date(),
    date = new Date(at),
    mins = Math.floor((now.getTime() - at) / 60000);
  if (mins < 1) return 'Now';
  if (mins < 60) return `${mins} min`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  });
}
export function ErrorMessage({ message, close }: { message: string; close(): void }) {
  return (
    <div className="lib-error" role="alert">
      {message}
      <Icon name="Dismiss" onClick={close}>
        <X size={14} />
      </Icon>
    </div>
  );
}
