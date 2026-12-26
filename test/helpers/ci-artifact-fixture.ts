import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

/** A one-file zip shaped like GitHub's: sizes only in the central directory. */
function zipOf(name: string, value: unknown): Buffer {
  const file = Buffer.from(name);
  const data = deflateRawSync(Buffer.from(JSON.stringify(value)));
  const local = Buffer.alloc(30);
  local.write('PK\x03\x04', 'latin1');
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(file.length, 26);
  const central = Buffer.alloc(46);
  central.write('PK\x01\x02', 'latin1');
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(file.length, 28);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(local.length + file.length + data.length, 16);
  return Buffer.concat([local, file, data, central, file, end]);
}

export interface Stored {
  id: number;
  name: string;
  runId: number;
  file: string;
  content: unknown;
  expired?: boolean;
}

/**
 * A `gh` holding these artifacts, runs and other lists (by API path). A run, list or content that is an
 * Error fails to download.
 */
export function fakeGh(
  artifacts: Stored[],
  runs: Record<number, unknown>,
  lists: Record<string, unknown> = {},
) {
  return (args: string[]): string | Buffer => {
    const path = args.at(-1) ?? '';
    const api = path.replace(/^repos\/[\w-]+\/[\w-]+\//, '').replace(/[?&]per_page=\d+$/, '');
    if (Object.hasOwn(lists, api)) {
      if (lists[api] instanceof Error) throw lists[api];
      return JSON.stringify(lists[api]);
    }
    const ofRun = /^actions\/runs\/(\d+)\/artifacts$/.exec(api);
    const listed = /artifacts\?name=([\w-]+)&/.exec(path);
    if (listed || ofRun) {
      const named = artifacts.filter(({ name, runId }) =>
        ofRun ? runId === Number(ofRun[1]) : name === listed?.[1],
      );
      // One per page, so every lookup also proves it reads past the first.
      return JSON.stringify(
        named.map(({ id, name, runId, expired }) => ({
          artifacts: [{ id, name, expired: expired === true, workflow_run: { id: runId } }],
        })),
      );
    }
    const artifactId = /artifacts\/(\d+)\/zip$/.exec(path)?.[1];
    const stored = artifacts.find(({ id }) => id === Number(artifactId));
    const found = stored ? stored.content : runs[Number(path.split('/').at(-1))];
    if (found instanceof Error) throw found;
    if (found === undefined) throw new Error(`HTTP 404: ${path}`);
    return stored ? zipOf(stored.file, found) : JSON.stringify(found);
  };
}

/**
 * Runs a CI script the way a workflow does, beside a `gh` that answers `paths` as `gh` does.
 * Returns its exit status and what it wrote to GITHUB_OUTPUT.
 */
export function runWithGh(
  args: string[],
  gh: ReturnType<typeof fakeGh>,
  paths: string[],
  env: Record<string, string> = {},
): [number | null, string] {
  const dir = mkdtempSync(join(tmpdir(), 'conduit-gh-'));
  try {
    const answers: Record<string, string> = {};
    for (const path of paths) {
      try {
        answers[path] = Buffer.from(gh(['api', path])).toString('base64');
      } catch {}
    }
    writeFileSync(join(dir, 'answers.json'), JSON.stringify(answers));
    writeFileSync(
      join(dir, 'gh'),
      `#!${process.execPath}
       const answers = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(dir, 'answers.json'))}, 'utf8'));
       const path = process.argv.at(-1);
       if (!(path in answers)) { console.error('HTTP 404: ' + path); process.exit(1); }
       process.stdout.write(Buffer.from(answers[path], 'base64'));`,
      { mode: 0o755 },
    );
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const { status } = spawnSync(process.execPath, args, {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
        ...env,
      },
    });
    return [status, readFileSync(output, 'utf8').trim()];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
