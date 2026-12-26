import { HardDrive, House, Server } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconClock } from '../icons';
import { FOLDER_STR } from './folder-browser-strings';
import { crumbsOf, folderName, rootLabel } from './folder-crumbs';

export function FolderPlaces({
  recent,
  at,
  onOpen,
}: {
  recent: readonly string[];
  at: { path: string; home: string; roots: readonly string[] } | null;
  onOpen: (path: string) => void;
}) {
  const base = at && crumbsOf(at)[0].path;
  const place = (path: string, label: string, icon: ReactNode, short?: string) => (
    <li key={path}>
      <button
        type="button"
        className="fb-place"
        aria-label={label}
        aria-current={path === base ? 'location' : undefined}
        title={path}
        onClick={() => onOpen(path)}
      >
        {icon}
        <span className={short ? 'fb-place__name fb-place__name--long' : 'fb-place__name'}>
          {label}
        </span>
        {short && <span className="fb-place__name fb-place__name--short">{short}</span>}
      </button>
    </li>
  );
  return (
    <nav className="fb-places" aria-label={FOLDER_STR.places}>
      {recent.length > 0 && (
        <ul className="fb-places__group" aria-label={FOLDER_STR.recent}>
          {recent.map((path) => place(path, folderName(path), <IconClock size={15} />))}
        </ul>
      )}
      {at && (
        <ul className="fb-places__group">
          {place(at.home, FOLDER_STR.home, <House size={15} aria-hidden />)}
          {at.roots.map((root) =>
            place(
              root,
              rootLabel(root, at.roots),
              at.roots.length === 1 ? (
                <Server size={15} aria-hidden />
              ) : (
                <HardDrive size={15} aria-hidden />
              ),
              at.roots.length === 1 ? FOLDER_STR.machineShort : undefined,
            ),
          )}
        </ul>
      )}
    </nav>
  );
}
