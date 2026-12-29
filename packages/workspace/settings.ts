import type { LogLevel } from '@conduit/protocol/log-record';
import { coerceInstallDismissals, type InstallDismissals } from './conduit-mcp/install-types';
import {
  type CliPolicyLayers,
  coerceCliLayers,
  coerceGlobalPolicy,
  type GlobalPolicy,
} from './conduit-mcp/tool-policy';
import type { AutoResumeMode } from './contracts/scheduler';
import { DEFAULT_LAYOUT, parseLayout, serializeLayout } from './layout';
import { normalizeMessage } from './messages/message-text';
import {
  type AgentsView,
  coerceAgentsView,
  coerceSpacesView,
  DEFAULT_AGENTS_VIEW,
  DEFAULT_SPACES_VIEW,
  type SpacesView,
} from './sidebar-view';
import {
  coerceThemeOptions,
  DEFAULT_THEME,
  type IconPack,
  THEMES,
  type ThemeOptions,
  themeById,
} from './themes/registry';

const VERSION = 1;

export type Density = 'comfortable' | 'compact';
export type FontSize = 'small' | 'medium' | 'large' | 'xlarge';

/**
 * Interface font-size scale steps → multiplier applied to the density-derived base
 * font size (composes with density rather than replacing it). Discrete steps are
 * used over a freeform slider for predictability. `medium` (1.0) is the default and
 * is a no-op, so existing/migrated users see no change. Drives the `--font-scale`
 * root CSS var. Scope (v1): interface text only — Monaco reads its own fontSize
 * option and is intentionally left at its own sizing (see code-viewer); this
 * control does not resize the code editor.
 */
export const FONT_SIZE_SCALE: Record<FontSize, number> = {
  small: 0.9,
  medium: 1,
  large: 1.12,
  xlarge: 1.25,
};
export type CardField =
  | 'name'
  | 'live'
  | 'agent'
  | 'folder'
  | 'path'
  | 'worktree'
  | 'time'
  | 'active'
  | 'status'
  | 'none';
export type SessionSort = 'manual' | 'name' | 'recent' | 'active' | 'status' | 'project';
/** Active top-level tab of the right (explorer) pane. */
export type RightPaneTab = 'changes' | 'files' | 'messages';
/** Which side of an `.html`/`.htm` document a tab opens on. */
export type HtmlDefaultView = 'preview' | 'source';
/** VS Code `files.autoSave` modes (docs/specs/archive/2026-09-28-auto-save.md §2.2). */
export type AutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange' | 'onWindowChange';
export const AUTO_SAVE_MODES: AutoSaveMode[] = [
  'off',
  'afterDelay',
  'onFocusChange',
  'onWindowChange',
];
export const AUTO_SAVE_DELAY_MIN = 100;
export const AUTO_SAVE_DELAY_MAX = 60000;
const AUTO_SAVE_DELAY_DEFAULT = 1000;

/** Settings-field input: an integer string within the delay bounds, else null. */
export function parseAutoSaveDelayInput(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= AUTO_SAVE_DELAY_MIN && n <= AUTO_SAVE_DELAY_MAX ? n : null;
}

/** User-facing application settings, persisted to settings.json in userData. */
export type { IconPack };
export type ChangesViewMode = 'all' | 'active';

export type UpdateChannel = 'stable' | 'preview';
export const UPDATE_CHANNELS: UpdateChannel[] = ['stable', 'preview'];

export interface AppSettings {
  /** See docs/specs/archive/2026-11-03-whats-new.md §2: the update acknowledgement is host-owned. */
  lastSeenVersion?: string;
  theme: string; // theme id (see ./themes/registry.ts)
  themeOptions: ThemeOptions; // the picks a theme offers; an unpicked option takes its default
  fontUi: string; // ui font id
  fontMono: string; // mono font id
  // Each theme carries a default font pair. These flags record that the user picked a
  // font explicitly, so a later theme switch leaves that axis alone (see coupleThemeDefaults
  // in packages/client/appearance/themes.ts). Unset means "follow the theme".
  fontUiPinned: boolean;
  fontMonoPinned: boolean;
  // Same contract for the other two theme-seeded axes (blockers Q1 + F3's find): unset
  // means "follow the theme", so a theme switch re-derives them; a deliberate pick pins
  // the axis and survives every later switch.
  surfaceColorPinned: boolean;
  iconPackPinned: boolean;
  density: Density;
  fontSize: FontSize; // interface font-size scale step (composes with density)
  // Shared surface colour (#rrggbb) driving BOTH the code-block background and the
  // xterm terminal background, so the two surfaces always match (wishlist I1).
  // Migrated from the legacy `codeBg` key (round-1 C3).
  surfaceColor: string;
  codeOpacity: number; // code-block background opacity 0..1 (lower = more shows through)
  leftWidth: number; // sessions panel width, px
  rightWidth: number; // explorer panel width, px
  // History tab's commit-detail pane height, px. Persisted so a dragged size survives the
  // tab closing/reopening and restart; the runtime clamp (clampDetailH) enforces the true
  // per-render upper bound. See docs/specs/archive/2026-06-29-commit-detail-resize-persistence.md.
  historyDetailHeight: number;
  editorSplitRatio: number; // left editor group's share of the center width, 0.15..0.85
  layout: string; // comma-joined region order (see packages/workspace/layout.ts)
  sidebarCollapsed: boolean; // Sessions panel hidden (center reflows wider)
  explorerCollapsed: boolean; // Explorer panel hidden (center reflows wider)
  // session card roles (which field shows as title / subtitle / detail)
  cardTitle: CardField;
  cardSubtitle: CardField;
  cardDetail: CardField;
  cardLayoutRev: number; // see mf-sidebar spec §5 D4
  // sessions pane
  sessionSort: SessionSort;
  sessionGroupByProject: boolean;
  collapsedProjects: string[];
  // The Agents and Spaces panels' ⋯ menus. App-wide on purpose: one sort/group/filter in every
  // window, unlike the per-window selection and folds (sidebar-state.ts).
  sidebarAgentsView: AgentsView;
  sidebarSpacesView: SpacesView;
  // behaviour
  shortcuts: Record<string, string>; // actionId -> combo override (defaults used when absent)
  askOsOpen: boolean;
  defaultAgentId: string; // '' = ask each time
  restoreSessions: boolean;
  autoSwitchSession: boolean;
  confirmCloseRunning: boolean;
  animationsEnabled: boolean; // off: nothing moves at all
  reduceMotion: boolean;
  wordWrap: boolean; // soft-wrap long lines in the code editor (Alt+Z toggles)
  // Minimap in the code editor. Default ON as of spec 2026-08-27-review-supercharge §5, which
  // deliberately reverses spec 2026-06-11-minimap: the change marks in the minimap are half
  // the point of Lane A, so a hidden minimap hides them.
  editorMinimap: boolean;
  // Git change decorations (gutter bar / triangle + ruler + minimap marks) in the editor.
  // Default ON; gutter marks read as noise to some, hence the durable preference.
  editorChangeMarkers: boolean;
  // Which side an HTML tab opens on. Unlike `.md`, an `.html` file is as often source being
  // edited as a page being read, and which one a person means is a durable property of their
  // work, not of the file — so it is a setting rather than a per-open guess.
  htmlDefaultView: HtmlDefaultView;
  autoSave: AutoSaveMode;
  autoSaveDelay: number; // ms, used only by 'afterDelay'
  iconPack: IconPack; // explorer file-type icon style (none | minimal | colored)
  diffSideBySide: boolean; // render diff viewer side-by-side vs inline
  // Last-active right-pane tab, remembered globally so a relaunch reopens it. Default 'files'.
  rightPaneTab: RightPaneTab;
  // Review: compare lines with whitespace collapsed, so a re-indent stops drowning the real
  // change. Off by default — whitespace IS the change often enough that hiding it unasked would
  // be a lie (spec 2026-08-27-review-supercharge §5).
  reviewIgnoreWhitespace: boolean;
  // Per-surface content font sizes (px), zoomed via Ctrl/Cmd +/-/0. Distinct from
  // `fontSize` (the interface chrome scale): these size the terminal (xterm) and code
  // editor (Monaco) CONTENT directly. Clamped 8..32; 13 is the default for both.
  terminalFontSize: number;
  editorFontSize: number;
  // Behaviour: raise OS-level attention (taskbar flash + system notification) when
  // a backgrounded session finishes while the window is not focused. Default ON.
  osAttention: boolean;
  /** macOS only: the status icon in the menu bar (mac-app spec §5). */
  menuBarIcon: boolean;
  /** Which versions this computer is offered. see docs/specs/2026-12-26-preview-and-stable.md §6 */
  updateChannel: UpdateChannel;
  // Auto-resume after a usage limit (see spec 2026-11-13-scheduler-auto-resume §3 "Settings").
  // 'on' arms a resume job; 'ask' proposes it; 'off' only tracks the limit for "needs you".
  autoResume: AutoResumeMode;
  autoResumeMarginMs: number;
  autoResumeMaxAttempts: number;
  autoResumeMessage: string;
  autoResumeVerifyMs: number;
  // Behaviour: automatically relaunch sessions that were still running when the
  // app was last closed ("stale" after restore). Default OFF — re-running an
  // arbitrary command on startup can be destructive, so this must be opt-in.
  autoRelaunchStale: boolean;
  // Behaviour: track the terminal's live working directory (via OSC escape sequences)
  // and re-root the Files + Changes views to it. Default ON.
  trackCwd: boolean;
  // Behaviour: the Changes tab lists every repo of the session, or only the active one.
  // See docs/specs/archive/2026-09-23-mf-changes.md.
  changesView: ChangesViewMode;
  // Behaviour: persist each terminal session's recent output (bounded ring) and replay
  // it into xterm on reopen/relaunch so prior history survives a restart. Default ON —
  // replay runs no process, unlike autoRelaunchStale, but it DOES re-apply the history's
  // escape sequences to the emulator (mouse modes, alt screen, bracketed paste, …), which
  // is why a cold relaunch appends REPLAY_MODE_NEUTRALIZER.
  scrollbackPersistence: boolean;
  // Nothing reads the first two now; released Desktops still send them. An empty self-name means
  // the OS host name.
  networkBindHost: string;
  networkPort: number;
  networkSelfName: string;
  // Diagnostics: write a leveled, file-backed log to userData/logs (rotating). Default ON —
  // a modest always-on trail is what makes a first bug report useful. `off` (via logLevel)
  // silences the file sink entirely; this toggle is the user-facing master switch.
  logging: boolean;
  // Diagnostics verbosity. `off` silences everything; `info` (default) excludes the chatty
  // debug/trace. The host logger reads this live (no restart).
  logLevel: LogLevel;
  // Behaviour: the Conduit MCP server lets agent sessions message each other and you. Default ON;
  // off answers every tool call with messaging_off (docs/specs/archive/2026-10-25-conduit-mcp-server.md §5).
  conduitMcp: boolean;
  // Global and per-CLI tool policy layers (docs/specs/archive/2026-10-30-conduit-mcp-tool-policy.md §3.1).
  mcpToolPolicy: GlobalPolicy;
  mcpToolPolicyByCli: CliPolicyLayers;
  // Discovery banner switch; dismissals are permanent per CLI until this is turned back on
  // (docs/specs/archive/2026-10-27-conduit-mcp-install.md §3.6).
  mcpInstallSuggest: boolean;
  mcpInstallPromptDismissed: InstallDismissals;
  // Host-owned: the one-time pass that added the CLIs' permission rules ran (docs/specs/archive/2026-10-31-conduit-mcp-single-gate.md §3.5).
  mcpGateMigrated: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: DEFAULT_THEME,
  themeOptions: {},
  fontUi: themeById(DEFAULT_THEME).fontUi,
  fontMono: themeById(DEFAULT_THEME).fontMono,
  fontUiPinned: false,
  fontMonoPinned: false,
  surfaceColorPinned: false,
  iconPackPinned: false,
  density: 'comfortable',
  fontSize: 'medium',
  surfaceColor: themeById(DEFAULT_THEME).surfaceColor,
  codeOpacity: 1,
  leftWidth: 264,
  rightWidth: 385,
  historyDetailHeight: 300,
  editorSplitRatio: 0.5,
  layout: DEFAULT_LAYOUT,
  sidebarCollapsed: false,
  explorerCollapsed: false,
  cardTitle: 'name',
  cardSubtitle: 'agent', // see mf-sidebar spec §5 D4
  cardDetail: 'none',
  cardLayoutRev: 2,
  sessionSort: 'manual',
  sessionGroupByProject: true,
  collapsedProjects: [],
  sidebarAgentsView: DEFAULT_AGENTS_VIEW,
  sidebarSpacesView: DEFAULT_SPACES_VIEW,
  shortcuts: {},
  askOsOpen: true,
  defaultAgentId: '',
  restoreSessions: true,
  autoSwitchSession: true,
  confirmCloseRunning: true,
  animationsEnabled: true,
  reduceMotion: false,
  wordWrap: false,
  editorMinimap: true,
  editorChangeMarkers: true,
  htmlDefaultView: 'preview',
  autoSave: 'off',
  autoSaveDelay: AUTO_SAVE_DELAY_DEFAULT,
  iconPack: themeById(DEFAULT_THEME).iconPack,
  diffSideBySide: true,
  rightPaneTab: 'files',
  reviewIgnoreWhitespace: false,
  terminalFontSize: 13,
  editorFontSize: 13,
  osAttention: true,
  menuBarIcon: true,
  updateChannel: 'stable',
  autoResume: 'on',
  autoResumeMarginMs: 120_000,
  autoResumeMaxAttempts: 3,
  autoResumeMessage: 'Continue',
  autoResumeVerifyMs: 90_000,
  autoRelaunchStale: false,
  trackCwd: true,
  changesView: 'all',
  scrollbackPersistence: true,
  networkBindHost: 'auto',
  networkPort: 47391,
  networkSelfName: '',
  logging: true,
  logLevel: 'info',
  conduitMcp: true,
  mcpToolPolicy: coerceGlobalPolicy(undefined),
  mcpToolPolicyByCli: {},
  mcpInstallSuggest: true,
  mcpInstallPromptDismissed: {},
  mcpGateMigrated: false,
};

/**
 * What "Reset all" does with each setting: a preference is reset; what protects or identifies the machine is kept.
 * Every key is here, so a new one can't be forgotten.
 */
const ON_RESET: { readonly [K in keyof Required<AppSettings>]: 'reset' | 'kept' } = {
  // The host's record, not a choice.
  lastSeenVersion: 'kept',
  theme: 'reset',
  themeOptions: 'reset',
  fontUi: 'reset',
  fontMono: 'reset',
  fontUiPinned: 'reset',
  fontMonoPinned: 'reset',
  surfaceColorPinned: 'reset',
  iconPackPinned: 'reset',
  density: 'reset',
  fontSize: 'reset',
  surfaceColor: 'reset',
  codeOpacity: 'reset',
  leftWidth: 'reset',
  rightWidth: 'reset',
  historyDetailHeight: 'reset',
  editorSplitRatio: 'reset',
  layout: 'reset',
  sidebarCollapsed: 'reset',
  explorerCollapsed: 'reset',
  cardTitle: 'reset',
  cardSubtitle: 'reset',
  cardDetail: 'reset',
  cardLayoutRev: 'reset',
  sessionSort: 'reset',
  sessionGroupByProject: 'reset',
  collapsedProjects: 'reset',
  sidebarAgentsView: 'reset',
  sidebarSpacesView: 'reset',
  shortcuts: 'reset',
  askOsOpen: 'reset',
  defaultAgentId: 'reset',
  restoreSessions: 'reset',
  autoSwitchSession: 'reset',
  confirmCloseRunning: 'reset',
  animationsEnabled: 'reset',
  reduceMotion: 'reset',
  wordWrap: 'reset',
  editorMinimap: 'reset',
  editorChangeMarkers: 'reset',
  htmlDefaultView: 'reset',
  autoSave: 'reset',
  autoSaveDelay: 'reset',
  iconPack: 'reset',
  diffSideBySide: 'reset',
  rightPaneTab: 'reset',
  reviewIgnoreWhitespace: 'reset',
  terminalFontSize: 'reset',
  editorFontSize: 'reset',
  osAttention: 'reset',
  menuBarIcon: 'reset',
  autoResume: 'reset',
  autoResumeMarginMs: 'reset',
  autoResumeMaxAttempts: 'reset',
  autoResumeMessage: 'reset',
  autoResumeVerifyMs: 'reset',
  autoRelaunchStale: 'reset',
  trackCwd: 'reset',
  changesView: 'reset',
  scrollbackPersistence: 'reset',
  networkBindHost: 'kept',
  networkPort: 'kept',
  // What the owner's other machines know this one by.
  networkSelfName: 'kept',
  logging: 'reset',
  logLevel: 'reset',
  // Which versions this computer installs is no matter of taste.
  updateChannel: 'kept',
  // Off takes agents' tools away. Only the person gives them back.
  conduitMcp: 'kept',
  mcpToolPolicy: 'kept',
  mcpToolPolicyByCli: 'kept',
  mcpInstallSuggest: 'reset',
  mcpInstallPromptDismissed: 'reset',
  // False runs the one-time pass again, which writes back permission rules the person deleted.
  mcpGateMigrated: 'kept',
};

/** Only what "Reset all" changes, so a window's old copy of a kept setting is never sent. */
export const resetPatch = (defaults: AppSettings): Partial<AppSettings> =>
  Object.fromEntries(
    Object.entries(defaults).filter(([key]) => ON_RESET[key as keyof AppSettings] === 'reset'),
  );

const LOG_LEVELS: LogLevel[] = ['off', 'error', 'warn', 'info', 'debug', 'trace'];
const AUTO_RESUME_MODES: AutoResumeMode[] = ['on', 'ask', 'off'];
/** The pre-CON-11 key's values, read once when `autoResume` is absent. */
const LEGACY_AUTO_RESUME: Record<string, AutoResumeMode> = { arm: 'on', offer: 'ask', off: 'off' };
const CHANGES_VIEWS: ChangesViewMode[] = ['all', 'active'];

const DENSITIES: Density[] = ['comfortable', 'compact'];
const FONT_SIZES: FontSize[] = ['small', 'medium', 'large', 'xlarge'];
const CARD_FIELDS: CardField[] = [
  'name',
  'live',
  'agent',
  'folder',
  'path',
  'worktree',
  'time',
  'active',
  'status',
  'none',
];
const SESSION_SORTS: SessionSort[] = ['manual', 'name', 'recent', 'active', 'status', 'project'];
const ICON_PACKS: IconPack[] = ['none', 'minimal', 'colored'];
const RIGHT_PANE_TABS: RightPaneTab[] = ['changes', 'files', 'messages'];
const HTML_DEFAULT_VIEWS: HtmlDefaultView[] = ['preview', 'source'];

/**
 * Every surface colour a user was ever handed without asking: the value the setting held
 * before it became a themed one, plus each theme's own ink. A stored colour outside this
 * set was typed into the picker, which is how a pre-pin install proves it meant it.
 */
const UNCHOSEN_SURFACE_COLORS = new Set([
  '#0a0b0e',
  // The seeds of themes that have since been removed.
  '#1b1e2b',
  '#15161b',
  '#06050c',
  ...THEMES.map((theme) => theme.surfaceColor),
]);

/** A stored theme that no longer exists is read as the default. */
function themeFrom(v: unknown): string {
  return THEMES.find((theme) => theme.id === v)?.id ?? DEFAULT_SETTINGS.theme;
}

const clampWidth = (n: unknown, def: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(640, Math.max(180, Math.round(n))) : def;

const clampNum = (n: unknown, min: number, max: number, def: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;

const resumeMessage = (v: unknown): string => {
  if (typeof v !== 'string') return DEFAULT_SETTINGS.autoResumeMessage;
  const checked = normalizeMessage(v);
  return checked.ok ? checked.message : DEFAULT_SETTINGS.autoResumeMessage;
};

/** Validate a `#rrggbb` hex colour (case-insensitive); otherwise return `def`. */
const hexColor = (v: unknown, def: string): string =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : def;

const str = (v: unknown, def: string): string => (typeof v === 'string' && v ? v : def);
const bool = (v: unknown, def: boolean): boolean => (typeof v === 'boolean' ? v : def);
const strOr = (v: unknown, def: string): string => (typeof v === 'string' ? v : def); // allows ''
const strArr = (v: unknown): string[] => {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string');
};
const strMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === 'string') out[k] = val;
    }
  }
  return out;
};
const oneOf = <T extends string>(v: unknown, allowed: T[], def: T): T =>
  allowed.includes(v as T) ? (v as T) : def;

/**
 * Resolve the shared surface colour, migrating the legacy round-1 `codeBg` key.
 * Precedence: a valid `surfaceColor` wins; otherwise a valid legacy `codeBg` is
 * carried over (so existing users keep their custom code-block colour); otherwise
 * the theme's own ink. Both are validated as `#rrggbb`.
 */
function surfaceColorFrom(raw: Record<string, unknown>, fallback: string): string {
  const legacy = raw.codeBg;
  if (typeof raw.surfaceColor === 'string') {
    return hexColor(raw.surfaceColor, hexColor(legacy, fallback));
  }
  return hexColor(legacy, fallback);
}

/** `live` was the old default, so a pre-rev-2 `live` is upgraded once (mf-sidebar spec §5 D4). */
function cardSubtitleFrom(payload: Record<string, unknown>): CardField {
  const v = oneOf(payload.cardSubtitle, CARD_FIELDS, DEFAULT_SETTINGS.cardSubtitle);
  const rev = payload.cardLayoutRev;
  const upgraded = typeof rev === 'number' && rev >= DEFAULT_SETTINGS.cardLayoutRev;
  return v === 'live' && !upgraded ? 'agent' : v;
}

/** Older builds need the original wallpaper fields on rollback. Keep them on disk only. */
export function settingsSerializer(original: string | undefined) {
  const saved = parse(original);
  const legacy: Record<string, string | number> = {};
  for (const key of ['background', 'bgIntensity', 'customShader']) {
    const value = saved[key];
    if (typeof value === 'string') legacy[key] = value;
  }
  for (const key of ['bgBlur', 'surfaceOpacity']) {
    const value = saved[key];
    if (typeof value === 'number' && Number.isFinite(value)) legacy[key] = value;
  }
  return (settings: AppSettings) => serializeSettings({ ...settings, ...legacy });
}

export function serializeSettings(s: AppSettings): string {
  return JSON.stringify({ version: VERSION, settings: s });
}

/**
 * Per-theme defaults seed the fonts, code surface and icon pack on load, so a profile that
 * arrived on a theme without migrating (a fresh install, or a theme picked before the pin flags
 * existed) doesn't get another theme's (D2/D11, blockers Q1). What counts as "already decided"
 * differs per axis: `fontUi`/`fontMono` are present in every pre-revamp profile carrying the
 * *old* theme's pairing, so only the pin marks a real choice; `surfaceColor` infers its pin
 * from the colour (UNCHOSEN_SURFACE_COLORS); `iconPack` uses presence.
 */

/**
 * Validate and coerce a raw (untrusted) settings payload from the renderer into
 * a fully-typed AppSettings. Unknown keys are dropped, wrong-typed values fall
 * back to DEFAULT_SETTINGS, numeric ranges are clamped, and enum-ish strings are
 * whitelisted. The legacy `codeBg` migration runs so existing persisted payloads
 * still carry their colour forward.
 *
 * Pure function — suitable for unit testing without any I/O.
 */
export function coerceSettings(payload: Record<string, unknown>): AppSettings {
  const theme = themeFrom(payload.theme);
  const themeDef = themeById(theme);
  const retiredTheme = typeof payload.theme === 'string' && payload.theme !== theme;
  const fontUiPinned = bool(payload.fontUiPinned, DEFAULT_SETTINGS.fontUiPinned);
  const fontMonoPinned = bool(payload.fontMonoPinned, DEFAULT_SETTINGS.fontMonoPinned);
  const surfaceColor = surfaceColorFrom(payload, themeDef.surfaceColor);
  // Installs written before the pin flags existed carry none, so the pin is inferred from
  // the colour itself — otherwise following the theme would silently discard a custom one.
  const surfaceColorPinned = bool(
    payload.surfaceColorPinned,
    !UNCHOSEN_SURFACE_COLORS.has(surfaceColor.toLowerCase()),
  );
  const iconPackPinned = bool(payload.iconPackPinned, DEFAULT_SETTINGS.iconPackPinned);
  return {
    ...(typeof payload.lastSeenVersion === 'string' &&
    /^\d+\.\d+\.\d+$/.test(payload.lastSeenVersion)
      ? { lastSeenVersion: payload.lastSeenVersion }
      : {}),
    theme,
    themeOptions: coerceThemeOptions(payload.themeOptions),
    fontUi: fontUiPinned ? str(payload.fontUi, themeDef.fontUi) : themeDef.fontUi,
    fontMono: fontMonoPinned ? str(payload.fontMono, themeDef.fontMono) : themeDef.fontMono,
    fontUiPinned,
    fontMonoPinned,
    surfaceColorPinned,
    iconPackPinned,
    density: oneOf(payload.density, DENSITIES, DEFAULT_SETTINGS.density),
    fontSize: oneOf(payload.fontSize, FONT_SIZES, DEFAULT_SETTINGS.fontSize),
    surfaceColor: surfaceColorPinned ? surfaceColor : themeDef.surfaceColor,
    codeOpacity: clampNum(payload.codeOpacity, 0, 1, DEFAULT_SETTINGS.codeOpacity),
    leftWidth: clampWidth(payload.leftWidth, DEFAULT_SETTINGS.leftWidth),
    rightWidth: clampWidth(payload.rightWidth, DEFAULT_SETTINGS.rightWidth),
    // min = DETAIL_MIN_H (140); ceiling = generous static sanity guard (real upper bound is
    // enforced at render by clampDetailH). See spec §3.
    historyDetailHeight: clampNum(
      payload.historyDetailHeight,
      140,
      2000,
      DEFAULT_SETTINGS.historyDetailHeight,
    ),
    editorSplitRatio: clampNum(
      payload.editorSplitRatio,
      0.15,
      0.85,
      DEFAULT_SETTINGS.editorSplitRatio,
    ),
    layout: serializeLayout(parseLayout(strOr(payload.layout, DEFAULT_SETTINGS.layout))),
    sidebarCollapsed: bool(payload.sidebarCollapsed, DEFAULT_SETTINGS.sidebarCollapsed),
    explorerCollapsed: bool(payload.explorerCollapsed, DEFAULT_SETTINGS.explorerCollapsed),
    cardTitle: oneOf(payload.cardTitle, CARD_FIELDS, DEFAULT_SETTINGS.cardTitle),
    cardSubtitle: cardSubtitleFrom(payload),
    cardDetail: oneOf(payload.cardDetail, CARD_FIELDS, DEFAULT_SETTINGS.cardDetail),
    cardLayoutRev: DEFAULT_SETTINGS.cardLayoutRev,
    sessionSort: oneOf(payload.sessionSort, SESSION_SORTS, DEFAULT_SETTINGS.sessionSort),
    sessionGroupByProject: bool(
      payload.sessionGroupByProject,
      DEFAULT_SETTINGS.sessionGroupByProject,
    ),
    // Pre-project entries were absolute folder paths; ids and 'standalone' never hold a separator.
    collapsedProjects: strArr(payload.collapsedProjects).filter((k) => !/[\\/]/.test(k)),
    sidebarAgentsView: coerceAgentsView(payload.sidebarAgentsView),
    sidebarSpacesView: coerceSpacesView(payload.sidebarSpacesView),
    shortcuts: strMap(payload.shortcuts),
    askOsOpen: bool(payload.askOsOpen, DEFAULT_SETTINGS.askOsOpen),
    defaultAgentId: strOr(payload.defaultAgentId, DEFAULT_SETTINGS.defaultAgentId),
    restoreSessions: bool(payload.restoreSessions, DEFAULT_SETTINGS.restoreSessions),
    autoSwitchSession: bool(payload.autoSwitchSession, DEFAULT_SETTINGS.autoSwitchSession),
    confirmCloseRunning: bool(payload.confirmCloseRunning, DEFAULT_SETTINGS.confirmCloseRunning),
    animationsEnabled: bool(payload.animationsEnabled, DEFAULT_SETTINGS.animationsEnabled),
    reduceMotion: bool(payload.reduceMotion, DEFAULT_SETTINGS.reduceMotion),
    wordWrap: bool(payload.wordWrap, DEFAULT_SETTINGS.wordWrap),
    editorMinimap: bool(payload.editorMinimap, DEFAULT_SETTINGS.editorMinimap),
    editorChangeMarkers: bool(payload.editorChangeMarkers, DEFAULT_SETTINGS.editorChangeMarkers),
    htmlDefaultView: oneOf(
      payload.htmlDefaultView,
      HTML_DEFAULT_VIEWS,
      DEFAULT_SETTINGS.htmlDefaultView,
    ),
    autoSave: oneOf(payload.autoSave, AUTO_SAVE_MODES, DEFAULT_SETTINGS.autoSave),
    autoSaveDelay: Math.round(
      clampNum(
        payload.autoSaveDelay,
        AUTO_SAVE_DELAY_MIN,
        AUTO_SAVE_DELAY_MAX,
        DEFAULT_SETTINGS.autoSaveDelay,
      ),
    ),
    // Seeded from the theme when ABSENT, respected when present: the pin flag is only set by the
    // Appearance controls, so keying on it would discard any other writer's choice. A pack that
    // came with a removed theme is no choice, so it follows the theme unless pinned.
    iconPack:
      retiredTheme && !iconPackPinned
        ? themeDef.iconPack
        : oneOf(payload.iconPack, ICON_PACKS, themeDef.iconPack),
    diffSideBySide: bool(payload.diffSideBySide, DEFAULT_SETTINGS.diffSideBySide),
    rightPaneTab: oneOf(payload.rightPaneTab, RIGHT_PANE_TABS, DEFAULT_SETTINGS.rightPaneTab),
    reviewIgnoreWhitespace: bool(
      payload.reviewIgnoreWhitespace,
      DEFAULT_SETTINGS.reviewIgnoreWhitespace,
    ),
    terminalFontSize: clampNum(payload.terminalFontSize, 8, 32, DEFAULT_SETTINGS.terminalFontSize),
    editorFontSize: clampNum(payload.editorFontSize, 8, 32, DEFAULT_SETTINGS.editorFontSize),
    osAttention: bool(payload.osAttention, DEFAULT_SETTINGS.osAttention),
    menuBarIcon: bool(payload.menuBarIcon, DEFAULT_SETTINGS.menuBarIcon),
    updateChannel: oneOf(payload.updateChannel, UPDATE_CHANNELS, DEFAULT_SETTINGS.updateChannel),
    autoResume: oneOf(
      payload.autoResume,
      AUTO_RESUME_MODES,
      (typeof payload.autoResumeOnLimit === 'string'
        ? LEGACY_AUTO_RESUME[payload.autoResumeOnLimit]
        : undefined) ?? DEFAULT_SETTINGS.autoResume,
    ),
    autoResumeMarginMs: Math.round(
      clampNum(payload.autoResumeMarginMs, 0, 900_000, DEFAULT_SETTINGS.autoResumeMarginMs),
    ),
    autoResumeMaxAttempts: Math.round(
      clampNum(payload.autoResumeMaxAttempts, 1, 5, DEFAULT_SETTINGS.autoResumeMaxAttempts),
    ),
    autoResumeMessage: resumeMessage(payload.autoResumeMessage),
    autoResumeVerifyMs: Math.round(
      clampNum(payload.autoResumeVerifyMs, 30_000, 600_000, DEFAULT_SETTINGS.autoResumeVerifyMs),
    ),
    autoRelaunchStale: bool(payload.autoRelaunchStale, DEFAULT_SETTINGS.autoRelaunchStale),
    trackCwd: bool(payload.trackCwd, DEFAULT_SETTINGS.trackCwd),
    // A retired `multiRepoPicker: false` migrates to the active-repo view (spec §13 D4).
    changesView: oneOf(
      payload.changesView,
      CHANGES_VIEWS,
      payload.changesView === undefined && payload.multiRepoPicker === false
        ? 'active'
        : DEFAULT_SETTINGS.changesView,
    ),
    scrollbackPersistence: bool(
      payload.scrollbackPersistence,
      DEFAULT_SETTINGS.scrollbackPersistence,
    ),
    networkBindHost:
      str(payload.networkBindHost, DEFAULT_SETTINGS.networkBindHost).trim().slice(0, 64) ||
      DEFAULT_SETTINGS.networkBindHost,
    networkPort: Math.round(clampNum(payload.networkPort, 0, 65535, DEFAULT_SETTINGS.networkPort)),
    networkSelfName: strOr(payload.networkSelfName, DEFAULT_SETTINGS.networkSelfName)
      .trim()
      .slice(0, 64),
    logging: bool(payload.logging, DEFAULT_SETTINGS.logging),
    logLevel: oneOf(payload.logLevel, LOG_LEVELS, DEFAULT_SETTINGS.logLevel),
    conduitMcp: bool(payload.conduitMcp, DEFAULT_SETTINGS.conduitMcp),
    // A v0.50 file has only the boolean mcpTools; it migrates once and is never written back.
    mcpToolPolicy: coerceGlobalPolicy(payload.mcpToolPolicy, payload.mcpTools),
    mcpToolPolicyByCli: coerceCliLayers(payload.mcpToolPolicyByCli) ?? {},
    mcpInstallSuggest: bool(payload.mcpInstallSuggest, DEFAULT_SETTINGS.mcpInstallSuggest),
    mcpInstallPromptDismissed: coerceInstallDismissals(payload.mcpInstallPromptDismissed),
    mcpGateMigrated: bool(payload.mcpGateMigrated, DEFAULT_SETTINGS.mcpGateMigrated),
  };
}

/**
 * Restore settings from a blob, merging onto DEFAULT_SETTINGS so missing or
 * malformed fields fall back to defaults and unknown keys are dropped.
 */
export function restoreSettings(blob: string | undefined): AppSettings {
  return coerceSettings(parse(blob));
}

function parse(blob: string | undefined): Record<string, unknown> {
  if (!blob) return {};
  try {
    const parsed = JSON.parse(blob);
    if (
      parsed &&
      parsed.version === VERSION &&
      parsed.settings &&
      typeof parsed.settings === 'object'
    ) {
      return parsed.settings as Record<string, unknown>;
    }
  } catch {
    /* missing or malformed */
  }
  return {};
}
