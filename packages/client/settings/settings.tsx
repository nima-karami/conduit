import type { ServerSettings } from '@conduit/workspace/contracts/server-protocol';
import type { AppSettings } from '@conduit/workspace/settings';
import { DEFAULT_SETTINGS, FONT_SIZE_SCALE, resetPatch } from '@conduit/workspace/settings';
import { themeById, themeOptionValues } from '@conduit/workspace/themes';
import type { ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { mirrorServerKeys, serverPatchOf } from '../../workspace/workbench/settings-mirror';
import { coupleThemeDefaults } from '../appearance/themes';
import { initialSettings, isBrowserShell, post, resetBrowserNotifications } from '../bridge';
import { browserDefaults } from '../host/browser-settings';
import { setMotionSettings } from '../motion/allowed';
import { changedSettings, splitSettingsPatch } from './settings-hydration';
import { decideHydrate, jsonEqual, makeGate, onLocalEdit, onPostFired } from './settings-sync';

interface SettingsCtx {
  settings: AppSettings;
  /** Update one or more fields; applies immediately and persists (debounced). */
  update: (patch: Partial<AppSettings>) => void;
  /** Replace settings wholesale (used when the host pushes the persisted set). */
  hydrate: (s: AppSettings) => void;
  /** Reset the preferences to defaults (persisted); see `resetPatch` for what stays. */
  resetAll: () => void;
  /** Reset only the layout (panel order + widths) to defaults (persisted). */
  resetLayout: () => void;
  /** Post an edit still inside the persist debounce now. */
  flushPending: () => void;
  settleServerPatch: (requestId: number, ok: boolean, server: ServerSettings) => void;
}

const Ctx = createContext<SettingsCtx | null>(null);

/** What settings put on <html>: `data-*` attributes (camelCase dataset keys) and `--` vars. */
export function domValues(s: AppSettings): Record<string, string> {
  const theme = themeById(s.theme);
  const options = Object.entries(themeOptionValues(theme, s.themeOptions));
  return {
    theme: theme.id,
    family: theme.family,
    ...theme.traits,
    ...Object.fromEntries(options.map(([option, choice]) => [`data-opt-${option}`, choice])),
    fontUi: s.fontUi,
    fontMono: s.fontMono,
    density: s.density,
    // Interface text only — multiplier composed with the density-derived base font size
    // (see styles.css body font-size); Monaco keeps its own fontSize.
    '--font-scale': String(FONT_SIZE_SCALE[s.fontSize]),
    '--left-w': `${s.leftWidth}px`,
    '--right-w': `${s.rightWidth}px`,
    // One shared surface drives BOTH code block and terminal (wishlist I1 + R4.3b) so
    // they always match; --code-alpha (codeOpacity) drives both surfaces' translucency
    // (terminal's --term-surface is color-mix(--term-bg, --code-alpha) in CSS).
    '--code-bg': s.surfaceColor,
    '--code-alpha': String(s.codeOpacity),
    '--term-bg': s.surfaceColor,
  };
}

/**
 * Write only the values that changed since the last apply. Other code writes some of these
 * live — a panel resize drag owns `--left-w`/`--right-w` until it commits on release — so
 * re-writing an unchanged value would snap that drag back to the persisted width.
 */
function applyToDom(next: Record<string, string>, prev: Record<string, string> | null) {
  const el = document.documentElement;
  for (const [key, value] of Object.entries(next)) {
    if (prev?.[key] === value) continue;
    if (key.startsWith('--')) el.style.setProperty(key, value);
    else if (key.startsWith('data-')) el.setAttribute(key, value);
    else el.dataset[key] = value;
  }
  // Only a theme's options come and go; every other key is in every apply.
  for (const key of Object.keys(prev ?? {})) {
    if (!(key in next)) el.removeAttribute(key);
  }
}

/**
 * The server's keys go at once and key-scoped (D7): the debounced whole-object updateSettings
 * carries UI keys only, so a stale window can't revert another window's change.
 */
function postServerPatch(patch: Partial<AppSettings>, requestId: number) {
  const server = serverPatchOf(patch);
  if (Object.keys(server).length > 0)
    post({ type: 'updateServerSettings', patch: server, requestId });
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  // Boot on the persisted settings, not the defaults: the host's `state` message is a round-trip
  // away, and mounting on DEFAULT_SETTINGS meant a launch with a non-default look painted the
  // default first and snapped over once `state` landed.
  const [settings, setSettings] = useState<AppSettings>(() => {
    // Here as well as below: a child's effects run before ours, and must not see the defaults.
    setMotionSettings(initialSettings);
    return initialSettings;
  });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Gate guarding hydration against stale host echoes that race a pending local edit.
  // See packages/client/settings/settings-sync.ts for the decision logic + the bug it prevents (K1).
  const gate = useRef(makeGate());
  const nextPatchId = useRef(0);
  const latestServerPatch = useRef<number | null>(null);
  const confirmedServer = useRef(serverPatchOf(settings));
  const confirmedPatchId = useRef(0);
  // The value we last posted, and the epoch at which we posted it, so an incoming
  // hydrate can be recognised as OUR change confirming (vs a stale broadcast).
  const posted = useRef<{ value: AppSettings; changed: (keyof AppSettings)[]; epoch: number }>({
    value: settings,
    changed: [],
    epoch: -1,
  });
  // What this window had before the edits it has not posted yet.
  const base = useRef(settings);
  // Live mirror of `settings` so the unload flush reads the latest without a stale
  // closure (the flush listener is registered once).
  const latest = useRef(settings);
  latest.current = settings;

  // Layout, not passive: a passive effect runs AFTER the browser paints, so the first frame of
  // every launch showed the stylesheet's bare `:root` whatever the settings said.
  const applied = useRef<Record<string, string> | null>(null);
  useLayoutEffect(() => {
    const next = domValues(settings);
    applyToDom(next, applied.current);
    applied.current = next;
    setMotionSettings(settings);
  }, [settings]);

  const persist = useCallback((value: AppSettings) => {
    const changed = changedSettings(base.current, value);
    base.current = value;
    if (!changed.length) {
      // What was posted before is still what the host has to confirm.
      posted.current.epoch = onPostFired(gate.current);
      return;
    }
    posted.current = { value, changed, epoch: onPostFired(gate.current) };
    post({ type: 'updateSettings', settings: value, changed });
  }, []);

  // Flush the pending debounced persist synchronously. Returns true if it posted.
  const flush = useCallback((): boolean => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    if (!gate.current.dirty) return false;
    persist(latest.current);
    return true;
  }, [persist]);

  // A debounced edit dropped on a reload or a non-quit teardown. A quit does NOT rely on this:
  // pagehide races the host's synchronous settings write — packages/client/shell/quit-responder.ts flushes.
  useEffect(() => {
    const onUnload = () => {
      flush();
    };
    // The browser shell unmounts this provider in its own pagehide listener.
    window.addEventListener('pagehide', onUnload, true);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload, true);
      window.removeEventListener('beforeunload', onUnload);
    };
  }, [flush]);

  // Debounced persistence — only after a user-initiated change (not host hydrate).
  useEffect(() => {
    if (!gate.current.dirty) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => persist(settings), 250);
  }, [settings, persist]);

  const update = useCallback((patch: Partial<AppSettings>) => {
    const { ui, server } = splitSettingsPatch(patch);
    if (Object.keys(ui).length > 0) onLocalEdit(gate.current);
    setSettings((prev) => ({ ...prev, ...coupleThemeDefaults(prev, patch) }));
    if (Object.keys(server).length > 0) {
      const requestId = ++nextPatchId.current;
      latestServerPatch.current = requestId;
      postServerPatch(server, requestId);
    }
  }, []);

  const settleServerPatch = useCallback(
    (requestId: number, ok: boolean, server: ServerSettings) => {
      if (requestId <= 0 || requestId > nextPatchId.current) return;
      const newerConfirmation = ok && requestId > confirmedPatchId.current;
      if (newerConfirmation) {
        confirmedPatchId.current = requestId;
        confirmedServer.current = server;
      }
      if (latestServerPatch.current === requestId) latestServerPatch.current = null;
      else if (latestServerPatch.current !== null || !newerConfirmation) return;
      const confirmed = confirmedServer.current;
      setSettings((prev) => mirrorServerKeys(prev, confirmed));
    },
    [],
  );

  const hydrate = useCallback((s: AppSettings) => {
    confirmedServer.current = serverPatchOf(s);
    const { value, changed, epoch } = posted.current;
    const confirms = changed.every((key) => jsonEqual(s[key], value[key]));
    const { apply } = decideHydrate(gate.current, {
      postedEpoch: epoch,
      incomingMatchesPosted: confirms,
    });
    // Also from a state that is ignored for a newer edit: taking that edit back posts nothing, so no other echo comes.
    if (confirms || apply) posted.current.changed = [];
    // The host echoes settings on every `state` broadcast; keeping the old object when nothing
    // changed spares every settings consumer a re-render per broadcast.
    if (!apply) return;
    base.current = s;
    // Until the server has answered this window's change, its keys may be from before it.
    const waiting = latestServerPatch.current !== null;
    setSettings((prev) => {
      const next = waiting ? mirrorServerKeys(s, serverPatchOf(prev) as ServerSettings) : s;
      return jsonEqual(prev, next) ? prev : next;
    });
  }, []);

  const resetAll = useCallback(() => {
    const browser = isBrowserShell();
    if (browser) resetBrowserNotifications(browserDefaults.osAttention);
    onLocalEdit(gate.current);
    const patch = resetPatch(browser ? browserDefaults : DEFAULT_SETTINGS);
    if (browser) delete patch.osAttention;
    setSettings((prev) => ({ ...prev, ...patch }));
    if (!browser) {
      const requestId = ++nextPatchId.current;
      latestServerPatch.current = requestId;
      postServerPatch(patch, requestId);
    }
  }, []);

  const resetLayout = useCallback(() => {
    onLocalEdit(gate.current);
    setSettings((prev) => ({
      ...prev,
      layout: DEFAULT_SETTINGS.layout,
      leftWidth: DEFAULT_SETTINGS.leftWidth,
      rightWidth: DEFAULT_SETTINGS.rightWidth,
      historyDetailHeight: DEFAULT_SETTINGS.historyDetailHeight,
      editorSplitRatio: DEFAULT_SETTINGS.editorSplitRatio,
      sidebarCollapsed: DEFAULT_SETTINGS.sidebarCollapsed,
      explorerCollapsed: DEFAULT_SETTINGS.explorerCollapsed,
    }));
  }, []);

  return (
    <Ctx.Provider
      value={{
        settings,
        update,
        hydrate,
        resetAll,
        resetLayout,
        flushPending: flush,
        settleServerPatch,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}

/** For a part that can also be drawn outside the app, where the defaults are what there is. */
export function useSettingsIfProvided(): SettingsCtx | null {
  return useContext(Ctx);
}

export function useSettings(): SettingsCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSettings outside SettingsProvider');
  return v;
}
