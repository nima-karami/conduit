import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { catalogue, componentsIn } from './components.mjs';

import {
  type CoverageInput,
  coverageBaseline,
  coverageProblems,
  storyCovers,
} from './coverage.mjs';
import { SCREEN_STATES } from './screen-states.mjs';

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
    expect(componentsIn(source, 'packages/client/example.tsx')).toEqual([
      {
        id: 'packages/client/example.tsx#Button',
        name: 'Button',
        file: 'packages/client/example.tsx',
        exported: true,
      },
      {
        id: 'packages/client/example.tsx#Panel',
        name: 'Panel',
        file: 'packages/client/example.tsx',
        exported: false,
      },
      {
        id: 'packages/client/example.tsx#Badge',
        name: 'Badge',
        file: 'packages/client/example.tsx',
        exported: true,
      },
      {
        id: 'packages/client/example.tsx#Label',
        name: 'Label',
        file: 'packages/client/example.tsx',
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
    expect(componentsIn(source, 'packages/client/icon.tsx').map(({ name }) => name)).toEqual([
      'Marker',
    ]);
  });

  it('finds renderer components, including the 48 exported icons', () => {
    const entries = catalogue(process.cwd());
    const names = entries.map(({ name }) => name);
    expect(names).toContain('Toggle');
    expect(entries).toContainEqual(
      expect.objectContaining({ id: 'packages/ui/status-message.tsx#StatusMessage' }),
    );
    expect(names).toContain('SettingsProvider');
    expect(names).not.toContain('SidebarTreeProvider');
    expect(names).not.toContain('PlanDocContext');
    expect(
      entries.filter(({ file, exported }) => file === 'packages/client/icons.tsx' && exported),
    ).toHaveLength(48);
  });

  it('omits exported test fixtures beside renderer components', () => {
    const root = mkdtempSync(join(tmpdir(), 'conduit-story-catalogue-'));
    try {
      const renderer = join(root, 'packages', 'client');
      mkdirSync(renderer, { recursive: true });
      mkdirSync(join(root, 'packages', 'ui'), { recursive: true });
      writeFileSync(
        join(renderer, 'button.tsx'),
        'export function Button() { return <button />; }',
      );
      writeFileSync(
        join(renderer, 'button.test.tsx'),
        'export function TestButton() { return <button />; }',
      );
      expect(catalogue(root).map(({ name }) => name)).toEqual(['Button']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('story coverage', () => {
  const file = 'packages/client/components/new-thing.tsx';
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
      import { NewThing as Thing } from '../../../../packages/client/components/new-thing';
      import { screenStory as screen } from '../../lib/screen-story';
      const meta = { component: Thing };
      export default meta;
      export const Populated = screen('main-window/populated', {});
    `,
        'tools\\storybook\\stories\\components\\new-thing.stories.tsx',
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
      const dir = join(root, 'tools/storybook', 'coverage');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'exempt.json'), JSON.stringify({ notYet: [], exempt: [] }));
      writeFileSync(
        join(dir, 'lane.json'),
        JSON.stringify({ notYet: ['screen:test/initial'], exempt: [] }),
      );
      git('add', 'tools/storybook');
      git('commit', '-m', 'Seed lists');
      const seed = git('rev-parse', 'HEAD');
      writeFileSync(
        join(dir, 'lane.json'),
        JSON.stringify({ notYet: ['screen:test/initial', id], exempt: [] }),
      );
      git('add', 'tools/storybook');
      git('commit', '-m', 'Expand lists');
      const baseline = coverageBaseline(root);
      expect(baseline).toMatchObject({ commit: seed, ids: ['screen:test/initial'] });
      expect(coverageProblems({ ...input, lists: lists([id]), baseline: baseline.ids })).toEqual([
        `${id} was added to lane.json after the coverage baseline`,
      ]);
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

describe('component export forms', () => {
  const file = 'packages/client/example.tsx';
  const ids = (source: string) =>
    componentsIn(source, file)
      .filter((entry) => entry.exported)
      .map(({ id }) => id);

  it('catalogues an anonymous default export', () => {
    expect(ids('export default function () { return <div />; }')).toEqual([`${file}#default`]);
  });
  it('catalogues a default memo expression', () => {
    expect(ids('export default memo(() => <div />);')).toEqual([`${file}#default`]);
  });
  it('catalogues a let binding', () => {
    expect(ids('export let View = () => <div />;')).toEqual([`${file}#View`]);
  });
  it('catalogues a memo of a local component', () => {
    expect(ids('const A = () => <div />; export const B = memo(A);')).toEqual([`${file}#B`]);
  });
  it('catalogues a lazy component', () => {
    expect(
      ids("import { lazy } from 'react'; export const Panel = lazy(() => import('./panel'));"),
    ).toEqual([`${file}#Panel`]);
  });
  it('catalogues a component made with an imported wrapper', () => {
    expect(
      ids("import { memo as wrap } from 'react'; export const Panel = wrap(() => <div />);"),
    ).toEqual([`${file}#Panel`]);
  });
  it('catalogues a component made with an imported factory', () => {
    expect(
      componentsIn(
        "import { makeIcon } from './factory'; export const Marker = makeIcon('marker');",
        file,
        (path) =>
          path === 'packages/client/factory.tsx'
            ? 'export function makeIcon() { return () => <svg />; }'
            : undefined,
      ).map(({ id }) => id),
    ).toEqual([`${file}#Marker`]);
  });
  it('catalogues a createElement body', () => {
    expect(
      ids(
        "import { createElement as el } from 'react'; export function Panel() { return el('div'); }",
      ),
    ).toEqual([`${file}#Panel`]);
  });
  it('catalogues an alias assignment', () => {
    expect(ids('const Foo = () => <div />; export const Bar = Foo;')).toEqual([`${file}#Bar`]);
  });
  it('uses the public name of a renamed export', () => {
    expect(ids('const Foo = () => <div />; export { Foo as Bar };')).toEqual([`${file}#Bar`]);
  });
  it('catalogues an exported lowercase component renamed to PascalCase', () => {
    expect(ids('const foo = () => <div />; export { foo as Bar };')).toEqual([`${file}#Bar`]);
  });
  it('rejects an unclassified capitalized export by name', () => {
    expect(() => ids('export const UnknownView = factoryWithUnknownOrigin();')).toThrow(
      `${file}#UnknownView`,
    );
  });
});

describe('coverage bypasses', () => {
  const story = 'tools/storybook/stories/components/new-thing.stories.tsx';
  const preamble = "import { NewThing } from '../../../../packages/client/components/new-thing';";
  const screenImport = "import { screenStory } from '../../lib/screen-story';";
  const screenId = 'screen:main-window/populated';

  it('ignores a file without named story exports', () => {
    expect(storyCovers(`${preamble} export default { component: NewThing };`, story)).toEqual([]);
  });
  it('ignores an unexported screenStory call', () => {
    expect(
      storyCovers(
        `
      ${screenImport} export default {};
      const internal = screenStory('main-window/populated', {});
      export const Other = {};
    `,
        story,
      ),
    ).toEqual([]);
  });
  it('counts a named export of a screenStory binding', () => {
    expect(
      storyCovers(
        `
      ${screenImport} export default {};
      const internal = screenStory('main-window/populated', {});
      export { internal as Populated };
    `,
        story,
      ),
    ).toEqual([screenId]);
  });
  it('rejects coversFile on any module other than the icon gallery', () => {
    expect(() =>
      storyCovers(
        `
      export default { parameters: { coversFile: 'packages/client/components/new-thing.tsx' } };
      export const Populated = {};
    `,
        story,
      ),
    ).toThrow('coversFile is reserved for packages/client/icons.tsx');
  });
  it('rejects a removed screen state', () => {
    expect(
      coverageProblems({
        components: [],
        screens: [],
        stories: [],
        lists: {},
        baseline: [],
        baselineScreens: [screenId],
      }),
    ).toEqual([`${screenId} was removed after the coverage baseline`]);
  });
  const removedState = (retired: { id: string; reason: string }[], screens: string[] = []) =>
    coverageProblems({
      components: [],
      screens,
      stories: screens.map((id) => ({ file: story, covers: [id] })),
      lists: {},
      baseline: [],
      baselineScreens: [screenId],
      retired,
    });
  it('accepts a removed screen state that is listed as retired with a reason', () => {
    expect(removedState([{ id: screenId, reason: 'The owner removed it.' }])).toEqual([]);
  });
  it('requires a reason for a retired state', () => {
    expect(removedState([{ id: screenId, reason: ' ' }])).toEqual([
      `${screenId} has an empty reason in retired.json`,
    ]);
  });
  it('keeps an entry valid once the baseline no longer has the state', () => {
    const id = 'screen:main-window/unknown';
    expect(
      removedState([
        { id: screenId, reason: 'Removed.' },
        { id, reason: 'Removed.' },
      ]),
    ).toEqual([]);
  });
  it('reports a retired state that still exists', () => {
    expect(removedState([{ id: screenId, reason: 'Removed.' }], [screenId])).toEqual([
      `${screenId} is listed in retired.json but still exists`,
    ]);
  });
  it('rejects relisting a previously covered state', () => {
    expect(
      coverageProblems({
        components: [],
        screens: [screenId],
        stories: [],
        baseline: [screenId],
        lists: { 'lane.json': { notYet: [screenId], exempt: [] } },
        historicalCoverage: [screenId],
      }),
    ).toEqual([`${screenId} is listed in lane.json but had a story earlier`]);
  });
});

describe('git coverage baselines', () => {
  function withGit(run: (root: string, git: (...args: string[]) => string) => void) {
    const root = mkdtempSync(join(tmpdir(), 'conduit-coverage-history-'));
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
      run(root, git);
    } finally {
      rmSync(root, { recursive: true });
    }
  }

  it('uses the first parent for a push to main and reads its screen states', () => {
    withGit((root, git) => {
      mkdirSync(join(root, 'tools/storybook', 'coverage'), { recursive: true });
      mkdirSync(join(root, 'tools/storybook', 'checks'), { recursive: true });
      const list = join(root, 'tools/storybook', 'coverage', 'exempt.json');
      const screen = join(root, 'tools/storybook', 'checks', 'screen-states.mjs');
      writeFileSync(list, JSON.stringify({ notYet: ['screen:test/initial'], exempt: [] }));
      writeFileSync(screen, "export const SCREEN_STATES = ['test/initial'];");
      git('add', 'tools/storybook');
      git('commit', '-m', 'Seed lists and states');
      const parent = git('rev-parse', 'HEAD');
      writeFileSync(list, JSON.stringify({ notYet: ['screen:test/new'], exempt: [] }));
      writeFileSync(screen, "export const SCREEN_STATES = ['test/new'];");
      git('commit', '-am', 'Change the lists and states');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(coverageBaseline(root)).toMatchObject({
        commit: parent,
        ids: ['screen:test/initial'],
        screens: ['screen:test/initial'],
      });
    });
  });

  it('preserves baseline IDs and earlier stories when their source moves', () => {
    withGit((root, git) => {
      const dir = join(root, 'storybook', 'coverage');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'exempt.json'),
        JSON.stringify({
          notYet: ['webview/toggle.tsx#Toggle', 'webview/retired.tsx#Retired'],
          exempt: [],
        }),
      );
      mkdirSync(join(root, 'webview'));
      writeFileSync(
        join(root, 'webview', 'toggle.tsx'),
        'export function Toggle() { return <button />; }',
      );
      writeFileSync(join(root, 'webview', 'retired.tsx'), 'export const Retired = () => <i />;');
      git('add', 'storybook', 'webview');
      git('commit', '-m', 'Seed the list');
      const stories = join(root, 'storybook', 'stories');
      mkdirSync(stories);
      const story = join(stories, 'test.stories.tsx');
      writeFileSync(
        story,
        "import { Toggle } from '../../webview/toggle'; export default { component: Toggle }; export const On = {};",
      );
      git('add', 'storybook');
      git('commit', '-m', 'Cover Toggle');
      git('rm', 'storybook/stories/test.stories.tsx');
      git('commit', '-m', 'Remove the story');
      mkdirSync(join(root, 'tools'), { recursive: true });
      git('mv', 'storybook', 'tools/storybook');
      git('commit', '-m', 'Move Storybook');
      const feature = join(root, 'packages', 'client', 'settings');
      mkdirSync(feature, { recursive: true });
      git('mv', 'webview/toggle.tsx', 'packages/client/settings/toggle.tsx');
      const unrelated = join(root, 'packages', 'client', 'unrelated');
      mkdirSync(unrelated, { recursive: true });
      writeFileSync(
        join(unrelated, 'toggle.tsx'),
        'export function Toggle() { return <section />; }',
      );
      git('rm', 'webview/retired.tsx');
      writeFileSync(
        join(unrelated, 'retired.tsx'),
        'export function Retired() { return <section>Unrelated component</section>; }',
      );
      git('add', 'packages');
      const staged = coverageBaseline(root);
      git('commit', '-m', 'Move Toggle and add unrelated files');
      const id = 'packages/client/settings/toggle.tsx#Toggle';
      expect(staged).toMatchObject({
        ids: [id, 'webview/retired.tsx#Retired'],
        historicalCoverage: [id],
      });
      expect(coverageBaseline(root)).toMatchObject({
        ids: [id, 'webview/retired.tsx#Retired'],
        historicalCoverage: [id],
      });
    });
  });

  it('skips invalid historical stories and still passes both history checks into the CLI', () => {
    withGit((root, git) => {
      const coverage = join(root, 'tools/storybook', 'coverage');
      const checks = join(root, 'tools/storybook', 'checks');
      const stories = join(root, 'tools/storybook', 'stories');
      mkdirSync(coverage, { recursive: true });
      mkdirSync(checks);
      mkdirSync(stories);
      mkdirSync(join(root, 'packages/ui'), { recursive: true });
      mkdirSync(join(root, 'packages/client'), { recursive: true });
      writeFileSync(
        join(root, 'packages/client', 'toggle.tsx'),
        'export function Toggle() { return <button />; }',
      );
      const covered = 'packages/client/toggle.tsx#Toggle';
      const removed = 'retired-screen/populated';
      const screens = SCREEN_STATES.map((id) => `screen:${id}`);
      writeFileSync(
        join(checks, 'screen-states.mjs'),
        `export const SCREEN_STATES = ${JSON.stringify([...SCREEN_STATES, removed])};`,
      );
      const list = join(coverage, 'exempt.json');
      writeFileSync(
        list,
        JSON.stringify({ notYet: [covered, ...screens, `screen:${removed}`], exempt: [] }),
      );
      git('add', '.');
      git('commit', '-m', 'Seed coverage');
      const bad = 'tools/storybook/stories/bad.stories.tsx';
      const valid = 'tools/storybook/stories/toggle.stories.tsx';
      writeFileSync(join(root, bad), 'export const = ;');
      writeFileSync(
        join(root, valid),
        "import { Toggle } from '../../../packages/client/toggle'; export default { component: Toggle }; export const On = {};",
      );
      git('add', 'tools/storybook');
      git('commit', '-m', 'Add stories');
      git('rm', bad, valid);
      git('commit', '-m', 'Remove stories');
      mkdirSync(stories, { recursive: true });
      writeFileSync(list, JSON.stringify({ notYet: [covered, ...screens], exempt: [] }));

      const cliUrl = pathToFileURL(resolve('tools/storybook/checks/coverage.mjs')).href;
      const runCoverage = () =>
        spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import { main } from ${JSON.stringify(cliUrl)}; main(process.argv[1]);`,
            root,
          ],
          { encoding: 'utf8' },
        );
      const cli = runCoverage();
      expect(cli.status, cli.stderr).toBe(1);
      expect(cli.stderr).toContain(
        'Skipping historical story tools/storybook/stories/bad.stories.tsx',
      );
      expect(cli.stderr).toContain(`${covered} is listed in exempt.json but had a story earlier`);
      expect(cli.stderr).toContain(`screen:${removed} was removed after the coverage baseline`);

      writeFileSync(
        join(coverage, 'retired.json'),
        JSON.stringify([{ id: `screen:${removed}`, reason: 'The owner removed it.' }]),
      );
      expect(runCoverage().stderr).not.toContain('was removed after the coverage baseline');
      git('add', 'tools/storybook/coverage/retired.json');
      git('commit', '-m', 'Retire the state');
      git('commit', '--allow-empty', '-m', 'A later change');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      expect(() => coverageBaseline(root)).not.toThrow();

      writeFileSync(join(root, bad), 'export const = ;');
      const strict = runCoverage();
      expect(strict.status).toBe(1);
      expect(strict.stderr).toMatch(/^tools\/storybook\/stories\/bad\.stories\.tsx:/m);
    });
  });

  it('rejects shallow history before probing for coverage seeds', () => {
    withGit((root, git) => {
      mkdirSync(join(root, 'tools/storybook', 'coverage'), { recursive: true });
      writeFileSync(
        join(root, 'tools/storybook', 'coverage', 'exempt.json'),
        JSON.stringify({ notYet: [], exempt: [] }),
      );
      git('add', 'tools/storybook');
      git('commit', '-m', 'Seed lists');
      // Mark the tip as the shallow boundary as a depth-one clone would.
      writeFileSync(join(root, '.git', 'shallow'), `${git('rev-parse', 'HEAD')}\n`);
      expect(() => coverageBaseline(root)).toThrow('git fetch --unshallow');
    });
  });
});

describe('coverage review cases', () => {
  const file = 'packages/client/example.tsx';
  const story = 'tools/storybook/stories/example.stories.tsx';
  it('catalogues an uppercase component', () => {
    expect(componentsIn('export const QR = () => <svg />;', file).map(({ name }) => name)).toEqual([
      'QR',
    ]);
  });
  it('diagnoses destructured and wildcard exports together', () => {
    expect(() =>
      componentsIn("export const { Foo } = source; export * from './other';", file),
    ).toThrow(/destructured export[\s\S]*star export/i);
  });
  it('accepts portal, children and null returns and a local wrapper', () => {
    expect(
      componentsIn(
        `
      import { createPortal } from 'react-dom';
      export function Overlay() { return createPortal(content, document.body); }
      export function Children({ children }) { return children; }
      export function Hidden() { return null; }
      function wrap() { return memo(() => <div />); }
      export const Wrapped = wrap();
      export const DisplayOptions = {};
      export class Config {}
    `,
        file,
      )
        .filter(({ exported }) => exported)
        .map(({ name }) => name),
    ).toEqual(['Overlay', 'Children', 'Hidden', 'Wrapped']);
  });
  it('resolves imported data factories and non-component re-exports without listing them', () => {
    const factory =
      'export function loadState() { return { active: false }; } export class Config {} export const Panel = () => <div />;';
    const entries = componentsIn(
      `
      import { loadState } from './shared';
      export const DefaultState = loadState();
      export { Config, Panel as PublicPanel } from './shared';
    `,
      file,
      (name) => (name === 'packages/client/shared.tsx' ? factory : undefined),
    );
    expect(entries.map(({ name }) => name)).toEqual(['PublicPanel']);
  });

  it('rejects null renders and hidden stories', () => {
    expect(() =>
      storyCovers('export default {}; export const Empty = { render: () => null };', story),
    ).toThrow(/null/i);
    expect(() =>
      storyCovers("export default { tags: ['!dev'] }; export const Hidden = {};", story),
    ).toThrow(/!dev/);
  });
  it('requires a rendered icon gallery to use coversFile', () => {
    expect(() =>
      storyCovers(
        `
      export default { parameters: { coversFile: 'packages/client/icons.tsx' } };
      export const Empty = {};
    `,
        story,
      ),
    ).toThrow(/icon gallery requires a render/i);
  });
  it('explains coverage forms the parser refuses', () => {
    expect(() =>
      storyCovers(
        "import * as Parts from '../../../packages/client/example'; export default { component: Parts.Panel }; export const S = {};",
        story,
      ),
    ).toThrow(/namespace/i);
    expect(() =>
      storyCovers('const meta = {}; export { meta as default }; export const S = {};', story),
    ).toThrow(/export default/i);
    expect(() => storyCovers('export default { ...base }; export const S = {};', story)).toThrow(
      /spread/i,
    );
  });
});
