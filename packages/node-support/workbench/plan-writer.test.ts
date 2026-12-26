import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { contentHash } from '@conduit/workspace/review-marks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planPath, writePlanFile } from './conduit-fs';
import { PlanWriter } from './plan-writer';

const SLUG = 'identity';
const BASE = '# Plan\n\nBase.\n';
const MINE = '# Plan\n\nMine.\n';
const THEIRS = '# Plan\n\nTheirs.\n';

let root: string;
let recorded: string[];
let writer: PlanWriter;

const disk = (): string => fs.readFileSync(planPath(root, SLUG), 'utf8');

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-writer-')));
  recorded = [];
  writer = new PlanWriter((_root, _slug, fingerprint) => recorded.push(fingerprint));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('PlanWriter', () => {
  it('writes over the version the edit was based on', async () => {
    await writePlanFile(root, SLUG, BASE);
    expect(await writer.write(root, SLUG, BASE, MINE)).toEqual({ kind: 'written' });
    expect(disk()).toBe(MINE);
    expect(recorded).toEqual([contentHash(MINE)]);
  });

  it('leaves an agent edit the app has not heard of on disk, and hands it back', async () => {
    await writePlanFile(root, SLUG, THEIRS);
    expect(await writer.write(root, SLUG, BASE, MINE)).toEqual({
      kind: 'stale',
      markdown: THEIRS,
    });
    expect(disk()).toBe(THEIRS);
    // The refusal shows it to the renderer, so the watcher must not report it again.
    expect(recorded).toEqual([contentHash(THEIRS)]);
  });

  it('writes back-to-back saves in order, each compared after the one before it landed', async () => {
    await writePlanFile(root, SLUG, BASE);
    const results = await Promise.all([
      writer.write(root, SLUG, BASE, MINE),
      writer.write(root, SLUG, MINE, `${MINE}\nMore.\n`),
    ]);
    expect(results).toEqual([{ kind: 'written' }, { kind: 'written' }]);
    expect(disk()).toBe(`${MINE}\nMore.\n`);
  });

  it('refuses a save queued behind a refused one', async () => {
    await writePlanFile(root, SLUG, THEIRS);
    const results = await Promise.all([
      writer.write(root, SLUG, BASE, MINE),
      writer.write(root, SLUG, MINE, `${MINE}\nMore.\n`),
    ]);
    expect(results.map((r) => r.kind)).toEqual(['stale', 'stale']);
    expect(disk()).toBe(THEIRS);
  });

  it('creates an absent plan, but not over one that came back', async () => {
    expect(await writer.write(root, SLUG, null, MINE)).toEqual({ kind: 'written' });
    expect(await writer.write(root, SLUG, null, BASE)).toEqual({ kind: 'stale', markdown: MINE });
    expect(disk()).toBe(MINE);
  });

  it('treats an absent file and an empty one as the same version', async () => {
    expect(await writer.write(root, SLUG, '', MINE)).toEqual({ kind: 'written' });
    fs.writeFileSync(planPath(root, SLUG), '');
    expect(await writer.write(root, SLUG, null, MINE)).toEqual({ kind: 'written' });
  });

  it('reports a plan deleted under the edit instead of bringing it back', async () => {
    expect(await writer.write(root, SLUG, BASE, MINE)).toEqual({ kind: 'stale', markdown: null });
    expect(fs.existsSync(planPath(root, SLUG))).toBe(false);
  });

  it('never replaces a file it could not read, and a failure does not wedge the queue', async () => {
    const bad = Buffer.from([0x23, 0xff, 0xfe]);
    await writePlanFile(root, SLUG, BASE);
    fs.writeFileSync(planPath(root, SLUG), bad);
    const failed = writer.write(root, SLUG, BASE, MINE);
    await expect(failed).rejects.toThrow("couldn't read the plan file");
    expect(fs.readFileSync(planPath(root, SLUG)).equals(bad)).toBe(true);
    expect(recorded).toEqual([]);

    // Only a person can repair it.
    await expect(writePlanFile(root, SLUG, BASE)).rejects.toThrow('not valid UTF-8');
    fs.writeFileSync(planPath(root, SLUG), BASE);
    expect(await writer.write(root, SLUG, BASE, MINE)).toEqual({ kind: 'written' });
  });

  it('rejects a slug or size the loader would refuse, recording nothing', async () => {
    await expect(writer.write(root, '../escape', null, MINE)).rejects.toThrow('invalid plan slug');
    await expect(writer.write(root, SLUG, null, 'x'.repeat(3_000_000))).rejects.toThrow(
      'plan too large',
    );
    expect(recorded).toEqual([]);
  });
});
