import type { FolderCalls, FolderEntry } from '@conduit/protocol/network/folders';
import { ChevronLeft, Eye, FolderPlus } from 'lucide-react';
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { isDesktop, personAsks } from '../bridge';
import { IconSearch, IconWarning } from '../icons';
import { Waiting } from '../loading/loading';
import { MachineMark } from '../machines/machine-mark';
import './folder-browser.css';
import { FOLDER_STR } from './folder-browser-strings';
import { type FieldKind, FolderField, FolderPath } from './folder-path';
import { FolderPlaces } from './folder-places';
import { FolderRows } from './folder-rows';
import { useFolderListing } from './use-folder-listing';
import { useFolderSearch } from './use-folder-search';

const FIND_PAUSE_MS = 800;
const PAGE_ROWS = 10;

export interface BrowsedMachine {
  id: string;
  name: string;
  /** Conduit Lite runs without a screen, so it is drawn as a server. */
  form: 'full' | 'lite';
  online: boolean;
}
export interface FolderBrowserProps {
  /** One stable object per machine. Give the browser a `key` per machine, so another one starts at its own folder. */
  calls: FolderCalls;
  machine: BrowsedMachine;
  hidden: boolean;
  /** A choice can't be taken yet. */
  busy?: boolean;
  onHiddenChange(hidden: boolean): void;
  onChoose(path: string): void;
  onBack(): void;
}

export function FolderBrowser({
  calls,
  machine,
  hidden,
  busy = false,
  onHiddenChange,
  onChoose,
  onBack,
}: FolderBrowserProps) {
  // Opening the browser is the person asking that machine. Ahead of the listing's first read of it.
  useEffect(() => personAsks(machine.id), [machine.id]);
  const browsing = useFolderListing(calls, hidden, machine.online);
  const { listing, offline, notice, loading, open, restart, refuse, want, wentOffline } = browsing;
  const [field, setField] = useState<{ kind: FieldKind; value: string } | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const found = useRef({ text: '', at: 0 });
  const titleId = useId();
  const listId = useId();

  const searching = field?.kind === 'search' ? field.value : null;
  const search = useFolderSearch(calls, listing?.path ?? null, searching, hidden, (error) => {
    if (error === 'offline') wentOffline();
    else setSearchFailed(true);
  });
  const { matches } = search;
  /** The folder's own list would pass for the answer. */
  const waiting = search.searching && matches === null;
  const sent = matches?.entries ?? (waiting ? undefined : listing?.entries);
  const { details } = browsing;
  /** Most folders are listed unopened: the details say which of those are shut. */
  const entries = useMemo(
    () =>
      (sent ?? []).map((entry) => {
        const access = details.get(entry.path)?.access;
        return entry.access === 'ok' && access && access !== 'ok' ? { ...entry, access } : entry;
      }),
    [sent, details],
  );
  const chosen =
    entries.find((entry) => entry.path === selected && entry.access === 'ok')?.path ??
    listing?.path;

  const focusList = () => listRef.current?.focus();
  useLayoutEffect(() => listRef.current?.focus(), []);

  const point = (entry: FolderEntry | undefined) => {
    if (!entry) return;
    setCursor(entry.path);
    setSelected(entry.access === 'ok' ? entry.path : null);
  };
  const closeField = () => {
    setField(null);
    setSearchFailed(false);
    setCursor(null);
    setSelected(null);
    focusList();
  };
  /** What was typed while the reply was on its way stays. */
  const leaveField = (left: typeof field) => setField((now) => (now === left ? null : now));
  const go = async (path: string, from: string | null = null) => {
    focusList();
    if (!(await open(path))) return;
    leaveField(field);
    // Coming up, the keyboard carries on from the folder just left, without choosing it.
    setCursor(from);
    setSelected(null);
  };
  const openEntry = (entry: FolderEntry) => {
    if (entry.access !== 'ok') {
      point(entry);
      refuse(entry);
      return;
    }
    void go(entry.path);
  };
  const goUp = () => {
    if (listing?.parent) void go(listing.parent, listing.path);
    else focusList();
  };
  const edit = (kind: FieldKind, value = '') => {
    setSearchFailed(false);
    setField({ kind, value });
  };
  const toggleField = (kind: FieldKind) => {
    if (field?.kind === kind) closeField();
    else if (listing && !offline) edit(kind);
  };

  const enterField = async () => {
    if (!field) return;
    const value = field.value.trim();
    if (field.kind === 'path') {
      if (value && (await open(value))) closeField();
      return;
    }
    if (!listing) return;
    if (field.kind === 'search') {
      const entry = entries.find((one) => one.path === cursor);
      if (entry) openEntry(entry);
      return;
    }
    if (value === '') return;
    const made = await browsing.create(value);
    if (!made) return;
    closeField();
    point(made);
  };

  const move = (to: (at: number) => number) => {
    const at = entries.findIndex((entry) => entry.path === cursor);
    const next = selected === null && at >= 0 && entries[at].access === 'ok' ? at : to(at);
    point(entries[Math.max(0, Math.min(next, entries.length - 1))]);
  };
  const find = (key: string) => {
    const now = Date.now();
    const text = now - found.current.at > FIND_PAUSE_MS ? key : found.current.text + key;
    found.current = { text, at: now };
    const wanted = text.toLocaleLowerCase();
    point(entries.find((entry) => entry.name.toLocaleLowerCase().startsWith(wanted)));
  };

  // On the whole browser, not the list: a click on any part of it must leave the keys working.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target = event.target as HTMLElement;
    const typing = target instanceof HTMLInputElement;
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (isDesktop && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
      take();
      if (listing || !offline) edit('path', listing?.path ?? '');
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (
      typing &&
      !(field?.kind === 'search' && /^(Arrow(Up|Down)|Page(Up|Down))$/u.test(event.key))
    )
      return;
    switch (event.key) {
      case 'ArrowDown':
        take();
        move((at) => at + 1);
        return;
      case 'ArrowUp':
        take();
        move((at) => (at < 0 ? entries.length - 1 : at - 1));
        return;
      case 'PageDown':
        take();
        move((at) => at + PAGE_ROWS);
        return;
      case 'PageUp':
        take();
        move((at) => at - PAGE_ROWS);
        return;
      case 'Home':
        take();
        point(entries[0]);
        return;
      case 'End':
        take();
        point(entries.at(-1));
        return;
      case 'ArrowLeft':
      case 'Backspace':
        take();
        goUp();
        return;
      case 'Enter':
      case 'ArrowRight': {
        // A focused button keeps its own Enter.
        if (event.key === 'Enter' && target.closest('button')) return;
        take();
        const entry = entries.find((one) => one.path === cursor);
        if (entry) openEntry(entry);
        return;
      }
    }
    if (event.key.length !== 1 || (event.key === ' ' && target.closest('button'))) return;
    take();
    if ((listing || !offline) && (event.key === '/' || event.key === '~')) edit('path', event.key);
    else find(event.key);
  };

  const message = offline
    ? FOLDER_STR.failure.offline(machine.name)
    : searchFailed
      ? FOLDER_STR.searchFailed
      : notice && FOLDER_STR.failure[notice.failure](machine.name, notice.folder);
  const again = offline || searchFailed ? undefined : notice?.again;
  const empty =
    listing && !waiting && entries.length === 0
      ? matches
        ? FOLDER_STR.noMatch
        : FOLDER_STR.empty
      : null;
  const cut = matches
    ? matches.truncated && FOLDER_STR.searchCut(matches.entries.length)
    : listing?.truncated && FOLDER_STR.listCut(listing.entries.length);
  const onVisible = useCallback(
    (paths: readonly string[]) => {
      if (!offline) want(paths);
    },
    [offline, want],
  );
  const markKeyFocus = (e: SyntheticEvent<HTMLDivElement>) => {
    const inside = e.target !== e.currentTarget && (e.target as Element).matches(':focus-visible');
    e.currentTarget.toggleAttribute('data-keys', inside);
  };

  return (
    <div
      className={`fb${offline ? ' fb--offline' : ''}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // The quiet tools show for keyboard focus. Not `:has()` (has-cost.test.ts).
      onFocus={markKeyFocus}
      onKeyUp={markKeyFocus}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.removeAttribute('data-keys');
      }}
    >
      <div className="fb__head">
        <button
          type="button"
          className="iconbtn"
          aria-label={FOLDER_STR.back}
          title={FOLDER_STR.back}
          onClick={onBack}
        >
          <ChevronLeft size={15} aria-hidden />
        </button>
        <h2 id={titleId} className="fb__title">
          {FOLDER_STR.title}
        </h2>
      </div>
      <span className="fb__machine">
        <MachineMark machine={machine.id} form={machine.form} size={15} />
        {machine.name}
      </span>
      <FolderPlaces recent={browsing.recent} at={listing} onOpen={(path) => void go(path)} />
      {field ? (
        <FolderField
          kind={field.kind}
          value={field.value}
          onChange={(value) => {
            setSearchFailed(false);
            setField({ kind: field.kind, value });
            if (field.kind === 'search') {
              setCursor(null);
              setSelected(null);
            }
          }}
          onEnter={() => void enterField()}
          onClose={closeField}
        />
      ) : (
        <FolderPath
          at={listing}
          onOpen={(path) => void go(path)}
          onUp={goUp}
          onEdit={() => listing && edit('path', listing.path)}
        />
      )}
      <div className="fb__actions">
        <button
          type="button"
          className="iconbtn"
          aria-label={field?.kind === 'search' ? FOLDER_STR.searchClose : FOLDER_STR.search}
          title={field?.kind === 'search' ? FOLDER_STR.searchClose : FOLDER_STR.search}
          aria-expanded={field?.kind === 'search'}
          aria-disabled={offline || !listing}
          onClick={() => toggleField('search')}
        >
          <IconSearch size={15} />
        </button>
        <button
          type="button"
          className="iconbtn"
          aria-label={FOLDER_STR.newFolder}
          title={FOLDER_STR.newFolder}
          aria-expanded={field?.kind === 'create'}
          aria-disabled={offline || !listing}
          onClick={() => toggleField('create')}
        >
          <FolderPlus size={15} aria-hidden />
        </button>
        <button
          type="button"
          className="iconbtn fb__hidden"
          aria-label={FOLDER_STR.showHidden}
          title={FOLDER_STR.showHidden}
          aria-pressed={hidden}
          onClick={() => onHiddenChange(!hidden)}
        >
          <Eye size={15} aria-hidden />
        </button>
      </div>
      <div className="fb__main" aria-busy={loading || search.searching}>
        {message && (
          <div className="fb-notice">
            <IconWarning size={15} />
            <span className="fb-notice__text">{message}</span>
            {again !== undefined && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  personAsks(machine.id);
                  if (again !== null) return void go(again);
                  focusList();
                  void restart();
                }}
              >
                {FOLDER_STR.tryAgain}
              </button>
            )}
          </div>
        )}
        <div className="fb__rows">
          <FolderRows
            listRef={listRef}
            id={listId}
            entries={entries}
            cursor={cursor}
            selected={selected}
            details={browsing.details}
            located={matches !== null}
            listKey={matches ? `search:${searching}` : (listing?.path ?? '')}
            busy={loading || search.searching}
            onSelect={point}
            onOpen={openEntry}
            onVisible={onVisible}
          />
          {(waiting || !listing) && !offline && (
            // Hidden from readers: the status line below says it.
            <div className="fb__wait" aria-hidden>
              <Waiting kind="folders" label={FOLDER_STR.loading} />
            </div>
          )}
          {empty && <p className="fb__empty">{empty}</p>}
        </div>
        {cut && <p className="fb__cut">{cut}</p>}
      </div>
      <div className="fb__foot">
        <span className="fb__chosen path-ltrunc" title={chosen}>
          {chosen && `\u200e${chosen}\u200e`}
        </span>
        <button type="button" className="btn fb__cancel" onClick={onBack}>
          {FOLDER_STR.cancel}
        </button>
        <button
          type="button"
          className="btn btn--primary fb__choose"
          disabled={offline || !chosen}
          aria-disabled={busy || undefined}
          onClick={() => chosen && !busy && onChoose(chosen)}
        >
          {FOLDER_STR.choose}
        </button>
      </div>
      <span className="sr-only" role="status">
        {message ?? (listing && !waiting ? empty : FOLDER_STR.loading)}
      </span>
    </div>
  );
}
