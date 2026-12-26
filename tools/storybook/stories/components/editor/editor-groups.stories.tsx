import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useRef, useState } from 'react';
import { UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons, useArgs } from 'storybook/preview-api';
import { expect, fn, userEvent, waitFor } from 'storybook/test';
import { DocTabs } from '../../../../../packages/client/editor/doc-tabs';
import { DocView } from '../../../../../packages/client/editor/doc-view';
import type { OpenDoc } from '../../../../../packages/client/editor/docs';
import { EditorGroupPane } from '../../../../../packages/client/editor/editor-group-pane';
import { EditorGroups } from '../../../../../packages/client/editor/editor-groups';
import { WebView } from '../../../../../packages/client/web/web-view';
import {
  editorCode,
  editorGroup,
  editorHtml,
  editorSecondGroup,
  editorWebUrl,
} from '../../../fixtures/editor';
import { markdownDoc } from '../../../fixtures/viewers';
import { observeStoryGuests } from '../../../fixtures/webview-guest';

const meta = {
  component: EditorGroups,
  title: 'Components/Editor/EditorGroups',
  parameters: { layout: 'fullscreen' },
  render: function GroupsExample(args) {
    const root = useRef<HTMLElement>(null);
    useEffect(() => {
      if (!root.current) return;
      return observeStoryGuests(root.current, () => ({
        state: 'loaded',
        html: editorHtml.content,
        title: 'Orchard catalogue',
      }));
    }, []);
    const [, updateArgs] = useArgs<typeof args>();
    const [resize, setResize] = useState<{ base: number; ratio: number } | null>(null);
    const ratio = resize?.base === args.ratio ? resize.ratio : args.ratio;
    const focusGroup: typeof args.onFocusGroup = (group) => {
      if (group !== args.layout.activeGroup)
        updateArgs({ layout: { ...args.layout, activeGroup: group } });
      args.onFocusGroup(group);
    };
    return (
      <main ref={root} className="centerpane" style={{ height: '100vh' }}>
        <EditorGroups
          {...args}
          ratio={ratio}
          onRatioCommit={(ratio) => {
            setResize({ base: args.ratio, ratio });
            args.onRatioCommit(ratio);
          }}
          onFocusGroup={focusGroup}
          renderGroup={(view) => {
            const [doc] = view.docs;
            const active = view.group === args.layout.activeGroup;
            return (
              <EditorGroupPane
                key={view.group}
                group={view.group}
                active={active}
                onFocusGroup={focusGroup}
                tabs={
                  <DocTabs
                    group={view.group}
                    groupActive={active}
                    docs={view.docs}
                    activeId={view.activeDocId}
                    previewIds={view.previewIds}
                    showTerminal={view.group === 1}
                    split={{
                      disabledReason:
                        args.layout.groups.length > 1 ? 'The editor is already split' : null,
                      onSplit: fn(),
                    }}
                    terminalIcon={{ type: 'kind', kind: 'terminal' }}
                    terminalLabel="Compass workspace"
                    onSelect={fn()}
                    onClose={fn()}
                  />
                }
              >
                <div className="termwrap">
                  {doc.kind === 'web' ? null : (
                    <DocView doc={doc} file={view.group === 1 ? editorCode : markdownDoc} />
                  )}
                </div>
              </EditorGroupPane>
            );
          }}
        />
      </main>
    );
  },
  args: {
    layout: { activeGroup: 1, groups: [editorGroup], webDocs: [] },
    ratio: 0.5,
    onRatioCommit: fn(),
    renderGroup: fn(),
    webDocs: [],
    webPlacement: fn((_id: string): { group: 1 | 2; visible: boolean } | null => null),
    renderWeb: fn(),
    onFocusGroup: fn(),
    onMoveTab: fn(),
    terminalGroup: 1,
  },
} satisfies Meta<typeof EditorGroups>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Single: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.view-lines')).toHaveTextContent('recount'),
    );
  },
};
export const Split: Story = {
  args: { layout: { activeGroup: 2, groups: [editorGroup, editorSecondGroup], webDocs: [] } },
};
export const ResizeFocused: Story = {
  ...Split,
  play: async ({ canvas }) => {
    const divider = canvas.getByRole('separator');
    divider.focus();
    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    await waitFor(() => expect(Number(divider.getAttribute('aria-valuenow'))).toBeLessThan(50));
  },
};

const webDoc = {
  ...editorGroup.docs[0],
  id: `web:${editorWebUrl}`,
  path: editorWebUrl,
  kind: 'web',
  title: 'Orchard catalogue',
} satisfies OpenDoc;
export const PlacedWebTab: Story = {
  args: {
    layout: {
      activeGroup: 2,
      groups: [editorGroup, { ...editorSecondGroup, docs: [webDoc], activeDocId: webDoc.id }],
      webDocs: [webDoc],
    },
    webDocs: [webDoc],
    webPlacement: fn((id: string): { group: 2; visible: true } | null =>
      id === webDoc.id ? { group: 2, visible: true } : null,
    ),
    renderWeb: fn((doc: OpenDoc, onGuestFocus: () => void) => (
      <WebView url={doc.path} onGuestFocus={onGuestFocus} />
    )),
  },
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(canvasElement.querySelector('.webhost[data-group="2"] iframe')).toBeVisible(),
    );
  },
};

const manyDocs = Array.from(
  { length: 14 },
  (_, i): OpenDoc => ({
    ...editorGroup.docs[0],
    id: `file:/demo/a-long-module-name-for-overflow-${i + 1}.ts`,
    path: `/demo/a-long-module-name-for-overflow-${i + 1}.ts`,
    title: `a-long-module-name-for-overflow-${i + 1}.ts`,
  }),
);
/** The strip layout test/e2e/scenarios/document-editor/tab-strip-overflow.e2e.mjs drives in one theme, in all of them. The
 *  right strip doesn't overflow, so it is what the left one is held to. */
export const OverflowingSplit: Story = {
  args: {
    layout: {
      activeGroup: 1,
      groups: [{ ...editorGroup, docs: manyDocs, activeDocId: manyDocs[0].id }, editorSecondGroup],
      webDocs: [],
    },
  },
  play: async ({ canvasElement }) => {
    const strips = [...canvasElement.querySelectorAll('.editor-group .tabbar')];
    const [left, right] = strips;
    await waitFor(() => expect(left.scrollWidth).toBeGreaterThan(left.clientWidth + 1));
    await expect(right.scrollWidth).toBeLessThanOrEqual(right.clientWidth + 1);

    const layout = (strip: Element) => ({
      row: strip.closest('.tabbar-wrap')?.getBoundingClientRect().height,
      strip: strip.getBoundingClientRect().height,
      tops: [
        ...new Set(
          [...strip.querySelectorAll('[data-tabid]')].map((tab) =>
            Math.round(tab.getBoundingClientRect().top),
          ),
        ),
      ],
    });
    await expect(layout(left)).toEqual(layout(right));
    // A headless browser draws no scrollbar, so one that takes height in the app shows only here.
    for (const strip of strips) await expect(getComputedStyle(strip).scrollbarWidth).toBe('none');

    const [a, b] = canvasElement.querySelectorAll('.editor-group > .tabbar-wrap');
    const gap = b.getBoundingClientRect().left - a.getBoundingClientRect().right;
    const rule = Number.parseFloat(getComputedStyle(b).borderLeftWidth);
    await expect(
      Math.max(gap, rule),
      'a gutter or a rule between the strips',
    ).toBeGreaterThanOrEqual(1);
  },
};

/** A strip's row height, its own height, and the top of every tab it paints in view. */
const stripLayout = (group: Element) => {
  const strip = group.querySelector('.tabbar');
  const row = group.querySelector('.tabbar-wrap');
  if (!strip || !row) throw new Error('No tab strip');
  const s = strip.getBoundingClientRect();
  const round = (n: number) => Math.round(n * 10) / 10;
  return {
    overflowing: strip.scrollWidth > strip.clientWidth + 1,
    layout: {
      row: round(row.getBoundingClientRect().height),
      strip: round(s.height),
      tops: [
        ...new Set(
          [...strip.querySelectorAll('[data-tabid]')]
            .map((tab) => tab.getBoundingClientRect())
            .filter((r) => r.right > s.left && r.left < s.right)
            .map((r) => round(r.top)),
        ),
      ],
    },
  };
};

/** One group with one file sets the strip's height and tab top; overflowing it, then splitting
 *  beside it, keeps them. OverflowingSplit compares the two strips with each other, so a rule that
 *  moves both the same way only shows against this baseline. */
export const OverflowKeepsOneFileLayout: Story = {
  play: async ({ canvasElement, id }) => {
    const groups = () => [...canvasElement.querySelectorAll('.editor-group')];
    const show = (layout: (typeof meta.args)['layout']) =>
      addons.getChannel().emit(UPDATE_STORY_ARGS, { storyId: id, updatedArgs: { layout } });
    await waitFor(() => expect(groups()).toHaveLength(1));
    const base = stripLayout(groups()[0]);
    await expect(base.overflowing).toBe(false);
    await expect(base.layout.tops).toHaveLength(1);

    const overflowing = { ...editorGroup, docs: manyDocs, activeDocId: manyDocs[0].id };
    show({ activeGroup: 1, groups: [overflowing], webDocs: [] });
    await waitFor(() => expect(stripLayout(groups()[0]).overflowing).toBe(true));
    await expect(stripLayout(groups()[0]).layout, 'one overflowing strip').toEqual(base.layout);

    show({ activeGroup: 1, groups: [overflowing, editorSecondGroup], webDocs: [] });
    await waitFor(() => expect(groups()).toHaveLength(2));
    const [left, right] = groups().map(stripLayout);
    await expect(left.overflowing).toBe(true);
    await expect(right.overflowing).toBe(false);
    await expect(left.layout, 'the overflowing left strip after a split').toEqual(base.layout);
    await expect(right.layout, 'the right strip after a split').toEqual(base.layout);
  },
};
