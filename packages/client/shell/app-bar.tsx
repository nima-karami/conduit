import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { subscribe, win } from '../bridge';
import { IconChevron, IconClose, IconWinMax, IconWinMin, IconWinRestore } from '../icons';
import { useSurface } from '../motion/surfaces';
import { isMac } from '../shortcuts';
import { CHROME_STR } from './chrome-strings';
import { Location, type Where } from './location';

// Module scope: main reports this on page load, which can come before the bar mounts.
let fullScreen = false;
const fullScreenListeners = new Set<() => void>();
subscribe((msg) => {
  if (msg.type !== 'window:fullScreen') return;
  fullScreen = msg.fullScreen;
  for (const listener of fullScreenListeners) listener();
});
const getFullScreen = () => fullScreen;
function subscribeFullScreen(listener: () => void): () => void {
  fullScreenListeners.add(listener);
  return () => fullScreenListeners.delete(listener);
}

function WindowButtons() {
  const [maxed, setMaxed] = useState(false);
  useEffect(() => {
    if (!win) return;
    void win.isMaximized().then(setMaxed);
    return win.onMaximizeChange(setMaxed);
  }, []);
  return (
    <div className="winctl">
      <button
        type="button"
        className="winctl__btn"
        title={CHROME_STR.minimize}
        aria-label={CHROME_STR.minimize}
        onClick={() => win?.minimize()}
      >
        <IconWinMin size={12} />
      </button>
      <button
        type="button"
        className="winctl__btn"
        title={maxed ? CHROME_STR.restore : CHROME_STR.maximize}
        aria-label={maxed ? CHROME_STR.restore : CHROME_STR.maximize}
        onClick={() => win?.toggleMaximize()}
      >
        {maxed ? <IconWinRestore size={12} /> : <IconWinMax size={12} />}
      </button>
      <button
        type="button"
        className="winctl__btn winctl__btn--close"
        title={CHROME_STR.close}
        aria-label={CHROME_STR.close}
        onClick={() => win?.close()}
      >
        <IconClose size={12} />
      </button>
    </div>
  );
}

/** The whole app and you, the same in both views: only `where` follows the picked agent (UX §5). */
export function AppBar({
  isDev,
  phoneSettings = false,
  viewSwitch,
  where,
  searchHint,
  searchKeys,
  onSearch,
  onBack,
  onForward,
  canBack,
  canForward,
  children,
  windowButtons = true,
  onContextMenu,
  mac = isMac,
}: {
  isDev?: boolean;
  phoneSettings?: boolean;
  /** Absent while signed out: there is only Editor. */
  viewSwitch?: ReactNode;
  where: Where;
  searchHint?: string;
  searchKeys?: string;
  onSearch: () => void;
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
  /** Update, Needs you and the picture, in that order. */
  children?: ReactNode;
  /** False in a browser, whose window has its own. */
  windowButtons?: boolean;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Injected by tests and stories, which run on any platform. */
  mac?: boolean;
}) {
  const inFullScreen = useSyncExternalStore(subscribeFullScreen, getFullScreen, getFullScreen);
  const bar = useRef<HTMLElement>(null);
  useSurface(bar, { id: 'app', layer: 'bar' });
  return (
    <header
      ref={bar}
      data-settings-phone={phoneSettings || undefined}
      className={`topbar${mac ? ' topbar--mac' : ''}${mac && inFullScreen ? ' topbar--fullscreen' : ''}`}
      onContextMenu={onContextMenu}
    >
      <div className="topbar__left">
        <div className="topbar__identity">
          <img
            src={isDev ? './logo-dev.png' : './logo.png'}
            alt=""
            title={isDev ? CHROME_STR.devTitle : undefined}
            className="topbar__logo"
          />
          <span className="topbar__wordmark">{CHROME_STR.wordmark}</span>
        </div>
        {viewSwitch}
        <div className="topbar__nav">
          <button
            type="button"
            className="iconbtn iconbtn--rot"
            title={CHROME_STR.back}
            aria-label={CHROME_STR.back}
            disabled={!canBack}
            onClick={onBack}
          >
            <IconChevron />
          </button>
          <button
            type="button"
            className="iconbtn"
            title={CHROME_STR.forward}
            aria-label={CHROME_STR.forward}
            disabled={!canForward}
            onClick={onForward}
          >
            <IconChevron />
          </button>
        </div>
      </div>
      {!phoneSettings && (
        <div className="topbar__center">
          <Location where={where} hint={searchHint} keyshortcuts={searchKeys} onSearch={onSearch} />
        </div>
      )}
      <div className="topbar__right">
        {children}
        {!mac && windowButtons && <WindowButtons />}
      </div>
    </header>
  );
}
