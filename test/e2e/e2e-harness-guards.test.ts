import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverScenarios } from './scenario-catalog.mjs';

/**
 * The e2e harness owns two choke points (spec docs/specs/archive/2026-09-29-remote-e2e-lean-loop.md §A′,
 * §3): `launchElectron` is the only launch, because the local single-instance lock, the priority
 * drop and CI tracing hang off it; `finishScenario` is the only exit, because a bare
 * `process.exit` skips failure capture. A scenario that bypasses either still passes every
 * scenario-level check, so only this guard notices.
 */

const E2E = join(__dirname, './.');

function mjsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory()
      ? mjsFiles(join(dir, d.name))
      : d.name.endsWith('.mjs')
        ? [join(dir, d.name)]
        : [],
  );
}

const rel = (f: string) => relative(E2E, f).replace(/\\/g, '/');

describe('e2e harness choke points', () => {
  it('nothing but harness.mjs launches Electron through Playwright', () => {
    const offenders = mjsFiles(E2E)
      .filter((f) => rel(f) !== 'harness.mjs')
      .filter((f) => /electron\.launch\s*\(/.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('scenarios exit only through finishScenario', () => {
    const scenarioPaths = [...discoverScenarios(E2E).values(), 'helpers/auto-save-helpers.mjs'].map(
      (f) => join(E2E, f),
    );
    expect(scenarioPaths.length).toBeGreaterThan(100);
    const offenders = scenarioPaths
      .filter((f) => /\bprocess\.exit\s*\(/.test(readFileSync(f, 'utf8')))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  // Both tie a scenario's kept result to the whole tree, so the key has to see them by name:
  // docs/plans/2026-12-26-reliable-tests.plan.md, "Scenario key".
  it('opens this repository only through checkoutFolder, and reads its notes through releaseText', () => {
    const checkout = String.raw`(?:REPO\b|process\.cwd\(\))`;
    const direct = [
      new RegExp(
        String.raw`\b(?:path|home|projectPath|openFolder|roots)\s*:\s*\[?\s*${checkout}(?!\s*,\s*['"\`])`,
      ),
      new RegExp(String.raw`=\s*${checkout}(?:\.replace\([^;]*\))?;`),
      new RegExp(String.raw`openSession\w*\([^;]*${checkout}`),
      new RegExp(String.raw`user-data-dir=[^;]*,\s*${checkout}\s*,?\s*\]`),
      /openFolder\s*:\s*true/,
      /new URL\([^)]*CHANGELOG\.md/,
      new RegExp(String.raw`join\(\s*${checkout}[^)]*CHANGELOG\.md`),
    ];
    const offends = (source: string) => direct.some((use) => use.test(source));
    for (const source of [
      'await openSession(page, { path: REPO });',
      "openSession(page, {\n  path: REPO.replace(/x/g, '/'),\n});",
      "openSession(page, { path: join(REPO, 'apps') });",
      'const repo = REPO;',
      '{ openFolder: true }',
      ['[`--user-data-dir=$', '{dir}`, REPO]'].join(''),
      'await openSession(page, { path: process.cwd() });',
      "readFileSync(new URL('../../CHANGELOG.md', import.meta.url))",
    ])
      expect(offends(source), source).toBe(true);
    expect(offends("cwd: REPO,\nconst png = join(REPO, 'test', 'sample.png');")).toBe(false);

    const files = mjsFiles(E2E).filter((f) => /^(?:scenarios|helpers|visual)\//.test(rel(f)));
    expect(files.filter((f) => offends(readFileSync(f, 'utf8'))).map(rel)).toEqual([]);

    const tied = [...discoverScenarios(E2E).values()].filter((f) =>
      /\b(?:checkoutFolder|releaseText)\(/.test(readFileSync(join(E2E, f), 'utf8')),
    );
    // More than a tenth of the suite could not carry a result over to a release.
    expect(tied.length, tied.join(', ')).toBeLessThanOrEqual(42);
  });

  // The host fills a missing key with its default, so a partial payload silently turns the
  // background `launchElectron` stilled back on, and the scenario runs into its deadline.
  it('every updateSettings payload is spread over the live settings', () => {
    const payloads = mjsFiles(E2E).flatMap((f) =>
      [
        ...readFileSync(f, 'utf8').matchAll(
          /type:\s*'updateSettings',\s*settings:\s*(\{\s*\.\.\.|\{|\w+)/g,
        ),
      ].map((m) => ({ file: rel(f), start: m[1] })),
    );
    expect(payloads.length).toBeGreaterThan(10);
    expect(payloads.filter((p) => p.start === '{').map((p) => p.file)).toEqual([]);
  });
});
