type LogLevel = 'off' | 'info' | 'debug';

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
/** Active top-level tab of the right (explorer) pane. */
export type RightPaneTab = 'changes' | 'files' | 'messages';
/** VS Code `files.autoSave` modes (docs/specs/archive/2026-09-28-auto-save.md §2.2). */
export type AutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange' | 'onWindowChange';
export const AUTO_SAVE_MODES: AutoSaveMode[] = [
  'off',
  'afterDelay',
  'onFocusChange',
  'onWindowChange',
];
export const AUTO_SAVE_DELAY_DEFAULT = 1000;

/** User-facing application settings, persisted to settings.json in userData. */
export type ChangesViewMode = 'all' | 'active';

export type UpdateChannel = 'stable' | 'preview';
export const UPDATE_CHANNELS: UpdateChannel[] = ['stable', 'preview'];

export interface AppSettings {
  /** See docs/specs/archive/2026-11-03-whats-new.md §2: the update acknowledgement is host-owned. */
  lastSeenVersion?: string;
  theme: string; // theme id (see ./themes/registry.ts)
  themeOptions: ThemeOptions; // the picks a theme offers; an unpicked option takes its default
  fontMono: string; // mono font id
  fontMonoPinned: boolean;
  surfaceColorPinned: boolean;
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
  animations: boolean | null;
  wordWrap: boolean; // soft-wrap long lines in the code editor (Alt+Z toggles)
  // Minimap in the code editor. Default ON as of spec 2026-08-27-review-supercharge §5, which
  // deliberately reverses spec 2026-06-11-minimap: the change marks in the minimap are half
  // the point of Lane A, so a hidden minimap hides them.
  editorMinimap: boolean;
  autoSave: AutoSaveMode;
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
  // Behaviour: the engine starts the sessions again whose terminals were lost while they ran
  // (apps/engine/domain/sessions-return.ts). Never one that would run a command again.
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
  networkBindHost: string;
  networkPort: number;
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
  mcpInstallPromptDismissed: InstallDismissals;
  // Host-owned: the one-time pass that added the CLIs' permission rules ran (docs/specs/archive/2026-10-31-conduit-mcp-single-gate.md §3.5).
  mcpGateMigrated: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: DEFAULT_THEME,
  themeOptions: {},
  fontMono: themeById(DEFAULT_THEME).fontMono,
  fontMonoPinned: false,
  surfaceColorPinned: false,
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
  sidebarAgentsView: DEFAULT_AGENTS_VIEW,
  sidebarSpacesView: DEFAULT_SPACES_VIEW,
  shortcuts: {},
  askOsOpen: true,
  defaultAgentId: '',
  restoreSessions: true,
  autoSwitchSession: true,
  confirmCloseRunning: true,
  animations: null,
  wordWrap: false,
  editorMinimap: true,
  autoSave: 'off',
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
  autoRelaunchStale: true,
  trackCwd: true,
  changesView: 'all',
  scrollbackPersistence: true,
  networkBindHost: 'auto',
  networkPort: 47391,
  logging: true,
  logLevel: 'info',
  conduitMcp: true,
  mcpToolPolicy: coerceGlobalPolicy(undefined),
  mcpToolPolicyByCli: {},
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
  fontMono: 'reset',
  fontMonoPinned: 'reset',
  surfaceColorPinned: 'reset',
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
  sidebarAgentsView: 'reset',
  sidebarSpacesView: 'reset',
  shortcuts: 'reset',
  askOsOpen: 'reset',
  defaultAgentId: 'kept',
  restoreSessions: 'kept',
  autoSwitchSession: 'reset',
  confirmCloseRunning: 'reset',
  animations: 'reset',
  wordWrap: 'reset',
  editorMinimap: 'reset',
  autoSave: 'reset',
  diffSideBySide: 'reset',
  rightPaneTab: 'reset',
  reviewIgnoreWhitespace: 'reset',
  terminalFontSize: 'reset',
  editorFontSize: 'reset',
  osAttention: 'reset',
  menuBarIcon: 'reset',
  autoResume: 'kept',
  autoResumeMarginMs: 'kept',
  autoResumeMaxAttempts: 'kept',
  autoResumeMessage: 'kept',
  autoResumeVerifyMs: 'kept',
  autoRelaunchStale: 'kept',
  trackCwd: 'kept',
  changesView: 'reset',
  scrollbackPersistence: 'kept',
  networkBindHost: 'kept',
  networkPort: 'kept',
  // What the owner's other machines know this one by.
  logging: 'reset',
  logLevel: 'reset',
  // Which versions this computer installs is no matter of taste.
  updateChannel: 'kept',
  // Off takes agents' tools away. Only the person gives them back.
  conduitMcp: 'kept',
  mcpToolPolicy: 'kept',
  mcpToolPolicyByCli: 'kept',
  mcpInstallPromptDismissed: 'reset',
  // False runs the one-time pass again, which writes back permission rules the person deleted.
  mcpGateMigrated: 'kept',
};

/** Only what "Reset all" changes, so a window's old copy of a kept setting is never sent. */
export const resetPatch = (defaults: AppSettings): Partial<AppSettings> =>
  Object.fromEntries(
    Object.entries(defaults).filter(([key]) => ON_RESET[key as keyof AppSettings] === 'reset'),
  );

const LOG_LEVELS: LogLevel[] = ['off', 'info', 'debug'];
const AUTO_RESUME_MODES: AutoResumeMode[] = ['on', 'ask', 'off'];
/** The pre-CON-11 key's values, read once when `autoResume` is absent. */
const LEGACY_AUTO_RESUME: Record<string, AutoResumeMode> = { arm: 'on', offer: 'ask', off: 'off' };
const CHANGES_VIEWS: ChangesViewMode[] = ['all', 'active'];

const DENSITIES: Density[] = ['comfortable', 'compact'];
const FONT_SIZES: FontSize[] = ['small', 'medium', 'large', 'xlarge'];
const RIGHT_PANE_TABS: RightPaneTab[] = ['changes', 'files', 'messages'];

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
  const fontMonoPinned = bool(payload.fontMonoPinned, DEFAULT_SETTINGS.fontMonoPinned);
  const surfaceColor = surfaceColorFrom(payload, themeDef.surfaceColor);
  // Installs written before the pin flags existed carry none, so the pin is inferred from
  // the colour itself — otherwise following the theme would silently discard a custom one.
  const surfaceColorPinned = bool(
    payload.surfaceColorPinned,
    !UNCHOSEN_SURFACE_COLORS.has(surfaceColor.toLowerCase()),
  );
  return {
    ...(typeof payload.lastSeenVersion === 'string' &&
    /^\d+\.\d+\.\d+$/.test(payload.lastSeenVersion)
      ? { lastSeenVersion: payload.lastSeenVersion }
      : {}),
    theme,
    themeOptions: coerceThemeOptions(payload.themeOptions),
    fontMono: fontMonoPinned ? str(payload.fontMono, themeDef.fontMono) : themeDef.fontMono,
    fontMonoPinned,
    surfaceColorPinned,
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
    sidebarAgentsView: coerceAgentsView(payload.sidebarAgentsView),
    sidebarSpacesView: coerceSpacesView(payload.sidebarSpacesView),
    shortcuts: strMap(payload.shortcuts),
    askOsOpen: bool(payload.askOsOpen, DEFAULT_SETTINGS.askOsOpen),
    defaultAgentId: strOr(payload.defaultAgentId, DEFAULT_SETTINGS.defaultAgentId),
    restoreSessions: bool(payload.restoreSessions, DEFAULT_SETTINGS.restoreSessions),
    autoSwitchSession: bool(payload.autoSwitchSession, DEFAULT_SETTINGS.autoSwitchSession),
    confirmCloseRunning: bool(payload.confirmCloseRunning, DEFAULT_SETTINGS.confirmCloseRunning),
    animations: typeof payload.animations === 'boolean' ? payload.animations : null,
    wordWrap: bool(payload.wordWrap, DEFAULT_SETTINGS.wordWrap),
    editorMinimap: bool(payload.editorMinimap, DEFAULT_SETTINGS.editorMinimap),
    autoSave: oneOf(payload.autoSave, AUTO_SAVE_MODES, DEFAULT_SETTINGS.autoSave),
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
    logging: bool(payload.logging, DEFAULT_SETTINGS.logging),
    logLevel:
      payload.logLevel === 'trace'
        ? 'debug'
        : oneOf(payload.logLevel, LOG_LEVELS, DEFAULT_SETTINGS.logLevel),
    conduitMcp: bool(payload.conduitMcp, DEFAULT_SETTINGS.conduitMcp),
    // A v0.50 file has only the boolean mcpTools; it migrates once and is never written back.
    mcpToolPolicy: coerceGlobalPolicy(payload.mcpToolPolicy, payload.mcpTools),
    mcpToolPolicyByCli: coerceCliLayers(payload.mcpToolPolicyByCli) ?? {},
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
