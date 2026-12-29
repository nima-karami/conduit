import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MCP_ADAPTERS } from '../conduit-mcp/adapters';
import { screenVerdict } from '../conduit-mcp/screen-verdict';
import {
  cursorInInputBox,
  type InputBoxOpts,
  inPromptEcho,
  inputBoxPrompt,
  inputBoxTop,
  type RowView,
} from './input-box-rows';

const SCREENS = path.join(__dirname, '../../../test/fixtures/conduit-mcp/screens');
interface Fixture {
  lines: string[];
  cursorY: number;
  cols?: number;
}
const fixture = (name: string): Fixture =>
  JSON.parse(fs.readFileSync(path.join(SCREENS, `${name}.json`), 'utf8')) as Fixture;

const screenOf = (id: string) => {
  const a = MCP_ADAPTERS.find((x) => x.id === id);
  if (!a) throw new Error(id);
  return a.screen;
};

/** The fixture as a buffer whose viewport starts at row `base` (rows above it are scrollback). */
function topOf(f: Fixture, prompt?: InputBoxOpts['prompt'], base = 0): number | null {
  const rows = f.lines.length;
  const cols = f.cols ?? Math.max(...f.lines.map((l) => l.length));
  return inputBoxTop((y) => plain(y >= base ? f.lines[y - base] : 'scrollback'), base + f.cursorY, {
    cols,
    rows,
    prompt,
  });
}

/** A row with no styles: what every unstyled fixture row is. */
const plain = (text: string | undefined): RowView | undefined =>
  text === undefined ? undefined : { text, bg0: '', dim0: false, bgLast: '' };

const RULE = '─'.repeat(40);
const synth = (lines: string[], cursorY: number): Fixture => ({ lines, cursorY, cols: 40 });

describe('inputBoxTop — Claude ruled box (no identity)', () => {
  it.each([
    ['claude-typed', 26],
    ['claude-idle-placeholder', 5],
    ['claude-suggestion', 26],
  ])('%s → the top rule (row %i)', (name, want) => {
    expect(topOf(fixture(name))).toBe(want);
  });

  it('is in buffer rows, so scrollback above the viewport shifts it', () => {
    expect(topOf(fixture('claude-typed'), undefined, 500)).toBe(526);
  });

  it.each(['claude-permission', 'claude-trust'])(
    '%s (a dialog replaced the box) → null',
    (name) => {
      expect(topOf(fixture(name))).toBeNull();
    },
  );

  it('wrapped multi-line input: the cursor on a lower input row still finds the top rule', () => {
    const f = synth(['● out', '', RULE, '❯ one', '  two', '  three', RULE, '  status'], 5);
    expect(topOf(f)).toBe(2);
  });

  it('the nearest rule above the cursor is the box, not a rule in output above it', () => {
    const f = synth([RULE, '● out', RULE, '❯ hi', RULE], 3);
    expect(topOf(f)).toBe(2);
  });

  it('a rule with an embedded label still counts', () => {
    const label = `${'─'.repeat(30)} bash ${'─'.repeat(4)}`;
    expect(topOf(synth([label, '! ls', RULE], 1))).toBe(0);
  });

  it('a short rule (under half the width) does not', () => {
    expect(topOf(synth(['─────', '❯ hi', RULE], 1))).toBeNull();
  });

  it('the cursor left the box (below the bottom rule) → null: its rows are history', () => {
    expect(topOf(synth([RULE, '❯ hi', RULE, '$ next'], 3))).toBeNull();
  });

  it('a TUI drawing rules around the cursor without a ❯ row under the top → null', () => {
    expect(topOf(synth([RULE, '│ file.ts', '│ other.ts', RULE], 1))).toBeNull();
  });

  it('a top rule further than one viewport above the cursor → null (fails open)', () => {
    const lines = [RULE, '❯ a', ...Array.from({ length: 10 }, () => '  more'), RULE];
    const f = synth(lines, 11);
    expect(inputBoxTop((y) => plain(f.lines[y]), 11, { cols: 40, rows: 6 })).toBeNull();
  });
});

describe('inputBoxTop — adapter prompt rows', () => {
  const codex = inputBoxPrompt(screenOf('codex'));
  const cursor = inputBoxPrompt(screenOf('cursor'));

  it('Codex and Cursor have prompt shapes and Claude has only screen patterns', () => {
    expect(codex?.row).toBeDefined();
    expect(cursor?.row).toBeDefined();
    const claude = inputBoxPrompt(screenOf('claude'));
    expect(claude?.row).toBeUndefined();
    expect(claude?.blocking.length).toBeGreaterThan(0);
    expect(inputBoxPrompt(null)).toBeUndefined();
  });

  it.each([
    ['codex-typed', 32],
    ['codex-placeholder', 32],
    ['codex-idle', 40],
  ])('%s → the › row (%i)', (name, want) => {
    expect(topOf(fixture(name), codex)).toBe(want);
  });

  it.each([
    ['cursor-draft', 31],
    ['cursor-idle-after-turn', 51],
    ['cursor-mid-turn', 42],
  ])('%s → the → row (%i)', (name, want) => {
    expect(topOf(fixture(name), cursor)).toBe(want);
  });

  it.each(['cursor-idle-stale-input-row-far-above', 'cursor-tool-approval'])(
    '%s (stale row / approval dialog) → null',
    (name) => {
      expect(topOf(fixture(name), cursor)).toBeNull();
    },
  );

  it('codex multi-line draft: cursor below the › row', () => {
    expect(topOf(synth(['• out', '› one', '  two', '  three'], 3), codex)).toBe(1);
  });

  it('without the adapter a › or → row is ordinary text', () => {
    expect(topOf(fixture('codex-typed'))).toBeNull();
    expect(topOf(fixture('cursor-draft'))).toBeNull();
  });
});

// Real captures with cell styles (fixtures/input-box-links/*.json, see their `source`).
interface StyledFixture {
  lines: string[];
  col0: { bg: string; dim: boolean; bgLast: string }[];
}
const styled = (name: string): StyledFixture =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../../test/fixtures/input-box-links', `${name}.json`),
      'utf8',
    ),
  ) as StyledFixture;
const viewOf =
  (f: StyledFixture) =>
  (y: number): RowView | undefined =>
    y < f.lines.length
      ? { text: f.lines[y], bg0: f.col0[y].bg, dim0: f.col0[y].dim, bgLast: f.col0[y].bgLast }
      : undefined;
/** The last row containing `needle`: agent output comes after the prompt that quoted it. */
const rowWith = (f: StyledFixture, needle: string) =>
  f.lines.findLastIndex((l) => l.includes(needle));
const echoRows = (f: StyledFixture, echo?: RegExp) =>
  f.lines.flatMap((_, y) => (inPromptEcho(viewOf(f), y, echo) ? [y] : []));

describe('inPromptEcho — submitted prompts echoed into history', () => {
  it('Claude: the ❯ row on a background and its wrapped rows, nothing else', () => {
    const f = styled('claude-echo-draft');
    const start = rowWith(f, 'Reply with');
    expect(echoRows(f)).toEqual([start, start + 1, start + 2]);
    expect(f.lines[start + 2]).toContain('echoed-prompt-link');
  });

  it('Claude: the live box row (❯ with no background) and agent output are not echoes', () => {
    const f = styled('claude-echo-draft');
    expect(inPromptEcho(viewOf(f), rowWith(f, 'second draft'))).toBe(false);
    expect(inPromptEcho(viewOf(f), rowWith(f, 'plain-link'))).toBe(false);
  });

  it('a ❯ row with no background (plain text, a starship prompt) is not an echo', () => {
    const rows: RowView[] = [
      { text: '❯ git clone https://x.test/r', bg0: '', dim0: false, bgLast: '' },
    ];
    expect(inPromptEcho((y) => rows[y], 0)).toBe(false);
  });

  it('background rows with no ❯ row above them (a code block) are not an echo', () => {
    const rows: RowView[] = [
      { text: '● Here:', bg0: '', dim0: false, bgLast: '' },
      { text: '  https://x.test/a', bg0: '2:236', dim0: false, bgLast: '2:236' },
      { text: '  https://x.test/b', bg0: '2:236', dim0: false, bgLast: '2:236' },
    ];
    expect([1, 2].map((y) => inPromptEcho((r) => rows[r], y))).toEqual([false, false]);
  });

  it('a background row below an earlier echo, past agent output, is not part of that echo', () => {
    const rows: RowView[] = [
      { text: '❯ fix it', bg0: '3:3618615', dim0: false, bgLast: '3:3618615' },
      { text: '● Done, see:', bg0: '', dim0: false, bgLast: '' },
      { text: '  https://x.test/a', bg0: '3:3618615', dim0: false, bgLast: '3:3618615' },
    ];
    expect(inPromptEcho((r) => rows[r], 2)).toBe(false);
  });

  it('Codex (by adapter): the dim › row and its indented rows, not `• > quote` output', () => {
    const f = styled('codex-echo-draft');
    const echo = inputBoxPrompt(screenOf('codex'))?.echo;
    expect(echo).toBeDefined();
    const start = rowWith(f, 'Reply with');
    expect(echoRows(f, echo)).toEqual([start, start + 1, start + 2]);
    expect(inPromptEcho(viewOf(f), rowWith(f, '> Plain'), echo)).toBe(false);
    expect(inPromptEcho(viewOf(f), rowWith(f, 'second draft'), echo)).toBe(false);
  });

  it('Codex rows are ordinary text without the adapter', () => {
    expect(echoRows(styled('codex-echo-draft'))).toEqual([]);
  });

  it('Claude bash mode: the ! row on a background is an echo; its ⎿ output is not', () => {
    const f = styled('claude-bang-echo');
    const start = rowWith(f, '! echo');
    // Every other row, the ⎿ command output included, stays linked.
    expect(echoRows(f)).toEqual([start]);
  });

  it('a ❯ prompt painted on a background that stops short of the row end (a shell theme) is not an echo', () => {
    const rows: RowView[] = [
      { text: '❯ git clone https://x.test/r', bg0: '2:24', dim0: false, bgLast: '' },
    ];
    expect(inPromptEcho((y) => rows[y], 0)).toBe(false);
  });

  it('Codex multi-paragraph echo: rows past its blank lines are still the echo, the reply is not', () => {
    const f = styled('codex-echo-paragraphs');
    const echo = inputBoxPrompt(screenOf('codex'))?.echo;
    const start = rowWith(f, 'Reply only with');
    expect(echoRows(f, echo)).toEqual([
      start,
      rowWith(f, 'para-two-link'),
      rowWith(f, 'para-three-link'),
    ]);
    expect(inPromptEcho(viewOf(f), rowWith(f, 'Worked for'), echo)).toBe(false);
  });

  it('Codex prompt shape: a dim (echoed) › above an off-composer cursor is not the input box', () => {
    const codex = inputBoxPrompt(screenOf('codex'));
    const rows: RowView[] = [
      { text: '› old prompt https://x.test/a', bg0: '', dim0: true, bgLast: '' },
      { text: '• reply https://x.test/b', bg0: '', dim0: true, bgLast: '' },
      { text: '', bg0: '', dim0: false, bgLast: '' },
    ];
    expect(inputBoxTop((y) => rows[y], 2, { cols: 40, rows: 10, prompt: codex })).toBeNull();
  });

  it('cursor has no echo shape (no reliable signal measured)', () => {
    expect(inputBoxPrompt(screenOf('cursor'))?.echo).toBeUndefined();
  });
});

describe('cursorInInputBox', () => {
  const at = (id: string, lines: string[], row: number, col: number) =>
    cursorInInputBox(
      (y) => plain(lines[y]),
      { row, col },
      {
        cols: 40,
        rows: 12,
        prompt: inputBoxPrompt(screenOf(id)),
      },
    );

  it('takes the box between rules, and a prompt row with the rows of its draft', () => {
    expect(at('claude', [RULE, '❯ ', RULE], 1, 2)).toBe(true);
    expect(at('codex', ['› '], 0, 2)).toBe(true);
    expect(at('codex', ['› one', '  two', '  '], 2, 2)).toBe(true);
    expect(at('cursor', ['→ '], 0, 2)).toBe(true);
  });

  it('takes no cursor before the prompt sign', () => {
    expect(at('claude', [RULE, '❯ one', '', RULE], 2, 0)).toBe(false);
    expect(at('codex', ['› '], 0, 0)).toBe(false);
  });

  // These fixtures use row shapes from the Codex 0.179.0 source with invented questions.
  it.each(['codex-question', 'codex-mcp-form'])('%s replaces the input box', (name) => {
    const { lines, cursorY } = fixture(name);
    for (const answer of ['  › ', '  › ***']) {
      const full = lines.map((row, index) => (index === cursorY ? answer : row));
      expect(at('codex', full, cursorY, answer.length)).toBe(false);
      expect(at('codex', [lines[0], answer], 1, answer.length)).toBe(false);
      expect(at('codex', [answer, ...lines.slice(-2)], 0, answer.length)).toBe(false);
    }
  });

  it('has no input-box prompt at API key entry even without the blocking row', () => {
    const { lines, cursorY } = fixture('codex-api-key');
    expect(at('codex', lines, cursorY, 8)).toBe(false);
    expect(at('codex', lines.slice(1), cursorY - 1, 8)).toBe(false);
  });

  it('keeps the normal Codex input box when question words are ordinary output', () => {
    const lines = [
      '  Question 1/2 is about names',
      'See Question 1/2',
      '  press enter to submit',
      '  API key',
      '› ',
    ];
    expect(at('codex', lines, 4, 2)).toBe(true);
  });

  it.each([
    'Question 1/2 (2 unanswered)',
    'Question 1/2 (2 unans',
    'Question 1/2 (',
    'Question 1/2 (2 unanswered) · auto-resolves in',
    'Question 1/2 ·',
    'Question 1/2',
    'Field 1/2 (2 required unanswered)',
    'Field 1/2 (2 required una',
    'Field 1/2 (',
    'Field 2/2',
    'page 2/4 · Q1/2',
    'page 2/4 · auto-resolves in 1m 00s',
  ])('recognizes the Codex heading %s without its footer', (heading) => {
    for (const answer of ['  › ', '  › ***']) {
      const lines = [`  ${heading}`, answer];
      expect(at('codex', lines, 1, answer.length)).toBe(false);
      expect(
        screenVerdict(screenOf('codex'), {
          lines,
          cursorY: 1,
          cursorX: answer.length,
          cursorRowStyles: '.'.repeat(answer.length),
        }),
      ).toBe('blocking');
    }
  });

  // A CLI that ended leaves its last rows on screen, and whatever runs next can ask for a password.
  it.each(['codex', 'cursor'])('takes no row below what %s left behind', (id) => {
    const sign = id === 'codex' ? '›' : '→';
    for (const text of ['', '$ ', 'Password: ', '  Password: '])
      for (let gap = 0; gap <= 9; gap++) {
        // Right below the prompt row, only the indent tells a draft from something else.
        if (gap === 0 && text.startsWith(' ')) continue;
        const lines = [`${sign} ask`, ...Array<string>(gap).fill(''), text];
        expect(at(id, lines, lines.length - 1, text.length), `${gap} rows, "${text}"`).toBe(false);
      }
  });
});
