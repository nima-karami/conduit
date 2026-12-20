import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cwdReportingAugmentation } from '../../src/cwd-reporting';
import { CwdScanner } from '../../src/osc-cwd';

// /bin/bash and not PATH's: on a Mac that is the 3.2 a session starts.
const BASH = '/bin/bash';
const hasBash = existsSync(BASH);
const [major = 0, minor = 0] = hasBash
  ? execFileSync(BASH, ['-c', 'echo $BASH_VERSINFO $' + '{BASH_VERSINFO[1]}'], { encoding: 'utf8' })
      .trim()
      .split(' ')
      .map(Number)
  : [];
const runsArrays = major > 5 || (major === 5 && minor >= 1);

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'conduit-bash-prompt-')));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The hook as 0.82.1 and earlier set it. */
const OLD_HOOK = `printf '\\033]9;9;%s\\007' "$PWD"; \${PROMPT_COMMAND:-}`;

const report = (folder: string) => `\x1b]9;9;${folder}\x07`;

/** What an interactive bash prints for `input`, started the way a session with this env is. */
function bash({ inherited, rc = '', input }: { inherited?: string; rc?: string; input: string }) {
  const rcFile = join(root, 'bashrc');
  const outFile = join(root, 'out');
  writeFileSync(rcFile, `PS1='P$ '\n${rc}\n`);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    TERM: 'xterm',
    // Apple's bash otherwise opens with a notice about zsh.
    BASH_SILENCE_DEPRECATION_WARNING: '1',
  };
  if (inherited !== undefined) env.PROMPT_COMMAND = inherited;
  const hook = cwdReportingAugmentation('shell:bash', ['-i', '-l'], env)?.env;
  // One file for both streams: bash writes the prompt to stderr and the hook to stdout.
  const out = openSync(outFile, 'a');
  try {
    execFileSync(BASH, ['--noprofile', '--rcfile', rcFile, '--noediting', '-i'], {
      cwd: root,
      env: { ...env, ...hook },
      input: `${input}\nexit 0\n`,
      stdio: ['pipe', out, out],
      timeout: 20_000,
    });
  } finally {
    closeSync(out);
  }
  // Without a terminal bash first complains about job control, and says "exit" when it leaves.
  return readFileSync(outFile, 'utf8')
    .replace(/^bash: (cannot set terminal process group .*|no job control in this shell)\n/gm, '')
    .replace(/exit\n$/, '');
}

describe.skipIf(!hasBash)(`the folder report in bash ${major}.${minor}`, () => {
  it('prints one report and the prompt, and nothing else', () => {
    expect(bash({ input: ':' })).toBe(`${report(root)}P$ `.repeat(2));
  });

  it.each([
    ['plain', 'plain'],
    ['spaces', 'with some spaces'],
    ['quotes', `it's "quoted"`],
    ['shell and printf syntax', '%s $(echo x) `echo y` ;echo z $HOME'],
  ])('follows cd into a folder named with %s', (_, name) => {
    const folder = join(root, name);
    mkdirSync(folder);
    const output = bash({ input: `cd ${quoted(folder)}` });
    expect(output).toBe(`${report(root)}P$ ${report(folder)}P$ `);
    expect(new CwdScanner().push(output)).toBe(folder);
  });

  it.each([
    ['plain', 'printf "[%s]" "$?"'],
    ['ending in a semicolon', 'printf "[%s]" "$?";'],
    ['ending in a comment', 'printf "[%s]" "$?" # status'],
  ])('runs an inherited PROMPT_COMMAND first, with the real exit status: %s', (_, inherited) => {
    expect(bash({ inherited, input: 'false' })).toBe(`[0]${report(root)}P$ [1]${report(root)}P$ `);
  });

  it('reports once when the inherited PROMPT_COMMAND is already ours', () => {
    const ours = cwdReportingAugmentation('shell:bash', [], {})?.env?.PROMPT_COMMAND;
    expect(bash({ inherited: ours, input: ':' })).toBe(`${report(root)}P$ `.repeat(2));
  });

  it.each([
    ['alone', OLD_HOOK, '', ''],
    ['with commands around it', `printf "[a]"; ${OLD_HOOK}; printf "[b]"`, '[a]', '[b]'],
  ])('repairs an inherited hook of 0.82.1 or earlier, %s', (_, inherited, before, after) => {
    expect(bash({ inherited, input: ':' })).toBe(`${before}${report(root)}${after}P$ `.repeat(2));
  });

  it('leaves a PROMPT_COMMAND that the bashrc sets alone', () => {
    expect(bash({ rc: `PROMPT_COMMAND='printf "[rc]"'`, input: ':' })).toBe('[rc]P$ '.repeat(2));
  });

  it('runs beside one that the bashrc adds to', () => {
    const rc = `PROMPT_COMMAND="printf '[rc]'; $PROMPT_COMMAND"`;
    expect(bash({ rc, input: ':' })).toBe(`[rc]${report(root)}P$ `.repeat(2));
  });

  it.skipIf(!runsArrays)('runs beside array entries that the bashrc adds', () => {
    const rc = `PROMPT_COMMAND+=('printf "[a]"' 'printf "[b]"')`;
    expect(bash({ rc, input: ':' })).toBe(`${report(root)}[a][b]P$ `.repeat(2));
  });
});
