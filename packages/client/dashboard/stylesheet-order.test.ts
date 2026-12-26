import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';

/**
 * Two single-class rules from different files that set the same property on one element are decided by
 * load order, which follows the import graph and is nothing a component states. It once differed between
 * Desktop and Storybook: a space's page stacked its columns there
 * because the sidebar has an `.agents` too. The states styles.css shares, `:where(.btn, …):hover`,
 * weigh one class as well: beside them a component's base rule belongs in `:where()`.
 */
const CLIENT = join(__dirname, '..');

it('Desktop loads styles.css before the components’ own, as the browser and Storybook do', () => {
  const entry = readFileSync(join(CLIENT, 'index.tsx'), 'utf8');
  const imports = [...entry.matchAll(/^import (?:.* from )?'([^']+)';$/gmu)].map(
    ([, from]) => from,
  );
  expect(imports.indexOf('./styles.css')).toBeGreaterThanOrEqual(0);
  expect(imports.indexOf('./styles.css')).toBeLessThan(imports.indexOf('./app'));
});
/** Where no two single-class rules of different files may set the same property at all. */
const OWNERS = [
  'dashboard/agents',
  'dashboard/machines',
  'dashboard/cloud-page.tsx',
  'dashboard/name-dialog.tsx',
  'folder-browser',
  'new-session',
];
const LONGHANDS: Record<string, RegExp> = {
  border: /^border-/,
  background: /^background-/,
  flex: /^flex-(grow|shrink|basis)$/,
  font: /^(font-|line-height$)/,
  gap: /^(row|column)-gap$/,
  margin: /^margin-/,
  overflow: /^overflow-[xy]$/,
  padding: /^padding-/,
};

const files = (at: string, ending: string): string[] =>
  at.endsWith(ending)
    ? [at]
    : readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
        const path = join(at, entry.name);
        if (entry.isDirectory()) return files(path, ending);
        return entry.name.endsWith(ending) ? [path] : [];
      });

/** A comma inside :is() or :where() doesn't end a selector. */
function splitSelectors(list: string): string[] {
  const found = [''];
  let depth = 0;
  for (const char of list) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) found.push('');
    else found[found.length - 1] += char;
  }
  return found.map((selector) => selector.trim());
}

/** The classes of a rule styles.css shares between states: `:where(.btn, …):hover`. */
function sharedState(selector: string): string[] {
  const withoutNot = selector.replace(/:not\((?:[^()]|\([^()]*\))*\)/gu, '');
  const shared = withoutNot.match(/^:where\((.*)\):(?:hover|active|is\([^.#]*\))$/su)?.[1];
  return shared ? [...shared.matchAll(/\.([\w-]+)/gu)].map(([, name]) => name) : [];
}

type Rules = Map<string, Map<string, Set<string>>>;
/** Class → stylesheet → the properties set on it with the weight of a single class. */
const bare: Rules = new Map();
const states: Rules = new Map();

function note(into: Rules, name: string, file: string, set: string[]) {
  const sheets = into.get(name) ?? new Map<string, Set<string>>();
  into.set(name, sheets);
  sheets.set(file, new Set([...(sheets.get(file) ?? []), ...set]));
}

// The themes folder is part of styles.css by import, so it is read and named as that sheet.
for (const file of files(CLIENT, '.css').filter(
  (path) => !path.startsWith(join(CLIENT, 'themes')),
)) {
  const css = readStyles(file).replace(/\/\*[\s\S]*?\*\//gu, ' ');
  for (const [, selectors, body] of css.matchAll(/([^{};]+)\{([^{}]*)\}/gu)) {
    const set = body.split(';').flatMap((line) => line.match(/^\s*([a-z-]+)\s*:/u)?.[1] ?? []);
    for (const selector of splitSelectors(selectors)) {
      const single = selector.match(/^\.([\w-]+)$/u)?.[1];
      if (single) note(bare, single, file, set);
      for (const name of sharedState(selector)) {
        note(bare, name, file, set);
        note(states, name, file, set);
      }
    }
  }
}

const compete = (a: string, b: string) =>
  !a.startsWith('--') && (a === b || LONGHANDS[a]?.test(b) || LONGHANDS[b]?.test(a));

const rulesOf = (rules: Rules, classes: readonly string[]) =>
  classes.flatMap((name) =>
    [...(rules.get(name) ?? [])].map(([file, properties]) => ({ name, file, properties })),
  );
type Rule = ReturnType<typeof rulesOf>[number];

function clash(one: Rule, two: Rule): string[] {
  if (one.file === two.file) return [];
  const shared = [...one.properties].filter((a) => [...two.properties].some((b) => compete(a, b)));
  const where = ({ name, file }: Rule) => `.${name} (${basename(file)})`;
  return shared.length ? [`${where(one)} and ${where(two)}: ${shared.join(', ')}`] : [];
}

/** The class lists the components under `at` put on one element. */
const classNames = (at: string) =>
  files(at, '.tsx')
    .filter((file) => !/\.(test|stories)\.tsx$/u.test(file))
    .flatMap((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /className=(?:"([^"]*)"|\{`((?:[^`$]|\$\{[^}]*\})*)`\}|\{([^}]*)\})/gu,
        ),
      ].map((match) => ({
        file: basename(file),
        classes: [...new Set((match[1] ?? match[2] ?? match[3]).match(/[a-zA-Z][\w-]*/gu))],
      })),
    );

it('no element’s look depends on which stylesheet loads last', () => {
  const found = OWNERS.flatMap((owner) => classNames(join(CLIENT, owner))).flatMap(
    ({ file, classes }) => {
      const rules = rulesOf(bare, classes);
      return rules
        .flatMap((one, at) => rules.slice(at + 1).flatMap((two) => clash(one, two)))
        .map((found) => `${file}: ${found}`);
    },
  );
  expect(found).toEqual([]);
});

it('no component’s rest rule takes a shared hover, press or focus look away', () => {
  const paints = /^(background|color|border)/u;
  const found = [...states.keys()].flatMap((name) =>
    [...(bare.get(name) ?? [])]
      .filter(([file]) => basename(file) !== 'styles.css')
      .flatMap(([file, properties]) => {
        const painted = [...properties].filter((property) => paints.test(property));
        return painted.length ? [`.${name} (${basename(file)}): ${painted.join(', ')}`] : [];
      }),
  );
  expect(found).toEqual([]);
});
