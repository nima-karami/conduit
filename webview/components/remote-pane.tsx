import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isCountedInput } from '../../src/conduit-mcp/draft-input';
import type { SizeOwnerState } from '../../src/contracts/terminal-size';
import type { HostToWebview, RemoteAttachResult, TermGeometry } from '../../src/protocol';
import { post, subscribe } from '../bridge';
import { useTerminalFocusTarget } from '../focus-targets';
import { requestHost } from '../host-request';
import { IconLink } from '../icons';
import { MACHINES_STR } from '../machines-strings';
import { serveTerminalEditMenu } from '../menu-bridge';
import { type RemoteKey, remoteKeyId } from '../remote-sessions';
import { useSettings } from '../settings';
import { isMac } from '../shortcuts';
import { terminalClipboardAction } from '../terminal-clipboard';
import { matchConhostCellWidths, sizeDiffers } from '../terminal-conpty';
import { isImageDropPath, terminalDropEffect } from '../terminal-drop';
import { terminalGpu } from '../terminal-gpu';
import {
  bindGridInput,
  createGridView,
  type GridView,
  legacyOwner,
  proposeInOwnerLayout,
  registerGridView,
} from '../terminal-grid';
import { type TerminalOnScreen, watchTerminalOnScreen } from '../terminal-on-screen';
import { attachTerminalGpu, baseTerminalOptions } from '../terminal-options';
import { pasteIntoTerminal, type TerminalPasteSource } from '../terminal-paste';
import { registerTerminalQuerySwallowHandlers } from '../terminal-query-replies';
import { exposeTerminal, unexposeTerminal } from '../test-terminals';
import { pushToast } from '../toast-store';
import { buildXtermTheme } from '../xterm-theme';
import { ContextMenu, type MenuState } from './context-menu';
import { disposeTerminal } from './safe-dispose';
import { SizeHint } from './size-hint';

// Attach can wait on the server's view.open round trip to the peer.
const ATTACH_TIMEOUT_MS = 20_000;
const CLOSE_TIMEOUT_MS = 15_000;

type RemoteMessage = Extract<
  HostToWebview,
  { type: 'remote:data' | 'remote:state' | 'remote:owner' }
>;

const NO_OWNER: SizeOwnerState = { owner: 'none', name: null };

export interface RemotePaneProps {
  remote: RemoteKey;
  machineName: string;
  agentId?: string;
  label: string;
  folder?: string;
  offline?: boolean;
  unavailable?: 'server' | 'removed';
  ended: boolean;
  peerExited?: boolean;
  onReconnect(): void;
  visible: boolean;
  /** Asks about the session's unsaved file tabs first; false keeps the session open. */
  confirmClose?(remote: RemoteKey): Promise<boolean>;
  onClosed(remote: RemoteKey): void;
}

/**
 * A terminal attached to a session on another machine. Input is the remote's, so the pane has no
 * local PTY lifecycle: it attaches, paints, follows remote:data and remote:state, and detaches.
 */
export function RemotePane({
  remote,
  machineName,
  agentId = '',
  label,
  folder,
  offline = false,
  unavailable: unavailableReason,
  ended,
  peerExited = false,
  onReconnect,
  visible,
  confirmClose,
  onClosed,
}: RemotePaneProps) {
  const { settings } = useSettings();
  // Read at attach time, so an attach never re-runs for a settings change.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const exitMarked = useRef<Terminal | null>(null);
  const viewRef = useRef<string | null>(null);
  const pasteReady = useRef(false);
  const suspended = offline || unavailableReason !== undefined;
  const unavailable = useRef(suspended || ended || peerExited);
  unavailable.current = suspended || ended || peerExited;
  const terminalGone = useRef(ended || peerExited || unavailableReason === 'removed');
  terminalGone.current = ended || peerExited || unavailableReason === 'removed';
  const canDrive = () => pasteReady.current && !unavailable.current;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dropOver, setDropOver] = useState(false);
  const visibleRef = useRef(visible);
  const gridRef = useRef<GridView | null>(null);
  const refitGridRef = useRef<() => void>(() => {});
  const machineNameRef = useRef(machineName);
  machineNameRef.current = machineName;
  const [gridState, setGridState] = useState({ owner: NO_OWNER, scrollX: false });
  const mirror = gridState.owner.owner !== 'you';
  const mirrorDrawn = useRef(mirror);
  const fitHeld = useRef(false);
  const mountedRef = useRef(true);
  const [attaching, setAttaching] = useState(!suspended && !ended);
  const [attached, setAttached] = useState(false);
  const [attempt, setAttempt] = useState(suspended || ended ? 0 : 1);
  const wasOffline = useRef(suspended);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [controllerRestarting, setControllerRestarting] = useState(false);
  const [exited, setExited] = useState(false);
  const [drive, setDrive] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  const { machineId, sessionId } = remote;
  const remoteId = remoteKeyId(remote);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A hidden pane must keep its WebGL slot accounting in step with the stack, as TerminalPane does.
  useLayoutEffect(() => {
    visibleRef.current = visible;
    const term = termRef.current;
    if (term) terminalGpu.setVisible(term, visible);
    if (visible) refitGridRef.current();
  }, [visible]);

  // Before the paint, so a fit held for the hint never shows or sends a size in between.
  useLayoutEffect(() => {
    mirrorDrawn.current = mirror;
    if (mirror || !fitHeld.current) return;
    fitHeld.current = false;
    refitGridRef.current();
  }, [mirror]);

  const focusTerminal = useCallback(() => termRef.current?.focus(), []);
  useTerminalFocusTarget(
    visible && !attaching && !attachError && attached ? remoteId : undefined,
    focusTerminal,
  );

  // The xterm needs the new theme's font metrics before it measures the grid.
  // The palette is read off the document's CSS variables, which the frame has not yet switched on
  // the commit that changed the setting, so the apply waits for the frame.
  // biome-ignore lint/correctness/useExhaustiveDependencies: settings.theme is the re-theme trigger — the palette is read off <html>'s CSS vars, not from the value.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const id = requestAnimationFrame(() => {
      term.options.theme = buildXtermTheme(settings.surfaceColor);
      refitGridRef.current();
    });
    return () => cancelAnimationFrame(id);
  }, [settings.terminalFontSize, settings.theme, settings.surfaceColor]);

  useEffect(() => {
    if (suspended) {
      wasOffline.current = true;
      return;
    }
    // An attach already underway gets the first chance to recover the view.
    if (attaching || !wasOffline.current) return;
    wasOffline.current = false;
    if (!ended && !peerExited && viewRef.current === null) setAttempt((n) => n + 1);
  }, [suspended, ended, peerExited, attaching]);

  // A restarted controller needs a new relay view for the same session.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || attempt === 0) return;
    let cancelled = false;
    let viewId: string | null = null;
    let term: Terminal | null = null;
    let unregisterGpu: (() => void) | null = null;
    let driveOn = false;
    let relayExited = false;
    let awaitingFirstPaint = false;
    let ready = false;
    let grid: GridView | null = null;
    let unregisterGrid: (() => void) | undefined;
    let currentSize: TermGeometry | undefined;
    let lastSizeReport: TermGeometry | null = null;
    let announcedOwner: SizeOwnerState | undefined;
    let claimed: TermGeometry | null = null;
    let legacyStale = false;
    let resync: { live: boolean } | null = null;
    let reconnecting = false;
    let localServerUp = true;
    let linkUp = false;
    let disposeInput: (() => void) | undefined;
    let onScreen: TerminalOnScreen | undefined;
    // Output can outrun the attach reply; it waits here until the terminal exists.
    const early: RemoteMessage[] = [];

    setAttaching(true);
    setAttached(false);
    setControllerRestarting(false);
    setAttachError(null);
    setFrozen(false);
    setExited(false);
    setDrive(false);
    setGridState({ owner: NO_OWNER, scrollX: false });

    const refit = () => {
      // The legacy peer ignores plain reports, so fitting its owner's xterm would change the grid locally.
      if (announcedOwner || grid?.owner.owner !== 'you') {
        // The size hint and the mirror's scrollbar space still take room until React removes them.
        fitHeld.current = grid?.owner.owner === 'you' && mirrorDrawn.current;
        if (!fitHeld.current) grid?.refit();
      } else if (term && pasteReady.current) {
        term.options.fontSize = settingsRef.current.terminalFontSize;
        legacyStale = true;
      }
    };
    refitGridRef.current = refit;
    const resizeObserver = new ResizeObserver(refit);
    resizeObserver.observe(host);

    const acceptSize = (size: TermGeometry, owner: SizeOwnerState) => {
      if (grid?.apply(size, owner)) lastSizeReport = owner.owner === 'you' ? size : null;
    };

    const handle = (m: RemoteMessage) => {
      if (!term || !grid) return;
      if (m.type === 'remote:owner') {
        announcedOwner = m.owner;
        legacyStale = false;
        if (currentSize) acceptSize(currentSize, m.owner);
        if (resync?.live) {
          const recovery = resync;
          const recoveredGrid = grid;
          // The relay announces the owner after it queues the replacement paint at the shared grid.
          term.write('', () => {
            if (cancelled || relayExited || terminalGone.current || resync !== recovery) return;
            resync = null;
            recoveredGrid.setConnected(true);
            refit();
          });
        } else if (!resync) refit();
        return;
      }
      if (m.type === 'remote:data') {
        if (relayExited) return;
        if (awaitingFirstPaint) {
          term.reset();
          awaitingFirstPaint = false;
        }
        term.write(m.data);
        return;
      }
      if (m.size) {
        currentSize = m.size;
        acceptSize(m.size, announcedOwner ?? legacyOwner(m.size, claimed, machineNameRef.current));
      }
      switch (m.state) {
        case 'live':
          pasteReady.current = driveOn && !relayExited;
          if (resync && announcedOwner) {
            resync.live = true;
          } else {
            grid.setConnected(true);
            if (resync && grid.owner.owner === 'you') legacyStale = true;
            resync = null;
          }
          setFrozen(false);
          return;
        case 'frozen':
          resync = null;
          awaitingFirstPaint = false;
          pasteReady.current = false;
          grid.setConnected(false);
          setFrozen(true);
          return;
        case 'exited':
          pasteReady.current = false;
          relayExited = true;
          setExited(true);
          return;
        case 'resyncing':
          resync = { live: false };
          pasteReady.current = false;
          grid.setConnected(false);
          // A missing session may answer with exited before any fresh paint arrives.
          awaitingFirstPaint = true;
          return;
      }
    };

    const onHost = (m: HostToWebview) => {
      if (m.type === 'server:state' || m.type === 'network:state') {
        if (relayExited || terminalGone.current) return;
        if (m.type === 'network:state') {
          const link = m.state.links.find((entry) => entry.machineId === machineId);
          linkUp = link?.state === 'up' || link?.state === 'degraded';
        } else {
          localServerUp = m.state.state === 'connected';
          if (!localServerUp) {
            reconnecting = true;
            resync = null;
            awaitingFirstPaint = false;
            linkUp = false;
            pasteReady.current = false;
            grid?.setConnected(false);
            setControllerRestarting(true);
          } else if (reconnecting) {
            post({ type: 'network:get' });
          }
        }
        if (reconnecting && localServerUp && linkUp) {
          reconnecting = false;
          setAttaching(true);
          setAttempt((n) => n + 1);
        }
        return;
      }
      if (m.type !== 'remote:data' && m.type !== 'remote:state' && m.type !== 'remote:owner')
        return;
      if (!ready) {
        early.push(m);
        return;
      }
      if (m.viewId === viewId) handle(m);
    };
    const unsubscribe = subscribe(onHost);

    const fail = (code: string) => {
      unsubscribe();
      setAttachError(MACHINES_STR.paneError(code));
      setAttaching(false);
    };

    requestHost(
      (requestId) => ({ type: 'remote:attach', requestId, machineId, sessionId }),
      ['remote:attached'],
      ATTACH_TIMEOUT_MS,
    ).then((reply) => {
      if (cancelled) {
        if (reply?.result.ok) post({ type: 'remote:detach', viewId: reply.result.viewId });
        return;
      }
      if (!reply) return fail('failed');
      const result: RemoteAttachResult = reply.result;
      if (!result.ok) return fail(result.error);

      viewId = result.viewId;
      viewRef.current = viewId;
      const s = settingsRef.current;
      const t = new Terminal({
        ...baseTerminalOptions({
          fontMono: s.fontMono,
          fontSize: s.terminalFontSize,
          windowsPty: result.windowsPty ?? undefined,
        }),
        cols: result.size.cols,
        rows: result.size.rows,
      });
      term = t;
      termRef.current = t;
      // Answers to the remote's own queries must not be typed back into it as input.
      registerTerminalQuerySwallowHandlers(t);
      const fit = new FitAddon();
      t.loadAddon(fit);
      matchConhostCellWidths(t);
      t.open(host);
      unregisterGpu = attachTerminalGpu(t, { visible: visibleRef.current });
      exposeTerminal(remoteKeyId({ machineId, sessionId }), t);
      t.write(result.firstPaint);
      driveOn = result.drive;
      pasteReady.current = driveOn;
      currentSize = result.size;
      const screen = watchTerminalOnScreen(t, refit);
      onScreen = screen;
      grid = createGridView({
        term: t,
        fit,
        onScreen: () => screen.current,
        proposeAsOwner: () => proposeInOwnerLayout(host, fit),
        visible: () => visibleRef.current && host.offsetWidth > 0 && host.offsetHeight > 0,
        chosenFontSize: () => settingsRef.current.terminalFontSize,
        initialOwner: NO_OWNER,
        report(size, claim) {
          if (
            !pasteReady.current ||
            unavailable.current ||
            (!claim && !sizeDiffers(lastSizeReport, size))
          )
            return;
          if (claim) {
            claimed = size;
            legacyStale = false;
            if (!announcedOwner && currentSize && !sizeDiffers(currentSize, size)) {
              acceptSize(currentSize, { owner: 'you', name: null });
            }
          }
          lastSizeReport = size;
          if (announcedOwner) grid?.noteReport(size);
          post({
            type: 'remote:resize',
            viewId: result.viewId,
            claim,
            machineId,
            sessionId,
            ...size,
          });
        },
        send: (data) => post({ type: 'remote:input', machineId, sessionId, data }),
        onChange: setGridState,
      });
      gridRef.current = grid;
      if (driveOn) unregisterGrid = registerGridView(remoteKeyId({ machineId, sessionId }), grid);
      grid.apply(result.size, legacyOwner(result.size, claimed, machineNameRef.current));
      disposeInput = bindGridInput(host, t, (data, source) => {
        if (!driveOn || relayExited || unavailable.current) return;
        if (pasteReady.current && legacyStale && source !== 'pointer' && isCountedInput(data))
          grid?.claim();
        grid?.input(data, source);
      });

      setDrive(result.drive);
      setAttached(true);
      setAttaching(false);
      ready = true;
      for (const m of early.splice(0)) if (m.viewId === viewId) handle(m);
    });

    return () => {
      cancelled = true;
      unsubscribe();
      resizeObserver.disconnect();
      onScreen?.dispose();
      unregisterGrid?.();
      disposeInput?.();
      grid?.dispose();
      refitGridRef.current = () => {};
      gridRef.current = null;
      unregisterGpu?.();
      if (term) {
        unexposeTerminal(remoteKeyId({ machineId, sessionId }), term);
        disposeTerminal(term, []);
      }
      termRef.current = null;
      viewRef.current = null;
      pasteReady.current = false;
      host.replaceChildren();
      if (viewId !== null) post({ type: 'remote:detach', viewId });
    };
  }, [machineId, sessionId, attempt]);

  const close = async () => {
    if (confirmClose && !(await confirmClose(remote))) return;
    if (!mountedRef.current) return;
    setClosing(true);
    setCloseError(null);
    requestHost(
      (requestId) => ({ type: 'remote:close', requestId, machineId, sessionId }),
      ['remote:closed'],
      CLOSE_TIMEOUT_MS,
    ).then((reply) => {
      // A reply that lands after unmount belongs to a pane the owner has already left.
      if (!mountedRef.current) return;
      setClosing(false);
      if (!reply) return setCloseError(MACHINES_STR.paneError('failed'));
      if (reply.error) return setCloseError(MACHINES_STR.paneError(reply.error));
      onClosed(remote);
    });
  };

  const paste = (source: TerminalPasteSource) => {
    const term = termRef.current;
    const viewId = viewRef.current;
    if (!term || !viewId || !canDrive()) return;
    term.focus();
    void pasteIntoTerminal(
      term,
      { viewId },
      source,
      agentId,
      () =>
        canDrive() &&
        visibleRef.current &&
        viewRef.current === viewId &&
        termRef.current === term &&
        document.activeElement === term.textarea,
      (message, variant = 'error') => pushToast({ message, variant }),
    );
  };

  const copySelection = () => {
    const term = termRef.current;
    const selection = term?.getSelection();
    if (!term || !selection) return;
    void navigator.clipboard?.writeText(selection);
    term.clearSelection();
  };

  const pasteRef = useRef(paste);
  pasteRef.current = paste;
  useEffect(() => {
    if (!isMac || !hostRef.current) return;
    return serveTerminalEditMenu(hostRef.current, {
      paste: () => pasteRef.current({ kind: 'clipboard' }),
      selectAll: () => termRef.current?.selectAll(),
    });
  }, []);

  const openPasteMenu = (x: number, y: number, keyboard = false) =>
    setMenu({
      x,
      y,
      keyboard,
      items: [
        {
          label: 'Paste',
          disabled: !canDrive(),
          onClick: () => paste({ kind: 'clipboard' }),
        },
      ],
    });

  useEffect(() => {
    const term = termRef.current;
    // A relay exit can also mean the link was removed. Only a peer snapshot proves process exit.
    if (
      !peerExited ||
      unavailableReason === 'removed' ||
      attaching ||
      !term ||
      exitMarked.current === term
    )
      return;
    exitMarked.current = term;
    term.write(`\r\n\x1b[2m${MACHINES_STR.processExited}\x1b[0m\r\n`);
  }, [peerExited, unavailableReason, attaching]);

  const offlineBeforeAttach = offline && !attached;
  const stopped = ended || exited || (peerExited && !offlineBeforeAttach);
  const serverRestart = controllerRestarting || unavailableReason === 'server';
  const disconnected = !stopped && (offline || frozen || serverRestart || !!unavailableReason);
  const note =
    unavailableReason === 'removed'
      ? MACHINES_STR.paneMachineRemoved(machineName)
      : serverRestart
        ? MACHINES_STR.paneServerRestart
        : stopped
          ? MACHINES_STR.exited
          : disconnected
            ? MACHINES_STR.paneOffline(machineName)
            : (closeError ??
              attachError ??
              (attaching
                ? MACHINES_STR.attaching(machineName)
                : drive
                  ? ''
                  : MACHINES_STR.readOnly(machineName)));

  return (
    <section
      className={disconnected ? 'remote-pane remote-pane--frozen' : 'remote-pane'}
      aria-label={`${label}, ${MACHINES_STR.onMachine(machineName)}`}
      style={visible ? undefined : { display: 'none' }}
      data-remote-key={remoteId}
    >
      <header className="remote-pane-head">
        <span className="remote-pane-title">{label}</span>
        <span
          className="remote-machine-icon"
          title={MACHINES_STR.onMachine(machineName)}
          aria-hidden
        >
          <IconLink size={12} />
        </span>
        {disconnected && folder && (
          <span className="remote-pane-folder" title={folder}>
            {folder}
          </span>
        )}
        <button
          type="button"
          className="btn btn--sm"
          disabled={closing || disconnected || stopped || !!unavailableReason}
          onClick={() => void close()}
        >
          {MACHINES_STR.closeSession}
        </button>
      </header>
      {drive && !disconnected && !stopped && !attaching && !unavailableReason && (
        <SizeHint
          owner={gridState.owner}
          onClaim={() => {
            gridRef.current?.claim();
            termRef.current?.focus();
          }}
        />
      )}
      <div
        className={`terminal-grid-scroll${mirror ? ' terminal-grid-scroll--mirror' : ''}${gridState.scrollX ? ' terminal-grid-scroll--wide' : ''}`}
        tabIndex={mirror ? 0 : undefined}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || !gridState.scrollX) return;
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const term = termRef.current;
          const width = term?.element?.querySelector('.xterm-screen')?.clientWidth;
          if (!width || !term?.cols) return;
          e.preventDefault();
          e.currentTarget.scrollLeft += ((e.key === 'ArrowLeft' ? -4 : 4) * width) / term.cols;
        }}
      >
        <div
          className={`remote-pane-body${dropOver ? ' remote-pane-body--dragover' : ''}`}
          ref={hostRef}
          data-sessionid={remoteId}
          onContextMenu={(event) => {
            event.preventDefault();
            openPasteMenu(event.clientX, event.clientY);
          }}
          onKeyDownCapture={(event) => {
            const clip = terminalClipboardAction(event, false, isMac);
            if (clip === 'paste') {
              event.preventDefault();
              event.stopPropagation();
              paste({ kind: 'clipboard' });
            } else if (clip === 'copy' && isMac) {
              event.preventDefault();
              event.stopPropagation();
              copySelection();
            } else if (
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey &&
              (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
            ) {
              const rect = termRef.current?.textarea?.getBoundingClientRect();
              if (!rect) return;
              event.preventDefault();
              event.stopPropagation();
              openPasteMenu(rect.left, rect.bottom, true);
            }
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files') || !canDrive()) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = terminalDropEffect(event.dataTransfer.effectAllowed);
            setDropOver(true);
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
              setDropOver(false);
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDropOver(false);
            const files = Array.from(event.dataTransfer.files);
            if (files.length && files.every((file) => isImageDropPath(file.name)))
              paste({ kind: 'drop', files });
          }}
        />
      </div>
      {visible && menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      <div className="remote-pane-note">
        <span role="status" aria-live="polite">
          {note}
        </span>
        {disconnected && !unavailableReason && !serverRestart && (
          <button
            type="button"
            className="btn btn--sm"
            data-reconnect-machine
            onClick={onReconnect}
          >
            {MACHINES_STR.reconnect}
          </button>
        )}
      </div>
    </section>
  );
}
