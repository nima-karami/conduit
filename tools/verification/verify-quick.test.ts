import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { missingInstall, quickSteps, staleBuildInfo } from './verify-quick.mjs';

describe('quickSteps', () => {
  const o = { files: ['packages/ui/count.ts', 'docs/x.md'], base: 'abc123', cwd: 'G:/repo' };

  it('Biome on the changed files, affected tsconfigs incrementally, then vitest --changed', () => {
    const steps = quickSteps(o);
    expect(steps.map((s) => s.tool)).toEqual([
      'biome',
      'tsc',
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
      'packages/ui/count.ts',
      'docs/x.md',
    ]);
    expect(steps[1].args.slice(0, 4)).toEqual(['-p', 'tsconfig.json', '--noEmit', '--incremental']);
    expect(steps[2].args[1]).toBe('tsconfig.webview.json');
    expect(steps[4].args[1]).toBe('tsconfig.network.json');
    expect(steps[6].args).toEqual(['run', '--changed', 'abc123']);
  });

  it('a webview change also type-checks the stories and checks coverage', () => {
    const steps = quickSteps({ ...o, files: ['packages\\client\\components\\toggle.tsx'] });
    expect(steps[3].args[1]).toBe('tools/storybook/tsconfig.json');
    expect(steps[3].args.at(-1)).toMatch(
      /verify-quick[\\/]tools-storybook-tsconfig\.json-[0-9a-f]{8}-[0-9a-f]{8}\.tsbuildinfo$/,
    );
    expect(steps[4].args[1]).toBe('tsconfig.network.json');
    expect(steps[5]).toMatchObject({ tool: 'storyCoverage', args: [] });
    expect(steps[6].tool).toBe('vitest');
  });

  it.each([
    'apps/cloud/main.ts',
    'apps\\web\\main.tsx',
    'packages/protocol/strict-json.ts',
    'packages/ui/count.ts',
    'apps\\engine\\network\\cloud\\conduit-network-engine-terminal.test.ts',
    'tsconfig.webview.json',
    'package-lock.json',
    'tsconfig.network.json',
  ])('checks the network project for %s', (file) => {
    const steps = quickSteps({ ...o, files: [file] });
    expect(steps.filter((step) => step.args[1] === 'tsconfig.network.json')).toHaveLength(1);
  });

  it('a docs-only change omits the Storybook steps', () => {
    const steps = quickSteps({ ...o, files: ['docs/notes.md'] });
    expect(steps.map((step) => step.tool)).toEqual(['biome', 'tsc', 'tsc', 'vitest']);
  });

  it('a colocated unit test runs the default checks', () => {
    const steps = quickSteps({
      ...o,
      files: ['packages/client/components/choice-row.test.tsx'],
    });
    expect(steps.map((step) => step.tool)).toEqual(['biome', 'tsc', 'tsc', 'vitest']);
  });

  it('skips Biome with nothing changed', () => {
    expect(quickSteps({ ...o, files: [] }).map((s) => s.tool)).toEqual(['tsc', 'tsc', 'vitest']);
  });

  it('does not run tray:check without tray changes', () => {
    const steps = quickSteps({ ...o, files: ['package.json', 'tools/build/tray-check.mjs'] });
    expect(steps.some((s) => s.name === 'tray:check')).toBe(false);
  });

  it('keeps build info apart per checkout, which may share node_modules through a junction', () => {
    const info = (cwd: string) => quickSteps({ ...o, cwd })[1].args.at(-1);
    expect(info('G:/repo')).not.toBe(info('G:/worktree'));
    expect(info('G:/repo')).toMatch(
      /verify-quick[\\/]tsconfig\.json-[0-9a-f]{8}-[0-9a-f]{8}\.tsbuildinfo$/,
    );
  });

  describe('after an install', () => {
    const files = (over: Record<string, string | null> = {}) => {
      const contents: Record<string, string | null> = {
        'package-lock.json': 'root lock',
        [join('tools/storybook', 'package-lock.json')]: 'stories lock',
        [join('node_modules', '.package-lock.json')]: 'root installed',
        [join('tools/storybook', 'node_modules', '.package-lock.json')]: 'stories installed',
        ...over,
      };
      return (path: string) => contents[path.slice('G:/repo/'.length)] ?? null;
    };
    const info = (over = {}) => quickSteps({ ...o, read: files(over) })[1].args.at(-1);

    it('uses new build info whenever what resolves imports changed', () => {
      for (const file of [
        'package-lock.json',
        join('tools/storybook', 'package-lock.json'),
        join('node_modules', '.package-lock.json'),
        join('tools/storybook', 'node_modules', '.package-lock.json'),
      ]) {
        expect(info({ [file]: 'changed' }), file).not.toBe(info());
        expect(info({ [file]: null }), file).not.toBe(info());
        expect(info({ [file]: null }), file).not.toBe(info({ [file]: '' }));
      }
      expect(info()).toBe(info());
    });

    it("lets go of the build info it wrote under an older install, and nobody else's", () => {
      const name = (cfg: string, owner: string, deps: string) =>
        `${cfg}-${owner}-${deps}.tsbuildinfo`;
      const current = [name('tsconfig.json', 'aaaaaaaa', '11111111')];
      expect(
        staleBuildInfo(
          [
            ...current,
            name('tsconfig.json', 'aaaaaaaa', '22222222'),
            name('tsconfig.json', 'bbbbbbbb', '22222222'),
            name('tsconfig.webview.json', 'aaaaaaaa', '22222222'),
          ],
          current,
        ),
      ).toEqual([name('tsconfig.json', 'aaaaaaaa', '22222222')]);
    });
  });

  it('says which install is missing before type-checking against it', () => {
    const installed =
      (...dirs: string[]) =>
      (path: string) =>
        dirs.some((dir) => path === join('G:/repo', dir, 'node_modules', '.package-lock.json'));
    expect(missingInstall('G:/repo', installed('.', 'tools/storybook'))).toBeNull();
    expect(missingInstall('G:/repo', installed('.'))).toBe('npm ci --prefix tools/storybook');
    expect(missingInstall('G:/repo', installed())).toBe(
      'npm ci && npm ci --prefix tools/storybook',
    );
  });
});
