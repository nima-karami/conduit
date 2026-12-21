import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { changesModel } from '../../../src/changes-view-model';
import type { RepoChanges } from '../../../src/protocol';
import type { ChangesViewMode } from '../../../src/settings';
import { ChangesView } from '../../../webview/components/changes-view';
import { FilesView } from '../../../webview/components/files-view';
import { reviewChanges } from '../../fixtures/review';
import { fileActions, filesHost, shellFolders, shellSession } from '../../fixtures/shell';

const [homeFolder, refFolder] = shellFolders.map((folder) => ({ ...folder, missing: false }));
const repos = [
  { root: homeFolder.path, folder: homeFolder.path, name: homeFolder.name, tag: 'home' },
  { root: refFolder.path, folder: refFolder.path, name: refFolder.name, tag: 'attached' },
] as const;
const repoChanges: RepoChanges[] = repos.map(({ root, name, tag }) => ({
  ...reviewChanges,
  root,
  name,
  tag,
}));
const renderChip = () => null;

function Changes({ view }: { view: ChangesViewMode }) {
  const model = changesModel({
    session: { repos: [...repos], roots: [refFolder.path] },
    repoChanges,
    view,
  });
  if (model.kind === 'no-session') throw new Error('Expected a session');
  return (
    <ChangesView
      model={model}
      collapsedRepos={new Set()}
      activeTarget={null}
      reviewTitle="Review changes"
      onReview={fn()}
      onRefresh={fn()}
      onRetryRepo={fn()}
      onSetView={fn()}
      onOpenDiff={fn()}
      onAction={async () => {}}
      onChangeContextMenu={fn()}
      onRepoHeadContextMenu={fn()}
      onRepoContext={fn()}
      onPickActiveRepo={fn()}
      renderChip={renderChip}
    />
  );
}

/** The Files and Changes views beside each other, as one panel swaps between them in the app. */
function Panels({ width }: { width: number }) {
  const pane = (name: string, children: React.ReactNode) => (
    <aside className="rightpane" data-testid={name} style={{ width, flex: 'none', height: 520 }}>
      {children}
    </aside>
  );
  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {pane(
        'files',
        <FilesView
          {...fileActions}
          sessionId={shellSession.id}
          sections={[homeFolder, refFolder]}
          rowChanges={new Map()}
          osDropSeam={false}
          folderUi={{ treeCache: new Map(), collapsed: new Set() }}
          activeTarget={null}
          onOpenMatch={fn()}
          onDelete={fn()}
          onRenamed={fn()}
          filesPaneRef={{ current: null }}
          searchPaneRef={{ current: null }}
        />,
      )}
      {pane('all', <Changes view="all" />)}
      {pane('active', <Changes view="active" />)}
    </div>
  );
}

const meta = {
  title: 'Components/Shell/Tree headers',
  component: Panels,
  parameters: { host: filesHost() },
  args: { width: 340 },
} satisfies Meta<typeof Panels>;
export default meta;
type Story = StoryObj<typeof meta>;

const one = (root: Element, selector: string) => {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`No ${selector}`);
  return el;
};
/** An element's box, measured from the left of its own panel. */
const box = (el: Element) => {
  const panel = el.closest('.rightpane');
  if (!panel) throw new Error('Outside a panel');
  const { left, width, height } = el.getBoundingClientRect();
  const x = left - panel.getBoundingClientRect().left;
  return { left: x, centre: x + width / 2, width, height };
};
const near = async (actual: number, wanted: number) =>
  expect(Math.abs(actual - wanted), `${actual} vs ${wanted}`).toBeLessThanOrEqual(1);

const headStyle = (bar: Element) => {
  const b = getComputedStyle(bar);
  const t = getComputedStyle(one(bar, '.repo-head__tag--home'));
  return {
    bar: [b.backgroundColor, b.minHeight, b.borderRadius, b.paddingLeft],
    tag: [t.fontSize, t.fontWeight, t.padding, t.borderRadius],
  };
};

/** The same scenario runs in the app in the default theme (test/e2e/tree-chevrons.e2e.mjs); this
 *  carries its geometry through every theme. docs/specs/archive/2026-09-28-tree-chevrons.md §7. */
export const Aligned: Story = {
  play: async ({ canvas, canvasElement }) => {
    const files = canvas.getByTestId('files');
    const all = canvas.getByTestId('all');
    const active = canvas.getByTestId('active');
    await waitFor(() => expect(files.querySelectorAll('.filerow')).toHaveLength(6));
    await expect(files.querySelectorAll('.files__bar'), 'one Files header per root').toHaveLength(
      2,
    );

    // The runner renders every story with reduced motion (storybook/checks/render-judge.mjs).
    await expect(matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);
    for (const chevron of canvasElement.querySelectorAll('.treechev'))
      await expect(getComputedStyle(chevron).transitionDuration, 'a chevron turns at once').toBe(
        '0s',
      );

    for (const bar of files.querySelectorAll('.files__bar')) {
      await expect(bar.firstElementChild?.matches('button.files__collapse')).toBe(true);
      await expect(box(one(bar, '.files__collapse')).left).toBeLessThan(
        box(one(bar, '.files__root-icon')).left,
      );
    }

    const folderRow = one(files, '.filerow[aria-level="1"]:has(.treechev)');
    const fileRow = one(files, '.filerow[aria-level="1"]:not(:has(.treechev))');
    const chevron = box(one(files, '.files__bar .treechev')).centre;
    await near(box(one(all, '.repo-head .treechev')).centre, chevron);
    await near(box(one(folderRow, '.treechev')).centre, chevron);

    const glyph = box(one(files, '.files__root-icon')).left;
    await near(box(one(all, '.repo-head__glyph')).left, glyph);
    await expect(one(active, '.repo-head .treechev-spacer--head')).toBeInTheDocument();
    await near(box(one(active, '.repo-head__glyph')).left, glyph);

    const change = one(all, '.change');
    await near(box(change).height, 22);
    await near(box(fileRow).height, 22);
    await near(box(change).left, box(fileRow).left);
    await near(box(one(change, '.change__kind')).left, box(fileRow.children[1]).left);
    await expect(getComputedStyle(change).borderRadius).toBe(
      getComputedStyle(fileRow).borderRadius,
    );

    // They are laid out at rest and only painted on hover, so their place can be read here.
    for (const row of all.querySelectorAll('.change')) {
      const r = row.getBoundingClientRect();
      const a = one(row, '.change__row-actions').getBoundingClientRect();
      await expect(a.height).toBeGreaterThan(0);
      await expect(a.top, 'row actions above the row').toBeGreaterThanOrEqual(r.top - 1);
      await expect(a.bottom, 'row actions below the row').toBeLessThanOrEqual(r.bottom + 1);
      await expect(a.right, 'row actions past the row').toBeLessThanOrEqual(r.right + 1);
    }

    const filesHead = headStyle(one(files, '.files__bar'));
    await expect(filesHead.bar[1]).toBe('32px');
    await expect(headStyle(one(all, '.repo-head--home'))).toEqual(filesHead);
  },
};

export const OneCollapsed: Story = {
  play: async ({ canvas }) => {
    const files = canvas.getByTestId('files');
    const all = canvas.getByTestId('all');
    await waitFor(() => expect(files.querySelectorAll('.filerow')).toHaveLength(6));
    await userEvent.click(files.querySelectorAll('.files__collapse')[1]);
    await userEvent.click(all.querySelectorAll('.repo-head__chev')[1]);
    for (const panel of [files, all]) {
      const states = () =>
        [...panel.querySelectorAll('.treechev')].map((chevron) => ({
          open: chevron.closest('[aria-expanded]')?.getAttribute('aria-expanded'),
          transform: getComputedStyle(chevron).transform,
          width: chevron.getBoundingClientRect().width,
        }));
      await waitFor(() => {
        for (const { open, transform } of states())
          expect(transform).toBe(open === 'true' ? 'matrix(0, 1, -1, 0, 0, 0)' : 'none');
      });
      await expect(new Set(states().map(({ open }) => open))).toEqual(new Set(['true', 'false']));
      for (const { width } of states()) await near(width, 12);
    }
  },
};

const chevronStaysClear: Story['play'] = async ({ canvas }) => {
  await waitFor(() =>
    expect(canvas.getByTestId('files').querySelectorAll('.filerow')).toHaveLength(6),
  );
  for (const name of ['files', 'all']) {
    for (const head of canvas.getByTestId(name).querySelectorAll('.files__bar, .repo-head')) {
      const chevron = one(head, '.treechev');
      const c = chevron.getBoundingClientRect();
      for (const el of head.querySelectorAll(':scope > *, :scope > .repo-head__line > *')) {
        const r = el.getBoundingClientRect();
        if (el.contains(chevron) || r.width === 0 || r.height === 0) continue;
        const overlaps =
          r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top;
        await expect(overlaps, `${el.className} over the chevron`).toBe(false);
      }
    }
  }
};
export const Narrow: Story = { args: { width: 280 }, play: chevronStaysClear };
export const Narrowest: Story = {
  args: { width: 200 },
  play: async (context) => {
    await chevronStaysClear(context);
    const tag = one(context.canvas.getByTestId('files'), '.repo-head__tag--home');
    await expect(tag).toHaveTextContent('Home');
    const { width, height } = tag.getBoundingClientRect();
    await expect(Math.max(width, height)).toBeLessThanOrEqual(1);
  },
};

/** Forced colours repaint the chevron from the system palette: its stroke must follow, or the
 *  glyph disappears. Computed `color` is always a system colour there, so the stroke is the check. */
export const ForcedColours: Story = {
  parameters: { forcedColors: 'active' },
  play: async ({ canvas, canvasElement }) => {
    await expect(matchMedia('(forced-colors: active)').matches, 'rendered in forced colours').toBe(
      true,
    );
    await waitFor(() =>
      expect(canvas.getByTestId('files').querySelectorAll('.filerow')).toHaveLength(6),
    );
    const chevrons = [...canvasElement.querySelectorAll('.treechev')];
    await expect(chevrons.length).toBeGreaterThan(0);
    for (const chevron of chevrons) {
      const stroke = getComputedStyle(one(chevron, 'path')).stroke;
      await expect(stroke, 'a chevron stroke is drawn').not.toMatch(/^(none|rgba\(0, 0, 0, 0\))$/);
      await expect(stroke, 'a chevron stroke follows its colour').toBe(
        getComputedStyle(chevron).color,
      );
    }
  },
};

const hoveredRow = '[data-testid="all"] .change';
/** A theme's own `:hover` rule can move the row actions; only a real pointer applies it, so the
 *  runner rests one on the first Changes row (`hover`, storybook/checks/render.mjs). */
export const HoveredRow: Story = {
  parameters: { hover: hoveredRow },
  play: async ({ canvasElement }) => {
    const row = await waitFor(() => one(canvasElement, hoveredRow));
    const actions = one(row, '.change__row-actions');
    await waitFor(
      () => {
        expect(row.matches(':hover'), 'the pointer rests on the row').toBe(true);
        expect(getComputedStyle(actions).opacity).toBe('1');
      },
      { timeout: 10_000 },
    );
    const r = row.getBoundingClientRect();
    const a = actions.getBoundingClientRect();
    await expect(a.top, 'row actions above the row').toBeGreaterThanOrEqual(r.top - 1);
    await expect(a.bottom, 'row actions below the row').toBeLessThanOrEqual(r.bottom + 1);
    await expect(a.left, 'row actions before the row').toBeGreaterThanOrEqual(r.left - 1);
    await expect(a.right, 'row actions past the row').toBeLessThanOrEqual(r.right + 1);
  },
};
