// Writes the byte-level variants of a markdown fixture that fidelity tests must round-trip:
// line endings, a BOM and a frontmatter-only file are where a re-serializing editor silently
// rewrites bytes, so each gets its own file instead of a hand-made copy that drifts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** @param {string} text an LF fixture */
export function fixtureVariants(text) {
  const lf = text.replace(/\r\n/g, '\n');
  const frontmatter = FRONTMATTER_RE.exec(lf);
  return {
    lf,
    crlf: lf.replace(/\n/g, '\r\n'),
    bom: `\uFEFF${lf}`,
    'frontmatter-only': frontmatter ? frontmatter[0] : '',
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [fixture, outdir] = process.argv.slice(2);
  if (!fixture || !outdir) {
    console.error(
      'usage: node test/fixtures/markdown/md-fixture-variants.mjs <fixture.md> <outdir>',
    );
    process.exit(2);
  }
  const stem = basename(fixture, '.md');
  mkdirSync(outdir, { recursive: true });
  for (const [name, body] of Object.entries(fixtureVariants(readFileSync(fixture, 'utf8')))) {
    writeFileSync(join(outdir, `${stem}.${name}.md`), body);
  }
}
