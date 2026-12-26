// Pure session↔window ownership logic for multi-window (Slice A). Kept free of
// `electron`/`BrowserWindow` so it unit-tests without an Electron runtime; the host
// (apps/desktop/main/main.ts) holds the live `Map<windowId, BrowserWindow>` and calls these.

import { parseSidebarUi, type SidebarUiState } from '@conduit/workspace/sidebar-state';
import type { Session } from '@conduit/workspace/types';

/** Mutable map of sessionId → owning window id. */
export type OwnerMap = Map<string, number>;

/** Assign (or reassign) a session's owner window. */
export function assignOwner(owners: OwnerMap, sessionId: string, windowId: number): void {
  owners.set(sessionId, windowId);
}

/** Drop a session's ownership (on kill/dispose). */
export function removeOwner(owners: OwnerMap, sessionId: string): void {
  owners.delete(sessionId);
}

/** The window id that owns `sessionId`, or undefined if none. */
export function ownerOf(owners: OwnerMap, sessionId: string): number | undefined {
  return owners.get(sessionId);
}

/** The sessions (from `all`) owned by `windowId`, order preserved. */
export function sessionsForWindow(owners: OwnerMap, windowId: number, all: Session[]): Session[] {
  return all.filter((s) => owners.get(s.id) === windowId);
}

/** One window's entry in the "Move to window…" picker (multi-window Slice B). */
export interface WinListEntry {
  id: number;
  title: string;
  sessionCount: number;
}

/**
 * Assemble the `win:list` payload (multi-window Slice B): for each open window id, its
 * owned-session count and a human title — the first owned session's name, else `Window N`
 * (a per-process monotonic counter so empty windows stay distinguishable). Pure so it
 * unit-tests without an Electron runtime; the host passes its live window ids + a name
 * lookup. Order follows `windowIds`.
 */
export function buildWinList(
  windowIds: number[],
  owners: OwnerMap,
  all: Session[],
  ordinalOf: (windowId: number) => number,
): WinListEntry[] {
  return windowIds.map((id) => {
    const owned = sessionsForWindow(owners, id, all);
    return {
      id,
      title: owned[0]?.name ?? `Window ${ordinalOf(id)}`,
      sessionCount: owned.length,
    };
  });
}

/** A point in global SCREEN coordinates (DragEvent.screenX/screenY are screen-relative). */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** A window's outer bounds in screen coordinates (electron `BrowserWindow.getBounds()`). */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function rectContains(r: ScreenRect, p: ScreenPoint): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

/** A session dropped this close to its own window's edge (or beyond) is treated as leaving it, so
 *  the move is guarded; see dirty-quit-guard plan, critic S1. */
export const DRAG_STAY_INSET_PX = 8;

export function pointWellInside(r: ScreenRect, p: ScreenPoint, inset: number): boolean {
  const width = r.width - 2 * inset;
  const height = r.height - 2 * inset;
  if (width <= 0 || height <= 0) return false;
  return rectContains({ x: r.x + inset, y: r.y + inset, width, height }, p);
}

/**
 * Cross-window drag hit-test (multi-window Slice C): the id of the window whose bounds
 * contain `point`, EXCLUDING `excludeId` (the drag source — a drop back over the source is
 * handled separately by the caller as a no-op). Returns null if no other window covers the
 * point (→ caller tears out a new window at the drop).
 *
 * Electron gives us no reliable cross-window z-order here, so input order is treated as
 * topmost-first: the FIRST containing window wins. Callers should pass windows
 * focus-ordered when possible; first-match is acceptable otherwise.
 */
export function windowAtPoint(
  point: ScreenPoint,
  wins: { id: number; bounds: ScreenRect }[],
  excludeId: number,
): number | null {
  for (const w of wins) {
    if (w.id === excludeId) continue;
    if (rectContains(w.bounds, point)) return w.id;
  }
  return null;
}

/**
 * Bounds for a NEW window torn out at a drop point (multi-window Slice C). The window's
 * top-left is offset slightly up/left of the pointer so the (renderer-drawn) titlebar lands
 * near the cursor rather than the content. When a `display` work area is given, the result is
 * clamped to stay on-screen (a drop near a screen edge never spawns a mostly-off-screen
 * window) — best-effort off-screen guard. Pure.
 */
export function tearOutBounds(
  point: ScreenPoint,
  size: { width: number; height: number },
  display?: ScreenRect,
): ScreenRect {
  // Place the titlebar a little above-left of the pointer so the cursor sits inside the
  // window's chrome, matching the "the window appears under your drop" expectation.
  const TITLEBAR_OFFSET = 16;
  let x = point.x - TITLEBAR_OFFSET;
  let y = point.y - TITLEBAR_OFFSET;
  if (display) {
    const maxX = display.x + display.width - size.width;
    const maxY = display.y + display.height - size.height;
    x = Math.min(Math.max(x, display.x), Math.max(display.x, maxX));
    y = Math.min(Math.max(y, display.y), Math.max(display.y, maxY));
  }
  return { x: Math.round(x), y: Math.round(y), width: size.width, height: size.height };
}

// ── Multi-window layout persistence (Slice C, part 2) ───────────────────────────
// On quit we snapshot each open window's geometry + the sessions it owns; on next launch
// we recreate that layout instead of collapsing everything into one window. These helpers
// are the pure, unit-tested core — the host (apps/desktop/main/main.ts) does the BrowserWindow I/O.

/** One persisted window: its outer bounds + the ids of the sessions it owns. */
export interface WindowLayout {
  bounds: ScreenRect;
  sessionIds: string[];
  /** Absent in layouts written before the agent tree; the renderer then starts at defaults. */
  sidebarUi?: SidebarUiState;
}

const cloneUi = (ui: SidebarUiState): SidebarUiState => parseSidebarUi(ui);

const LAYOUT_VERSION = 1;

/** Default bounds for a fallback single window when no usable layout bounds exist. */
const DEFAULT_BOUNDS: ScreenRect = { x: 0, y: 0, width: 1440, height: 900 };

/** Serialize the window layout to a versioned JSON envelope (mirrors packages/workspace/persistence.ts). */
export function serializeWindowLayout(windows: WindowLayout[]): string {
  return JSON.stringify({ version: LAYOUT_VERSION, windows });
}

function isRect(v: unknown): v is ScreenRect {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.x === 'number' &&
    typeof r.y === 'number' &&
    typeof r.width === 'number' &&
    typeof r.height === 'number'
  );
}

/**
 * Parse a persisted layout blob, tolerant of malformed/absent input (→ `[]`). Drops any
 * window whose bounds aren't a valid ScreenRect and coerces sessionIds to a string array.
 */
export function parseWindowLayout(raw: string | undefined): WindowLayout[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== LAYOUT_VERSION || !Array.isArray(parsed.windows)) return [];
    const out: WindowLayout[] = [];
    for (const w of parsed.windows) {
      if (!w || !isRect(w.bounds) || !Array.isArray(w.sessionIds)) continue;
      out.push({
        bounds: { x: w.bounds.x, y: w.bounds.y, width: w.bounds.width, height: w.bounds.height },
        sessionIds: w.sessionIds.filter((id: unknown): id is string => typeof id === 'string'),
        ...(w.sidebarUi === undefined ? {} : { sidebarUi: parseSidebarUi(w.sidebarUi) }),
      });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Reconcile a persisted layout against the sessions that actually restored (Slice C). Pure,
 * deterministic, order-preserving. The returned array's FIRST entry is the primary window;
 * it always has ≥1 window.
 *
 * Rules:
 *  - Drop sessionIds no longer present in `restoredSessionIds` (vanished since last run).
 *  - Any restored session not in ANY layout window is assigned to the first (primary) window.
 *  - Drop a layout window left with zero sessionIds.
 *  - If the input layout is empty OR every window emptied out, return a single primary window
 *    holding all restored sessions (covers first run / restore-off / fully-stale layouts).
 */
export function planLayoutRestore(
  layout: WindowLayout[],
  restoredSessionIds: string[],
): WindowLayout[] {
  const restored = new Set(restoredSessionIds);
  const seen = new Set<string>();

  const filtered = layout.map((w) => {
    const sessionIds: string[] = [];
    for (const id of w.sessionIds) {
      if (restored.has(id) && !seen.has(id)) {
        seen.add(id);
        sessionIds.push(id);
      }
    }
    return {
      bounds: { ...w.bounds },
      sessionIds,
      ...(w.sidebarUi ? { sidebarUi: cloneUi(w.sidebarUi) } : {}),
    };
  });

  // Orphans: restored sessions the layout never mentioned → primary (first) window.
  const orphans = restoredSessionIds.filter((id) => !seen.has(id));
  if (orphans.length > 0) {
    if (filtered.length === 0) {
      filtered.push({ bounds: { ...DEFAULT_BOUNDS }, sessionIds: [] });
    }
    filtered[0].sessionIds.push(...orphans);
  }

  const nonEmpty = filtered.filter((w) => w.sessionIds.length > 0);

  if (nonEmpty.length === 0) {
    // Empty layout, no orphans, or every window emptied out → one primary window with all
    // (possibly zero) restored sessions. Prefer the first layout window's bounds if any.
    const bounds = layout[0]?.bounds ?? DEFAULT_BOUNDS;
    return [{ bounds: { ...bounds }, sessionIds: [...restoredSessionIds] }];
  }

  return nonEmpty;
}

/**
 * Pull `bounds` back on-screen if it doesn't overlap any display's work area (best-effort
 * off-screen guard for a window saved on a monitor that's since been removed). When the
 * window already intersects a display it's returned unchanged; otherwise it's moved to the
 * top-left of the first display, preserving size. Pure.
 */
export function clampBoundsToDisplays(bounds: ScreenRect, displays: ScreenRect[]): ScreenRect {
  if (displays.length === 0) return bounds;
  const intersects = displays.some(
    (d) =>
      bounds.x < d.x + d.width &&
      bounds.x + bounds.width > d.x &&
      bounds.y < d.y + d.height &&
      bounds.y + bounds.height > d.y,
  );
  if (intersects) return bounds;
  const d = displays[0];
  return { x: d.x, y: d.y, width: bounds.width, height: bounds.height };
}
