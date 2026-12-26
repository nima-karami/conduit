import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import { version } from '../../package.json';

it('checks the tag and every archive before publishing a combined manifest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lite-release-'));
  const output = join(dir, 'conduit-lite.json');
  const combine = (tag = `v${version}`) =>
    spawnSync(process.execPath, ['tools/installer/combine-release.mjs', dir, tag]).status;
  const files: Record<string, { name: string; sha256: string }> = {};
  try {
    for (const platform of ['win32-x64', 'darwin-arm64', 'linux-x64']) {
      const name = `conduit-lite-${version}-${platform}.tar.gz`;
      const sha256 = createHash('sha256').update(platform).digest('hex');
      files[platform] = { name, sha256 };
      writeFileSync(join(dir, name), platform);
      writeFileSync(
        join(dir, `conduit-lite-${platform}.json`),
        JSON.stringify({ version, files: { [platform]: files[platform] } }),
      );
    }
    expect(combine('v0.0.0')).not.toBe(0);
    expect(existsSync(output)).toBe(false);
    const unexpected = join(dir, 'conduit-lite-extra.tar.gz');
    writeFileSync(unexpected, 'unexpected');
    expect(combine()).not.toBe(0);
    expect(existsSync(output)).toBe(false);
    rmSync(unexpected);
    expect(combine()).toBe(0);
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({ version, files });
    rmSync(output);
    writeFileSync(join(dir, files['linux-x64'].name), 'different');
    expect(combine()).not.toBe(0);
    expect(existsSync(output)).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
function jobs(file: string) {
  return parse(readFileSync(`.github/workflows/${file}.yml`, 'utf8')).jobs;
}
it('runs the deployment proof in broad verification and selected network checks', () => {
  const plan = jobs('test-plan');
  for (const { deployment } of [jobs('verify'), plan]) {
    expect(deployment['runs-on']).toBe('ubuntu-22.04');
    expect(
      deployment.steps.some((step: { run?: string }) =>
        step.run?.includes('npm run verify:network:deployment'),
      ),
    ).toBe(true);
  }
  expect(plan.deployment.if).toContain("contains(fromJSON(needs.plan.outputs.lanes), 'network')");
  expect(plan.verdict.needs).toContain('deployment');
  expect(plan.verdict.steps[0].run).toContain('required+=(deployment)');
});
it('publishes all Lite archives before the update manifest', () => {
  const release = jobs('release');
  const build = release['build-lite'],
    publish = release['publish-lite'];
  expect(build.needs).toBe('build-and-publish');
  expect(build.permissions).toEqual({ contents: 'read' });
  expect(build.strategy.matrix.os).toEqual(['ubuntu-22.04', 'macos-latest', 'windows-latest']);
  expect(publish.needs).toBe('build-lite');
  for (const job of [build, publish])
    for (const step of job.steps)
      if (step.uses) expect(step.uses).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  const commands = publish.steps.map((s: { run?: string }) => s.run).join('\n');
  const combine = commands.indexOf('node tools/installer/combine-release.mjs');
  expect(combine).toBeGreaterThan(0);
  const archives = commands.indexOf('dist/lite/*.tar.gz', combine);
  expect(archives).toBeGreaterThan(combine);
  expect(commands.indexOf('dist/lite/conduit-lite.json', archives)).toBeGreaterThan(archives);
});
