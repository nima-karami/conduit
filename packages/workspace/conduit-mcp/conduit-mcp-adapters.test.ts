import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  adapterFor,
  MCP_ADAPTERS,
  type McpAdapter,
  modelArgs,
  notifiable,
  queuesMidTurn,
} from './adapters';
import { NOTICE_ECHO_ROWS, type ScreenSnapshot, screenVerdict } from './screen-verdict';

const SCREENS = path.join(__dirname, '../../../test/fixtures/conduit-mcp/screens');
function screen(name: string): ScreenSnapshot {
  const j = JSON.parse(fs.readFileSync(path.join(SCREENS, `${name}.json`), 'utf8')) as {
    lines: string[];
    cursorY: number;
    cursorX: number;
    cursorRowStyles: string;
  };
  return {
    lines: j.lines,
    cursorY: j.cursorY,
    cursorX: j.cursorX,
    cursorRowStyles: j.cursorRowStyles,
  };
}
/** A snapshot whose cursor row is plain text with the cursor after it, unless told otherwise. */
function snap(
  lines: readonly string[],
  cursorY: number,
  opts: { cursorX?: number; styles?: string } = {},
): ScreenSnapshot {
  const row = lines[cursorY] ?? '';
  return {
    lines,
    cursorY,
    cursorX: opts.cursorX ?? row.length,
    cursorRowStyles: opts.styles ?? '.'.repeat(row.length),
  };
}
function adapter(id: McpAdapter['id']): McpAdapter {
  const a = MCP_ADAPTERS.find((x) => x.id === id);
  if (!a) throw new Error(`no adapter ${id}`);
  return a;
}
const claude = adapter('claude');
const codex = adapter('codex').screen;
const NOTICE = '[conduit] New messages for you. Use the conduit read_inbox tool.';

// These fixtures use row shapes from the Codex 0.179.0 source with invented questions.
describe('Codex questions block notices', () => {
  it.each(['codex-question', 'codex-mcp-form'])('%s blocks with either cue visible', (name) => {
    const { lines, cursorY } = screen(name);
    const header = [lines[0]];
    const footer = lines.slice(-2);
    for (const answer of ['  › ', '  › ***']) {
      const full = lines.map((row, index) => (index === cursorY ? answer : row));
      expect(screenVerdict(codex, snap(full, cursorY))).toBe('blocking');
      expect(screenVerdict(codex, snap([...header, answer], 1))).toBe('blocking');
      expect(screenVerdict(codex, snap([answer, ...footer], 0))).toBe('blocking');
    }
  });

  it('blocks on the API key entry screen', () => {
    expect(screenVerdict(codex, screen('codex-api-key'))).toBe('blocking');
  });

  it.each([
    '  Enter your Amazon Bedrock API key.',
    '  Bedrock API key: ••x',
    '  Enter your AWS access keys.',
    '  AWS access key ID: example',
    '> AWS secret access key: ••x',
    '  AWS session token (optional): ••x',
  ])('recognizes the sign-in row %s on its own', (row) => {
    expect(screenVerdict(codex, snap([row], 0))).toBe('blocking');
  });

  it.each([
    ['Linux', '^j to submit answer | esc to interrupt', '^d to decline | esc to cancel'],
    ['Windows', 'ctrl+j to submit answer | esc to interrupt', 'alt+d to decline | esc to cancel'],
  ])('recognizes %s submit and decline keys', (_, question, form) => {
    for (const footer of [question, form]) {
      expect(screenVerdict(codex, snap(['  › ', `  ${footer}`], 0))).toBe('blocking');
    }
  });

  it('recognizes a validation footer wrapped before the field navigation and decline keys', () => {
    const lines = [
      '  › ***',
      '  Enter a valid value. | enter to submit answer',
      '  ⌃p / ⌃n change field | f6 to decline | esc to cancel',
    ];
    expect(screenVerdict(codex, snap(lines, 0))).toBe('blocking');
  });

  it('allows notices when ordinary output contains words from the question screens', () => {
    const lines = [
      '  Question 1/2 is about names',
      'See Question 1/2',
      '  press enter to submit',
      '  API key',
      '› ',
    ];
    expect(screenVerdict(codex, snap(lines, 4))).toBe('empty-input');
  });
});

describe('adapterFor', () => {
  const def = (id: string, command: string) => ({ id, command });
  it('matches by command leaf', () => {
    expect(adapterFor(def('cli:claude', 'C:/x/claude.exe'), { e2e: false })?.id).toBe('claude');
    expect(adapterFor(def('cli:codex', '/usr/bin/codex'), { e2e: false })?.id).toBe('codex');
    expect(adapterFor(def('a', 'C:\\bin\\cursor-agent.cmd'), { e2e: false })?.id).toBe('cursor');
    expect(adapterFor(def('b', 'agent'), { e2e: false })?.id).toBe('cursor');
  });
  it('the fake adapter matches its id only under e2e', () => {
    expect(adapterFor(def('e2e-fake-mcp', 'node'), { e2e: true })?.id).toBe('fake');
    expect(adapterFor(def('e2e-fake-mcp', 'node'), { e2e: false })).toBeUndefined();
  });
  it('a plain shell has no adapter', () => {
    expect(adapterFor(def('shell:pwsh', 'pwsh.exe'), { e2e: true })).toBeUndefined();
  });
  it('wiring kinds and notifiability', () => {
    expect(claude.wiring).toBe('mcp-config-flag');
    expect(adapter('fake').wiring).toBe('mcp-config-flag');
    expect(adapter('codex').wiring).toBe('codex-c-flags');
    expect(adapter('cursor').wiring).toBe('cursor-global');
    expect(notifiable(claude)).toBe(true);
    expect(notifiable(adapter('fake'))).toBe(true);
    expect(notifiable(adapter('codex'))).toBe(true);
    expect(notifiable(adapter('cursor'))).toBe(true);
  });
});

// Captured with cell styles: docs/runs/2026-10-26-conduit-mcp/placeholder-cells.md.
describe('screenVerdict drops a measured placeholder', () => {
  it.each([
    ['claude-suggestion', 'claude', 'empty-input'],
    ['claude-typed', 'claude', 'unknown'],
    ['codex-placeholder', 'codex', 'empty-input'],
    ['codex-typed', 'codex', 'unknown'],
  ] as const)('%s → %s', (name, id, want) => {
    expect(screenVerdict(adapter(id).screen, screen(name))).toBe(want);
  });

  it('the fixtures are what they claim: faint suggestion at the cursor, typed text not faint', () => {
    const s = screen('claude-suggestion');
    expect(s.lines[s.cursorY]).toMatch(/^❯\syes, go ahead$/);
    expect(s.cursorRowStyles).toMatch(/^\.\.d+$/);
    expect(s.cursorX).toBe(2);
    const t = screen('codex-typed');
    expect(t.lines[t.cursorY]).toBe('› Summarize recent commits');
    expect(t.cursorRowStyles).toMatch(/^\.+$/);
  });

  it("Claude's first-paint Try placeholder (faint words, plain gaps) is empty-input", () => {
    const s = screen('claude-idle-placeholder');
    expect(s.lines[s.cursorY]).toMatch(/^❯\sTry "fix lint errors"$/);
    expect(s.cursorRowStyles).toBe('..ddd.dddd.dddd.ddddddd');
    expect(screenVerdict(claude.screen, s)).toBe('empty-input');
  });

  it("a placeholder's words typed for real are input", () => {
    expect(screenVerdict(codex, snap(['› Write tests for @filename'], 0))).toBe('unknown');
    expect(screenVerdict(claude.screen, snap(['❯ Try "fix lint errors"'], 0))).toBe('unknown');
  });

  it('a faint run counts only with the cursor parked at its start', () => {
    const row = ['❯ yes, go ahead'];
    const styles = '..ddddddddddddd';
    expect(screenVerdict(claude.screen, snap(row, 0, { cursorX: 2, styles }))).toBe('empty-input');
    expect(screenVerdict(claude.screen, snap(row, 0, { cursorX: 15, styles }))).toBe('unknown');
    expect(screenVerdict(claude.screen, snap(row, 0, { cursorX: 0, styles }))).toBe('unknown');
  });

  it('typed text after a faint run is still input', () => {
    const s = snap(['❯ yes, go ahead'], 0, { cursorX: 2, styles: '..dddddddddd...' });
    expect(screenVerdict(claude.screen, s)).toBe('unknown');
  });

  it('a faint run that does not follow a bare prompt is input', () => {
    const s = snap(['❯ fix yes, go ahead'], 0, { cursorX: 6, styles: '......ddddddddddddd' });
    expect(screenVerdict(claude.screen, s)).toBe('unknown');
  });

  // Measured: chips draw plain (Claude) or coloured (Codex), with the cursor after them. Even a
  // faint chip must not read as empty: the cursor isn't parked at its start.
  it.each([
    ['claude paste chip', '❯ [Pasted text #1 +29 lines]', 28, '.'.repeat(28)],
    ['claude paste chip drawn faint', '❯ [Pasted text #1 +29 lines]', 28, `..${'d'.repeat(26)}`],
    ['codex image chip', '› [Image #1]', 12, '.'.repeat(12)],
    ['codex image chip drawn faint', '› [Image #1]', 12, `..${'d'.repeat(10)}`],
  ] as const)('a draft holding a %s is never empty-input', (_, row, cursorX, styles) => {
    const patterns = row.startsWith('❯') ? claude.screen : codex;
    expect(screenVerdict(patterns, snap([row], 0, { cursorX, styles }))).toBe('unknown');
  });

  it('the echo check reads the row text', () => {
    const s = screen('claude-suggestion');
    const lines = [...s.lines];
    lines[s.cursorY] = `❯ ${NOTICE}`;
    expect(screenVerdict(claude.screen, snap(lines, s.cursorY), NOTICE)).toBe('notice-echoed');
  });

  it('an adapter without a placeholder style keeps faint cells', () => {
    const fake = adapter('fake').screen;
    const s = snap(['fake❯ x'], 0, { cursorX: 6, styles: '......d' });
    expect(screenVerdict(fake, s)).toBe('unknown');
  });
});

describe('Claude > prompt (v2.1.318)', () => {
  it('> empty row is empty-input', () => {
    expect(screenVerdict(claude.screen, snap(['> '], 0))).toBe('empty-input');
  });

  it('> with a dim placeholder is empty-input', () => {
    const row = '> Try "refactor <filepath>"';
    // Cursor at the start of the faint placeholder text.
    const styles = '.'.repeat(2) + 'd'.repeat(row.length - 2);
    expect(screenVerdict(claude.screen, snap([row], 0, { cursorX: 2, styles }))).toBe(
      'empty-input',
    );
  });

  it('> with the same text typed for real is not empty-input', () => {
    expect(screenVerdict(claude.screen, snap(['> Try "refactor <filepath>"'], 0))).toBe('unknown');
  });

  it('> with a non-dim quoted Try hint and cursor at its start is empty-input', () => {
    const row = '> Try "fix lint errors"';
    expect(screenVerdict(claude.screen, snap([row], 0, { cursorX: 2 }))).toBe('empty-input');
  });

  it('> with the same hint but cursor after it is not empty-input', () => {
    const row = '> Try "fix lint errors"';
    expect(screenVerdict(claude.screen, snap([row], 0, { cursorX: row.length }))).toBe('unknown');
  });

  it('> text that looks like a hint but has extra words is not empty-input', () => {
    expect(screenVerdict(claude.screen, snap(['> Try "x" and more'], 0, { cursorX: 2 }))).toBe(
      'unknown',
    );
  });

  it('> non-quoted placeholder text is not empty-input', () => {
    expect(screenVerdict(claude.screen, snap(['> go ahead'], 0, { cursorX: 2 }))).toBe('unknown');
  });

  it('> numbered menu is blocking', () => {
    expect(screenVerdict(claude.screen, snap(['> 1. Yes'], 0))).toBe('blocking');
  });

  it('the previous ❯ prompt rows still pass', () => {
    expect(screenVerdict(claude.screen, snap(['❯ '], 0))).toBe('empty-input');
    expect(screenVerdict(claude.screen, snap(['❯ 1. Yes'], 0))).toBe('blocking');
  });
});

describe('screenVerdict on the S0 screens', () => {
  it.each([
    ['claude-idle', 'empty-input'],
    ['claude-idle-placeholder', 'empty-input'],
    ['claude-permission', 'blocking'],
    ['claude-trust', 'blocking'],
  ])('%s → %s', (name, want) => {
    expect(screenVerdict(claude.screen, screen(name))).toBe(want);
  });

  it('the permission dialog is found far below the cursor', () => {
    const s = screen('claude-permission');
    expect(s.cursorY).toBe(7);
    const footer = s.lines.findIndex((l) => l.includes('Esc to cancel'));
    expect(footer - s.cursorY).toBeGreaterThan(NOTICE_ECHO_ROWS + 10);
  });

  it('old prompt text above the cursor is not empty-input', () => {
    const s = screen('claude-idle');
    expect(s.lines[5]).toMatch(/^❯\sUse the Bash tool/);
    expect(screenVerdict(claude.screen, snap(s.lines, 5))).toBe('unknown');
  });

  it('a typed notice on the cursor row is notice-echoed', () => {
    const s = screen('claude-idle');
    const lines = [...s.lines];
    lines[13] = `❯ ${NOTICE}`;
    expect(screenVerdict(claude.screen, snap(lines, 13), NOTICE)).toBe('notice-echoed');
    expect(screenVerdict(claude.screen, snap(lines, 13))).toBe('unknown');
  });

  it('a notice wrapped across rows at 40 cols is still notice-echoed', () => {
    const s = screen('claude-idle');
    const typed = `❯ ${NOTICE}`;
    const lines = [...s.lines];
    lines[12] = typed.slice(0, 40);
    lines[13] = typed.slice(40);
    expect(screenVerdict(claude.screen, snap(lines, 13), NOTICE)).toBe('notice-echoed');
  });

  it('a notice elsewhere on screen is not an echo', () => {
    const s = screen('claude-idle');
    const lines = [...s.lines];
    lines[5] = `❯ ${NOTICE}`;
    expect(screenVerdict(claude.screen, { ...s, lines }, NOTICE)).toBe('empty-input');
  });

  it('a blocking footer anywhere beats an echo', () => {
    const s = screen('claude-idle');
    const lines = [...s.lines];
    lines[13] = `❯ ${NOTICE}`;
    lines[30] = ' Esc to cancel · Tab to amend';
    expect(screenVerdict(claude.screen, snap(lines, 13), NOTICE)).toBe('blocking');
  });

  it('codex idle composer is empty-input; typed text and old rows are not', () => {
    const s = screen('codex-idle');
    expect(screenVerdict(codex, s)).toBe('empty-input');
    expect(screenVerdict(codex, snap(['› '], 0))).toBe('empty-input');
    expect(screenVerdict(codex, snap(['› fix the build'], 0))).toBe('unknown');
    expect(screenVerdict(codex, snap(s.lines, 0))).toBe('unknown');
    const lines = [...s.lines];
    lines[s.cursorY] = `› ${NOTICE}`;
    expect(screenVerdict(codex, snap(lines, s.cursorY), NOTICE)).toBe('notice-echoed');
  });

  it('codex approval footer is blocking', () => {
    const s = snap(['  Press enter to confirm or esc to cancel'], 0);
    expect(screenVerdict(codex, s)).toBe('blocking');
  });

  it('codex trust footer is blocking', () => {
    const s = snap(['  Trust this folder?', '', '  enter continue · esc quit'], 0);
    expect(screenVerdict(codex, s)).toBe('blocking');
  });

  it('the fake agent prompt is empty-input', () => {
    const fake = adapter('fake').screen;
    expect(screenVerdict(fake, snap(['hello', 'fake❯ '], 1))).toBe('empty-input');
    expect(screenVerdict(fake, snap(['Esc to cancel', 'fake❯ '], 1))).toBe('blocking');
  });

  it('null patterns → unknown', () => {
    expect(screenVerdict(null, screen('claude-suggestion'), NOTICE)).toBe('unknown');
    expect(screenVerdict(null, screen('claude-idle'), NOTICE)).toBe('unknown');
  });
});

describe('Cursor screens (S0 captures; input row located by inputRow)', () => {
  const cursor = adapter('cursor');
  it.each([
    ['cursor-idle-startup', 'empty-input'],
    ['cursor-idle-after-turn', 'empty-input'],
    ['cursor-draft', 'unknown'],
    ['cursor-notice-draft', 'unknown'],
    ['cursor-trust', 'blocking'],
    ['cursor-tool-approval', 'blocking'],
    ['cursor-mid-turn', 'unknown'],
    ['cursor-idle-stale-input-row-far-above', 'unknown'],
  ])('%s → %s', (name, want) => {
    expect(screenVerdict(cursor.screen, screen(name))).toBe(want);
  });

  it('the cursor parks below the input row, on a blank row', () => {
    const s = screen('cursor-idle-after-turn');
    const row = s.lines.findLastIndex((l) => /^\s*→/.test(l));
    expect(s.cursorY - row).toBeGreaterThan(NOTICE_ECHO_ROWS);
    expect(s.lines[s.cursorY].trim()).toBe('');
  });

  it('mid-turn: the empty → row is on screen, but the ctrl+c suffix keeps it closed', () => {
    const s = screen('cursor-mid-turn');
    expect(s.lines.some((l) => /^\s*→\s*Add a follow-up/.test(l))).toBe(true);
    expect(screenVerdict(cursor.screen, s)).toBe('unknown');
  });

  it('the notice typed on the input row is echoed although the cursor parks far below', () => {
    expect(screenVerdict(cursor.screen, screen('cursor-notice-draft'), NOTICE)).toBe(
      'notice-echoed',
    );
  });

  it('a notice wrapped downward over the 3 rows from the input row is echoed', () => {
    expect(screenVerdict(cursor.screen, screen('cursor-notice-wrapped-draft'), NOTICE)).toBe(
      'notice-echoed',
    );
  });

  it('a draft that is not the notice is not echoed', () => {
    expect(screenVerdict(cursor.screen, screen('cursor-draft'), NOTICE)).toBe('unknown');
  });
});

describe('a Claude notice wrapped over the 3 rows ending at the cursor', () => {
  it('still reads notice-echoed', () => {
    const s = screen('claude-idle');
    const lines = [...s.lines];
    lines[s.cursorY - 2] = `❯ ${NOTICE.slice(0, 24)}`;
    lines[s.cursorY - 1] = `  ${NOTICE.slice(24, 48)}`;
    lines[s.cursorY] = `  ${NOTICE.slice(48)}`;
    expect(screenVerdict(claude.screen, { ...s, lines }, NOTICE)).toBe('notice-echoed');
  });
});

describe('brief support', () => {
  it('claude reads through --add-dir; the rest read in place', () => {
    expect(adapter('claude').brief).toEqual({ readAccess: 'add-dir' });
    for (const id of ['codex', 'cursor', 'fake'] as const) {
      expect(adapter(id).brief).toEqual({ readAccess: 'none' });
    }
  });
});

describe('midTurn (CON-172)', () => {
  it('midTurn: claude and codex queue, cursor and fake hold', () => {
    expect(adapter('claude').midTurn).toBe('queues');
    expect(adapter('codex').midTurn).toBe('queues');
    expect(adapter('cursor').midTurn).toBe('holds');
    expect(adapter('fake').midTurn).toBe('holds');
  });

  it('fake-queue matches e2e-fake-mcp-queue only under e2e', () => {
    const def = { id: 'e2e-fake-mcp-queue', command: 'node' };
    expect(adapterFor(def, { e2e: true })?.id).toBe('fake-queue');
    expect(adapterFor(def, { e2e: false })).toBeUndefined();
    expect(adapter('fake-queue').midTurn).toBe('queues');
    expect(adapter('fake-queue').screen).toEqual(adapter('fake').screen);
  });

  it.each([
    ['claude-mid-turn', 'claude'],
    ['claude-background-agents', 'claude'],
    ['codex-mid-turn', 'codex'],
  ] as const)('%s → empty-input', (name, id) => {
    expect(screenVerdict(adapter(id).screen, screen(name))).toBe('empty-input');
  });

  it('queuesMidTurn(null) is false', () => {
    expect(queuesMidTurn(null)).toBe(false);
    expect(queuesMidTurn(adapter('claude'))).toBe(true);
    expect(queuesMidTurn(adapter('cursor'))).toBe(false);
  });
});

describe('modelArgs (CON-148)', () => {
  it('maps each adapter to its CLI flag, and to null when the CLI takes no model here', () => {
    expect(modelArgs('claude', 'opus')).toEqual(['--model', 'opus']);
    expect(modelArgs('cursor', 'grok')).toEqual(['--model', 'grok']);
    expect(modelArgs('codex', 'gpt-6.1-terra')).toEqual(['-m', 'gpt-6.1-terra']);
    expect(modelArgs('fake', 'x')).toBeNull();
    expect(modelArgs(undefined, 'x')).toBeNull();
  });
});
