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
