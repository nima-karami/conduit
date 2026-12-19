import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}
interface Job {
  needs?: string | string[];
  if?: string;
  'runs-on'?: string;
  env?: Record<string, string>;
  secrets?: unknown;
  steps?: Step[];
}

const workflow = (name: string) => {
  const text = readFileSync(join(__dirname, '../../.github/workflows', name), 'utf8');
  return parse(text) as { on: Record<string, unknown>; env?: object; jobs: Record<string, Job> };
};
const release = workflow('release.yml');
const mac = release.jobs['build-mac'] ?? {};
const steps = mac.steps ?? [];
const at = (pattern: RegExp) => steps.findIndex((s) => pattern.test(s.run ?? ''));
const isEnabled = "steps.signing.outputs.enabled == 'true'";

describe('Mac release job', () => {
  it('runs after the Windows and Linux files are published, and nothing waits for it', () => {
    expect(mac['runs-on']).toBe('macos-latest');
    expect(mac.needs).toBe('build-linux');
    expect(mac.if).toContain("needs.build-linux.result == 'success'");
    for (const [name, job] of Object.entries(release.jobs)) {
      expect([job.needs].flat(), name).not.toContain('build-mac');
    }
  });

  it('gives MAC_ secrets to no other job', () => {
    const { 'build-mac': _, ...others } = release.jobs;
    expect(JSON.stringify({ others, env: release.env })).not.toContain('MAC_');
    for (const job of Object.values(release.jobs)) expect(job.secrets).toBeUndefined();
    expect(JSON.stringify(workflow('build-mac.yml'))).not.toContain('secrets.');
  });

  it('hands the secrets to the keychain step alone, and never as CSC_LINK', () => {
    expect(mac.env).toBeUndefined();
    const holders = steps.filter((s) => /\$\{\{ secrets\.MAC_\w+ \}\}/.test(JSON.stringify(s)));
    expect(holders).toHaveLength(1);
    expect(holders[0].run).toContain('tools/mac-keychain.mjs create');
    for (const step of steps) {
      expect(Object.keys(step.env ?? {})).not.toContain('CSC_LINK');
      expect(step.run ?? '').not.toContain('secrets.');
    }
  });

  it('skips every later step with a notice when the secrets are missing', () => {
    const gate = steps.findIndex((s) => s.id === 'signing');
    expect(gate).toBe(0);
    expect(steps[gate].run).toContain('::notice');
    expect(steps[gate].run).toContain('::error');
    for (const step of steps.slice(1)) expect(step.if, step.name ?? step.uses).toContain(isEnabled);
  });

  it('checks the built and the zipped app before any upload', () => {
    const build = at(/electron-builder --mac --arm64 --publish never/);
    const check = at(/build\/mac-signature\.mjs/);
    const upload = at(/gh release upload/);
    expect(build).toBeGreaterThan(at(/mac-keychain\.mjs create/));
    expect(check).toBeGreaterThan(build);
    expect(steps[check].run).toContain('ditto -xk');
    expect(upload).toBeGreaterThan(check);
  });

  it('uploads latest-mac.yml alone, in the last upload', () => {
    const uploads = steps.filter((s) => /gh release upload/.test(s.run ?? ''));
    expect(uploads).toHaveLength(2);
    for (const pattern of ['dist/*.dmg', 'dist/*.zip', 'dist/*.blockmap']) {
      expect(uploads[0].run).toContain(pattern);
    }
    expect(uploads[0].run).not.toContain('dist/latest-mac.yml');
    expect(uploads[1].run).toBe('gh release upload "$GITHUB_REF_NAME" dist/latest-mac.yml');
    expect(uploads[1].if).not.toContain('always()');
  });

  it('always deletes the keychain', () => {
    const cleanup = steps[at(/mac-keychain\.mjs delete/)];
    expect(cleanup?.if).toContain('always()');
  });
});

describe('manual Mac build', () => {
  it('stays manual, unsigned and artifact-only', () => {
    const manual = workflow('build-mac.yml');
    expect(Object.keys(manual.on)).toEqual(['workflow_dispatch']);
    const text = JSON.stringify(manual);
    expect(text).not.toMatch(/gh release|latest-mac|CONDUIT_MAC_/);
    expect(text).toContain('actions/upload-artifact');
  });
});
