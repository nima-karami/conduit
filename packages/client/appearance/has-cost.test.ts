import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const client = join(__dirname, '..');
const sheets = readdirSync(client, { recursive: true, encoding: 'utf8' }).filter(
  (path) => path.endsWith('.css') && !path.includes('node_modules'),
);

/** `text` cut at every `separator` that sits outside brackets. */
function split(text: string, separator: RegExp): string[] {
  const parts = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') depth--;
    if (depth === 0 && separator.test(char)) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** `selector` without its `:not()` and `:has()`, which say nothing about what it styles. */
function positive(selector: string): string {
  const next = selector.replace(/:(not|has)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
  return next === selector ? next : positive(next);
}

const rules = sheets.flatMap((path) => {
  const css = readFileSync(join(client, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{/g)]
    .flatMap((rule) => split(rule[1] ?? '', /,/))
    .filter((s) => s.includes(':has('))
    .map((s) => `${path}: ${s.replace(/\s+/g, ' ')}`);
});

// These rules make every node inserted anywhere restyle hundreds of elements. One made each forced
// layout in the window cost 13 ms, and a hidden DOM terminal forces one per character.
const offenders = (pattern: RegExp) => rules.filter((rule) => pattern.test(rule));

it('finds the rules it guards', () => {
  expect(rules.length).toBeGreaterThan(10);
});

it('every :has() looks at children or siblings, never all descendants', () => {
  expect(offenders(/:has\(\s*[^>+~\s]/)).toEqual([]);
});

it('no :has() hangs on the page or a large container', () => {
  const anchors =
    /(^|: |[\s>+~(])(body|html|:root|\.shell|\.views|\.workbench|\.editor-group|\.panel(--[\w-]+)?)(\[[^\]]*\]|:not\([^)]*\))*:(not\()?:?has\(/;
  expect(offenders(anchors)).toEqual([]);
});

it('a rule with :has() names what it styles', () => {
  // A bare `*`, `:not()` or attribute as the last compound is tried against every element.
  const unnamed = rules.filter((rule) => {
    const selector = rule.slice(rule.indexOf(': ') + 2);
    const subject = split(selector, /[\s>+~]/).at(-1) ?? '';
    return !/(^|[(,]\s*)[a-z]|[.#][a-z_-]/i.test(positive(subject));
  });
  expect(unnamed).toEqual([]);
});
