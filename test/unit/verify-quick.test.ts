import { describe, expect, it } from 'vitest';
import { quickSteps } from '../../tools/verify-quick.mjs';

describe('quickSteps', () => {
  const o = { files: ['src/a.ts', 'docs/x.md'], base: 'abc123', cwd: 'G:/repo' };

  it('Biome on the changed files, both tsconfigs incrementally, then vitest --changed', () => {
    const steps = quickSteps(o);
    expect(steps.map((s) => s.tool)).toEqual([
      'biome',
      'tsc',
      'tsc',
      'tsc',
      'storyCoverage',
      'vitest',
    ]);
    expect(steps[0].args).toEqual([
      'check',
      '--no-errors-on-unmatched',
      '--files-ignore-unknown=true',
      'src/a.ts',
      'docs/x.md',
    ]);
    expect(steps[1].args.slice(0, 4)).toEqual(['-p', 'tsconfig.json', '--noEmit', '--incremental']);
    expect(steps[2].args[1]).toBe('tsconfig.webview.json');
    expect(steps[5].args).toEqual(['run', '--changed', 'abc123']);
  });

  it('a webview change also type-checks the stories and checks coverage', () => {
    const steps = quickSteps({ ...o, files: ['webview\\components\\toggle.tsx'] });
    expect(steps[3].args[1]).toBe('storybook/tsconfig.json');
    expect(steps[3].args.at(-1)).toMatch(
      /verify-quick[\\/]storybook-tsconfig\.json-[0-9a-f]{8}\.tsbuildinfo$/,
    );
    expect(steps[4]).toMatchObject({ tool: 'storyCoverage', args: [] });
    expect(steps[5].tool).toBe('vitest');
  });

  it('a docs-only change omits the Storybook steps', () => {
    const steps = quickSteps({ ...o, files: ['docs/notes.md'] });
    expect(steps.map((step) => step.tool)).toEqual(['biome', 'tsc', 'tsc', 'vitest']);
  });

  it('skips Biome with nothing changed', () => {
    expect(quickSteps({ ...o, files: [] }).map((s) => s.tool)).toEqual(['tsc', 'tsc', 'vitest']);
  });

  it('does not run tray:check without native/ changes', () => {
    const steps = quickSteps({ ...o, files: ['package.json', 'tools/tray-check.mjs'] });
    expect(steps.some((s) => s.name === 'tray:check')).toBe(false);
  });

  it('keeps build info apart per checkout, which may share node_modules through a junction', () => {
    const info = (cwd: string) => quickSteps({ ...o, cwd })[1].args.at(-1);
    expect(info('G:/repo')).not.toBe(info('G:/worktree'));
    expect(info('G:/repo')).toMatch(/verify-quick[\\/]tsconfig\.json-[0-9a-f]{8}\.tsbuildinfo$/);
  });
});
