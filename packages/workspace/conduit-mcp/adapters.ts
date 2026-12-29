import { commandLeaf } from '../agents/launch-args';
import type { AgentDefinition } from '../types';

export type McpAdapterId = 'claude' | 'codex' | 'cursor' | 'fake' | 'fake-queue';
export interface ScreenPatterns {
  /** Matched on every viewport row. */
  blocking: readonly RegExp[];
  /**
   * The bare prompt, matched on the input row once a placeholder is dropped (screenVerdict).
   * [] ⇒ never 'empty-input' ⇒ pull-only.
   */
  emptyInput: readonly RegExp[];
  /** Locates the input box when the cursor parks away from it; see screen-verdict.ts. */
  inputRow?: { pattern: RegExp; maxAbove: number };
  /** How the CLI draws its input placeholder and suggested prompt; absent ⇒ never dropped. */
  placeholder?: 'dim';
  /**
   * Hint text the CLI draws without dim (Claude's startup `Try "…"`), dropped only when the cursor
   * sits at its start: nobody types that exact quoted form and then homes the cursor to it.
   * Matched against the text from the cursor to the end of the row.
   */
  placeholderText?: RegExp;
  /**
   * Where the input box starts, for keeping it out of terminal link detection, when `inputRow`
   * doesn't already say (spec 2026-10-27-input-box-links §3).
   */
  inputBox?: { pattern: RegExp; maxAbove: number; minPredictionRows?: number };
  /**
   * The first row of a submitted prompt echoed into history, matched when its first cell is dim; the
   * echo runs on through the indented rows below it (spec 2026-10-27-input-box-links §2).
   */
  promptEcho?: RegExp;
}
// Brief support: docs/specs/archive/2026-10-26-conduit-role-brief.md §3.2
export interface BriefSupport {
  readAccess: 'add-dir' | 'none';
}
export type McpWiringKind = 'mcp-config-flag' | 'codex-c-flags' | 'cursor-global';
export interface McpAdapter {
  id: McpAdapterId;
  /** commandLeaf() values */
  leaves: readonly string[];
  /** Agent-definition ids */
  ids: readonly string[];
  wiring: McpWiringKind;
  /** null ⇒ pull-only */
  screen: ScreenPatterns | null;
  /** Screens that require a person or opener to answer before work can continue. */
  startupPrompts?: readonly RegExp[];
  e2eOnly: boolean;
  brief: BriefSupport | null;
  /** 'queues': typed input mid-turn is queued, so a notice may go in while busy. see docs/runs/2026-11-09-con172/measure.md */
  midTurn: 'queues' | 'holds';
}

const FAKE_SCREEN: ScreenPatterns = { blocking: [/Esc to cancel/], emptyInput: [/^fake❯\s*$/] };
// Codex writes modifier glyphs on Mac, caret control keys on Linux and named modifiers on Windows.
const CODEX_MODIFIED_KEY = /(?:[⌃⌥⇧⌘^]|(?:ctrl|alt|shift|super)\+)\S+/.source;

// Patterns come from the captured screens in test/fixtures/conduit-mcp/screens/
// (docs/runs/2026-10-25-conduit-mcp/s0-screens.md). Claude renders the space after ❯ as U+00A0,
// hence \s rather than a literal space. Placeholder styles: docs/runs/2026-10-26-conduit-mcp/
// placeholder-cells.md.
export const MCP_ADAPTERS: readonly McpAdapter[] = [
  {
    id: 'claude',
    startupPrompts: [
      /trust.*(folder|workspace)/i,
      /permission.*(allow|approve)/i,
      /continuing automatically at/i,
      /^\s*[❯>]\s*\d+\.\s/,
    ],
    leaves: ['claude'],
    ids: [],
    wiring: 'mcp-config-flag',
    screen: {
      blocking: [/Esc to cancel/, /^\s*[❯>]\s*\d+\.\s/],
      emptyInput: [/^\s*[❯>]\s*$/],
      placeholder: 'dim',
      placeholderText: /^Try "[^"\r\n]*"\s*$/,
    },
    e2eOnly: false,
    brief: { readAccess: 'add-dir' },
    midTurn: 'queues',
  },
  {
    // Idle row measured in Conduit (fixture codex-idle). An approval replaces the composer, so it
    // never reads as empty.
    id: 'codex',
    startupPrompts: [
      /trust.*(folder|workspace|directory)/i,
      /enter continue · esc quit/i,
      /enter to confirm or esc to cancel/i,
      /continuing automatically at/i,
    ],
    leaves: ['codex'],
    ids: [],
    wiring: 'codex-c-flags',
    screen: {
      blocking: [
        /enter continue · esc quit/i,
        /enter to confirm or esc to cancel/i,
        // The answer row uses the composer's prompt sign, even when the composer is gone.
        /^\s*Question \d+\/\d+(?: \(.*| ·(?: .*)?)?\s*$/,
        /^\s*page \d+\/\d+ ·(?: .*)?\s*$/,
        new RegExp(
          String.raw`^\s*(?:option \d+/\d+ \| )?(?:tab(?: or esc)? to (?:add|clear) notes \| )?(?:(?:enter|${CODEX_MODIFIED_KEY}) )+to submit (?:answer|all)(?: \| .+)?\s*$`,
        ),
        /^\s*Field \d+\/\d+(?: \(.*| ·(?: .*)?)?\s*$/,
        new RegExp(
          String.raw`^\s*(?:(?:(?:enter|${CODEX_MODIFIED_KEY}) )+to submit(?: answer| all)? \| |\S+ / \S+ change field \| )?(?:f\d+|${CODEX_MODIFIED_KEY}) to decline(?: \| .+)?\s*$`,
        ),
        /^\s*Paste or type your API key below\.\s*$/,
        /^\s*Enter your Amazon Bedrock API key\.\s*$/,
        /^\s*Bedrock API key:(?: .*)?$/,
        /^\s*Enter your AWS access keys\.\s*$/,
        /^\s*(?:> )?AWS (?:access key ID|secret access key|session token \(optional\)):(?: .*)?$/,
      ],
      emptyInput: [/^\s*›\s*$/],
      placeholder: 'dim',
      // A multi-line draft moves the cursor below the `›` row.
      // Short panes can hide both markers of a question whose answer looks like the composer.
      inputBox: { pattern: /^\s*›/, maxAbove: 8, minPredictionRows: 13 },
      // Measured: an echo's `›` is dim, the live composer's is not, and agent rows start `•`.
      promptEcho: /^›\s/,
    },
    e2eOnly: false,
    brief: { readAccess: 'none' },
    midTurn: 'queues',
  },
  {
    id: 'cursor',
    startupPrompts: [
      /trust.*(folder|workspace|directory)/i,
      /MCP Server Approval Required/i,
      /Run this (MCP tool|command)\?/i,
    ],
    leaves: ['agent', 'cursor-agent'],
    ids: [],
    // Cursor parks the cursor 5-6 rows below its `→` input row (S0, spec §3.4), so the row is
    // located by pattern; maxAbove adds a wrap allowance.
    wiring: 'cursor-global',
    screen: {
      inputRow: { pattern: /^\s*→/, maxAbove: 8 },
      emptyInput: [/^\s*→\s*(Plan, search, build anything|Add a follow-up)?\s*$/],
      blocking: [
        /Use arrow keys to navigate, Enter to select/,
        /MCP Server Approval Required/,
        /Run this (MCP tool|command)\?/,
        /^\s*→ Run \(once\) \(y\)/,
        /Esc to close\s*$/,
      ],
    },
    e2eOnly: false,
    brief: { readAccess: 'none' },
    midTurn: 'holds',
  },
  {
    id: 'fake',
    startupPrompts: [/startup approval required/i],
    leaves: [],
    ids: ['e2e-fake-mcp', 'e2e-fake-startup'],
    wiring: 'mcp-config-flag',
    screen: FAKE_SCREEN,
    e2eOnly: true,
    brief: { readAccess: 'none' },
    midTurn: 'holds',
  },
  {
    id: 'fake-queue',
    startupPrompts: [/startup approval required/i],
    leaves: [],
    ids: ['e2e-fake-mcp-queue'],
    wiring: 'mcp-config-flag',
    screen: FAKE_SCREEN,
    e2eOnly: true,
    brief: { readAccess: 'none' },
    midTurn: 'queues',
  },
];

export function adapterFor(
  def: Pick<AgentDefinition, 'id' | 'command'>,
  opts: { e2e: boolean },
): McpAdapter | undefined {
  const leaf = commandLeaf(def.command);
  return MCP_ADAPTERS.find(
    (a) => (opts.e2e || !a.e2eOnly) && (a.ids.includes(def.id) || a.leaves.includes(leaf)),
  );
}

/** Whether the adapter takes a brief at launch: its CLI can read the role file. */
export function supportsBrief(a: McpAdapter | undefined): boolean {
  if (a === undefined) return false;
  const { brief } = a;
  return brief !== null;
}

export function notifiable(a: McpAdapter): boolean {
  return a.screen !== null && a.screen.emptyInput.length > 0;
}

/**
 * The CLI's own model flag for an adapter kind; see the CON-148 amendment in
 * docs/specs/archive/2026-10-27-conduit-mcp-control-tools.md. Null when that CLI has no
 * model flag wired here, which open_session refuses. The fake adapter never takes one.
 */
export function modelArgs(kind: McpAdapterId | undefined, model: string): string[] | null {
  const flag = modelFlagOfAdapter(kind);
  return flag === undefined ? null : [flag, model];
}

function modelFlagOfAdapter(kind: McpAdapterId | undefined): string | undefined {
  switch (kind) {
    case 'claude':
    case 'cursor':
      return '--model';
    case 'codex':
      return '-m';
    case 'fake':
    case 'fake-queue':
    case undefined:
      return undefined;
  }
}

/** Whether typed input mid-turn is queued by the CLI, so a notice can go in while it is busy. */
export function queuesMidTurn(a: McpAdapter | null): boolean {
  return a?.midTurn === 'queues';
}

/**
 * The flag a definition's model goes after: the built-in adapter's own flag wins, else the
 * profile's capabilities.model_flag (flexible-agent-contracts §4.4). Undefined when neither applies.
 */
export function modelFlagOf(
  def: Pick<AgentDefinition, 'id' | 'command' | 'capabilities'>,
): string | undefined {
  return modelFlagOfAdapter(adapterFor(def, { e2e: false })?.id) ?? def.capabilities?.model_flag;
}

/** argv for a model on this definition, or null when it can't take one. */
export function modelArgsFor(
  def: Pick<AgentDefinition, 'id' | 'command' | 'capabilities'>,
  model: string,
): string[] | null {
  const flag = modelFlagOf(def);
  return flag === undefined ? null : [flag, model];
}
