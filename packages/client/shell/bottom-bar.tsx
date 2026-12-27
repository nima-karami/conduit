import { Monitor } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { IconBranch, IconWorktree } from '../icons';
import { useSurface } from '../motion/surfaces';
import { CHROME_STR } from './chrome-strings';
import { BOTTOM } from './editor-outline';
import type { StatusBarModel } from './status-bar-model';

export function BottomBar({
  machine,
  branch,
  worktree,
  connection,
  branchMenu,
}: Pick<StatusBarModel, 'machine' | 'branch' | 'worktree'> & {
  connection?: string;
  /** The branch button and its menu; without one the branch is only named. */
  branchMenu?: ReactNode;
}) {
  const bar = useRef<HTMLElement>(null);
  useSurface(bar, BOTTOM);
  if (!machine && !branch && !worktree && !branchMenu) return null;
  return (
    <footer ref={bar} className="statusbar" data-status-bar aria-label={CHROME_STR.statusBar}>
      {machine && (
        <span className="statusbar__item" data-status-item="machine" title={connection}>
          <Monitor size={13} aria-hidden />
          <span className="statusbar__text">{machine}</span>
          {connection && (
            <>
              <span
                className="statusbar__dot"
                data-connection={connection.toLowerCase()}
                aria-hidden
              />
              <span className={connection === 'Offline' ? 'statusbar__text' : 'sr-only'}>
                {connection}
              </span>
            </>
          )}
        </span>
      )}
      {branchMenu ? (
        <span className="statusbar__item" data-status-item="branch">
          {branchMenu}
        </span>
      ) : (
        branch && (
          <span className="statusbar__item" data-status-item="branch" title={branch}>
            <IconBranch size={13} />
            <bdi className="statusbar__text">{branch}</bdi>
          </span>
        )
      )}
      {worktree && (
        <span className="statusbar__item" data-status-item="worktree" title={worktree}>
          <IconWorktree size={13} />
          <span className="statusbar__text">
            {CHROME_STR.worktree} <bdi>{worktree}</bdi>
          </span>
        </span>
      )}
    </footer>
  );
}
