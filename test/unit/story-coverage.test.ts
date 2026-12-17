import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { catalogue, componentsIn } from '../../storybook/checks/components.mjs';

import {
  type CoverageInput,
  coverageBaseline,
  coverageProblems,
  storyCovers,
} from '../../storybook/checks/coverage.mjs';

describe('component catalogue', () => {
  it('finds functions, classes and memo components, and skips contexts and Provider aliases', () => {
    const source = `
      export function Button() { return <button />; }
      class Panel extends React.Component { render() { return <section />; } }
      export const Badge = memo(() => <b />);
      export const Label = React.forwardRef(() => <label />);
      export const AppContext = createContext(null);
      export const AppProvider = AppContext.Provider;
    `;
    expect(componentsIn(source, 'webview/example.tsx')).toEqual([
      {
        id: 'webview/example.tsx#Button',
        name: 'Button',
        file: 'webview/example.tsx',
        exported: true,
      },
      {
        id: 'webview/example.tsx#Panel',
        name: 'Panel',
        file: 'webview/example.tsx',
        exported: false,
      },
      {
        id: 'webview/example.tsx#Badge',
        name: 'Badge',
        file: 'webview/example.tsx',
        exported: true,
      },
      {
        id: 'webview/example.tsx#Label',
        name: 'Label',
        file: 'webview/example.tsx',
        exported: true,
      },
    ]);
  });

  it('finds components returned by a local factory', () => {
    const source = `
      function makeIcon() {
        const Icon = () => <svg />;
        return Icon;
      }
      export const Marker = makeIcon();
    `;
    expect(componentsIn(source, 'webview/icon.tsx').map(({ name }) => name)).toEqual(['Marker']);
  });

  it('finds renderer components, including the 49 exported icons', () => {
    const entries = catalogue(process.cwd());
    const names = entries.map(({ name }) => name);
    expect(names).toContain('Toggle');
    expect(names).toContain('SettingsProvider');
    expect(names).not.toContain('SidebarTreeProvider');
    expect(names).not.toContain('PlanDocContext');
    expect(
      entries.filter(({ file, exported }) => file === 'webview/icons.tsx' && exported),
    ).toHaveLength(49);
  });
});

describe('story coverage', () => {
  const file = 'webview/components/new-thing.tsx';
  const id = `${file}#NewThing`;
  const input: CoverageInput = {
    components: [{ id, file, name: 'NewThing', exported: true, importedBy: [] }],
    screens: [],
    stories: [],
    lists: {},
    baseline: null,
  };
  const lists = (notYet: string[] = [], exempt: { id: string; reason: string }[] = []) => ({
    'lane.json': { notYet, exempt },
  });

  it('names a new exported component that has no story', () => {
    expect(coverageProblems(input)).toEqual([`${id} has no story`]);
  });

  it('reports a stale entry when its story exists', () => {
    expect(
      coverageProblems({
        ...input,
        lists: lists([id]),
        stories: [{ file: 'new-thing.stories.tsx', covers: [id] }],
      }),
    ).toEqual([`${id} is listed in lane.json and has a story`]);
  });

  it('reports a listed component missing from the catalogue', () => {
    expect(coverageProblems({ ...input, components: [], lists: lists([id]) })).toEqual([
      `${id} is listed in lane.json but does not exist`,
    ]);
  });

  it('requires a reason for an exemption', () => {
    expect(coverageProblems({ ...input, lists: lists([], [{ id, reason: ' ' }]) })).toEqual([
      `${id} has an empty reason in lane.json`,
    ]);
  });

  it('reports an id listed twice', () => {
    expect(coverageProblems({ ...input, lists: lists([id, id]) })).toEqual([
      `${id} is listed more than once (lane.json, lane.json)`,
    ]);
  });

  it('reports an id added since the baseline', () => {
    expect(coverageProblems({ ...input, lists: lists([id]), baseline: [] })).toEqual([
      `${id} was added to lane.json after the coverage baseline`,
    ]);
  });

  it('allows moving a notYet entry to exempt', () => {
    expect(
      coverageProblems({
        ...input,
        lists: lists([], [{ id, reason: 'Provider' }]),
        baseline: [id],
      }),
    ).toEqual([]);
  });

  it('reads aliased components and literal screen ids from a story', () => {
    expect(
      storyCovers(
        `
      import { NewThing as Thing } from '../../../webview/components/new-thing';
      import { screenStory as screen } from '../../lib/screen-story';
      const meta = { component: Thing };
      export default meta;
      export const Populated = screen('main-window/populated', {});
    `,
        'storybook\\stories\\components\\new-thing.stories.tsx',
      ),
    ).toEqual([id, 'screen:main-window/populated']);
  });

  it('rejects an id added after the seed commit when main has no lists', () => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-coverage-baseline-'));
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Storybook test', '-c', 'user.email=test@example.com', ...args],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();
    try {
      git('init', '-b', 'main');
      git('commit', '--allow-empty', '-m', 'Main without lists');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      const dir = join(root, 'storybook', 'coverage');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'exempt.json'), JSON.stringify({ notYet: [], exempt: [] }));
      writeFileSync(
        join(dir, 'lane.json'),
        JSON.stringify({ notYet: ['screen:test/initial'], exempt: [] }),
      );
      git('add', 'storybook');
      git('commit', '-m', 'Seed lists');
      const seed = git('rev-parse', 'HEAD');
      writeFileSync(
        join(dir, 'lane.json'),
        JSON.stringify({ notYet: ['screen:test/initial', id], exempt: [] }),
      );
      git('add', 'storybook');
      git('commit', '-m', 'Expand lists');
      const baseline = coverageBaseline(root);
      expect(baseline).toEqual({ commit: seed, ids: ['screen:test/initial'] });
      expect(coverageProblems({ ...input, lists: lists([id]), baseline: baseline.ids })).toEqual([
        `${id} was added to lane.json after the coverage baseline`,
      ]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});
