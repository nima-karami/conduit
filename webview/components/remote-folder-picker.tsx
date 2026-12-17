import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import type { AgentOpResult } from '../../src/contracts/link-protocol';
import { useOverlayEntry } from '../use-overlay-entry';

export type RemoteFolderListing = Extract<AgentOpResult, { op: 'folders' }>;

export function RemoteFolderPicker({
  list,
  onPick,
  onClose,
}: {
  list: (path: string | null) => Promise<Omit<RemoteFolderListing, 'op'> | null>;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [target, setTarget] = useState<{ path: string | null }>({ path: null });
  const [listing, setListing] = useState<Omit<RemoteFolderListing, 'op'> | null>(null);
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(-1);
  const [path, setPath] = useState('');
  const id = useId();
  const listRef = useRef<HTMLDivElement>(null);
  useOverlayEntry('popover', onClose);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setIndex(-1);
    void list(target.path)
      .catch(() => null)
      .then((value) => {
        if (!active) return;
        setListing(value);
        setPath(value?.path ?? target.path ?? '');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [list, target]);

  useEffect(() => {
    if (!loading) listRef.current?.focus();
  }, [loading]);

  const open = (folder: string | null) => setTarget({ path: folder });
  const current = listing?.path;
  const separator = current && /^[A-Za-z]:|^\\\\/.test(current) ? '\\' : '/';
  const folders =
    listing?.names.map((name) => ({
      name,
      path: `${current?.replace(/[\\/]+$/u, '')}${separator}${name}`,
    })) ?? [];
  const options = listing?.parent
    ? [{ name: 'Parent folder', path: listing.parent }, ...folders]
    : folders;

  useEffect(() => {
    if (index >= 0)
      document.getElementById(`${id}-${index}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [id, index]);

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'Escape':
        event.stopPropagation();
        onClose();
        break;
      case 'ArrowDown':
        event.preventDefault();
        setIndex((i) => Math.min(i + 1, options.length - 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
        break;
      case 'Enter':
        event.preventDefault();
        if (options[index]) open(options[index].path);
        break;
      case 'Backspace':
        event.preventDefault();
        if (listing?.parent) open(listing.parent);
        break;
    }
  };

  return (
    <div className="ns-remote-folders">
      <form
        className="ns-remote-folders__path"
        onSubmit={(event) => {
          event.preventDefault();
          if (path.trim()) open(path.trim());
        }}
      >
        <input
          aria-label="Remote folder path"
          disabled={loading}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        <button type="submit" className="btn" disabled={loading || !path.trim()}>
          Go
        </button>
      </form>
      {loading ? (
        <div className="ns-remote-folders__state" role="status">
          Loading folders…
        </div>
      ) : (
        <>
          {!listing && (
            <div className="ns-remote-folders__state" role="alert">
              Folder not found or unavailable.
            </div>
          )}
          <div
            ref={listRef}
            role="listbox"
            tabIndex={0}
            aria-label="Remote folders"
            aria-activedescendant={options[index] && `${id}-${index}`}
            onKeyDown={onKey}
          >
            {options.map((option, i) => (
              <button
                type="button"
                key={option.path}
                id={`${id}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === index}
                onClick={() => open(option.path)}
              >
                {option.name}
              </button>
            ))}
          </div>
          {listing?.truncated && (
            <div className="ns-remote-folders__state">
              More folders are available. Enter a path to open one.
            </div>
          )}
        </>
      )}
      <div className="ns-remote-folders__actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel browsing
        </button>
        <button
          type="button"
          className="btn"
          disabled={loading || !listing}
          onClick={() => listing && onPick(listing.path)}
        >
          Use this folder
        </button>
      </div>
    </div>
  );
}
