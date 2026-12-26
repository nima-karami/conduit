import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { NamedPath } from './named-path';

const texts = (node: React.ReactElement) =>
  [...renderToStaticMarkup(node).matchAll(/>([^<>]+)</g)].map((found) => found[1]);

it('names the file first and keeps the near end of its folder', () => {
  expect(texts(<NamedPath path="/tmp/a/home/.claude/settings.json" />)).toEqual([
    'settings.json',
    '…/home/.claude',
  ]);
  expect(texts(<NamedPath path="Team docs/Docs/guide.md" />)).toEqual([
    'guide.md',
    'Team docs/Docs',
  ]);
  expect(texts(<NamedPath path="notes.md" />)).toEqual(['notes.md']);
  expect(texts(<NamedPath path="Docs/code-review/SKILL.md" name="code-review" />)).toEqual([
    'code-review',
    'Docs',
  ]);
});
