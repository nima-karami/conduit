import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';

const execute = promisify(execFile);
let dir: string;

beforeAll(async () => {
  dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'conduit-find-expression-')));
  for (const [source, output] of [
    ['apps/engine/workbench/find/find-text.ts', 'host.js'],
    ['packages/workspace/workbench/content-search-worker.ts', 'content-search-worker.js'],
  ])
    await build({
      entryPoints: [source],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: path.join(dir, output),
    });
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A process of its own: it only ends once no worker is left in it. */
async function run(program: string) {
  const source = `const {findText}=require(${JSON.stringify(path.join(dir, 'host.js'))});
    const search=(folders,text,ms)=>findText(folders,{text,regex:true},{ms,cancelled:()=>false});
    (async()=>{${program}})();`;
  const { stdout } = await execute(process.execPath, ['-e', source], { timeout: 8000 });
  return JSON.parse(stdout);
}

function folder(name: string, content: string) {
  const root = path.join(dir, name).replaceAll('\\', '/');
  mkdirSync(root, { recursive: true });
  writeFileSync(`${root}/${name}.txt`, content);
  return { root, files: [{ abs: `${root}/${name}.txt`, rel: `${name}.txt` }] };
}

it('searches all folders in one job, each with the matches of its own', async () => {
  const folders = [folder('one', 'a needle\n'), folder('two', 'no\nneeeedle\n')];
  const found = await run(
    `console.log(JSON.stringify(await search(${JSON.stringify(folders)},'ne+dle',3000)));`,
  );
  expect(found.failed).toBe(false);
  expect(found.matches).toMatchObject([
    { folder: 0, line: 1, at: [2, 8] },
    { folder: 1, line: 2, at: [0, 8] },
  ]);
});

it('ends the worker of an expression that never ends, and the next search works', async () => {
  const folders = [folder('slow', `${'a'.repeat(80)}!\n`)];
  const found = await run(`
    const folders=${JSON.stringify(folders)};
    const start=Date.now();
    const slow=await search(folders,'(a+)+$',1500);
    const elapsed=Date.now()-start;
    const next=await search(folders,'a!',3000);
    console.log(JSON.stringify({slow,elapsed,next}));
  `);
  expect(found.slow).toMatchObject({ matches: [], late: true, failed: false });
  expect(found.elapsed).toBeLessThan(2500);
  expect(found.next.matches).toHaveLength(1);
});
