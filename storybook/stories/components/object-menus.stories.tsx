import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, userEvent, waitFor } from 'storybook/test';
import { defaultSidebarUi } from '../../../src/sidebar-state';
import { App } from '../../../webview/app';
import { connected, demoActiveSessionId, demoHome, stateMessage } from '../../fixtures/base';
import type { StoryHostSpec } from '../../host/story-host';

const host: StoryHostSpec = {
  on: {
    ready(_, emit) {
      emit(stateMessage());
      emit(connected());
      emit({
        type: 'window:sidebarInit',
        sidebarUi: { ...defaultSidebarUi(), foldedGroups: [] },
      });
    },
  },
};

/** The whole app, so each menu is built by its real caller and drawn by the real ContextMenu.
 *  docs/specs/archive/2026-06-23-context-menu-consistency.md §4, §7. */
const meta = {
  component: App,
  title: 'Components/Shell/Object menus',
  parameters: {
    layout: 'fullscreen',
    host,
  },
} satisfies Meta<typeof App>;
export default meta;
type Story = StoryObj<typeof meta>;

interface Row {
  label: string;
  danger: boolean;
  sepBefore: boolean;
}

/** Right-clicks `target` and reads the menu it opens, row by row, as drawn. */
async function openMenu(page: HTMLElement, target: Element): Promise<Row[]> {
  fireEvent.contextMenu(target);
  const scroll = await waitFor(() => {
    const el = page.querySelector('.ctxmenu .ctxmenu__scroll');
    if (!el?.querySelector('.ctxmenu__item')) throw new Error('No menu');
    return el;
  });
  return [...scroll.children].map((wrap) => {
    const item = wrap.querySelector('.ctxmenu__item');
    return {
      label: item?.querySelector('.ctxmenu__label')?.textContent?.trim() ?? '',
      danger: !!item?.classList.contains('ctxmenu__item--danger'),
      sepBefore: !!wrap.querySelector(':scope > .ctxmenu__sep'),
    };
  });
}

async function closeMenu(page: HTMLElement) {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(page.querySelector('.ctxmenu')).toBeNull());
}

/** No leading rule, and the destructive rows form the last group, behind a rule of their own. */
async function expectCanonical(rows: Row[]) {
  await expect(rows.length).toBeGreaterThan(0);
  await expect(rows[0].sepBefore).toBe(false);
  const firstDanger = rows.findIndex((r) => r.danger);
  await expect(firstDanger, 'a destructive group').toBeGreaterThan(0);
  await expect(rows[firstDanger].sepBefore, 'a rule above the destructive group').toBe(true);
  await expect(
    rows.slice(firstDanger + 1).some((r) => r.sepBefore),
    'a group after the destructive one',
  ).toBe(false);
}

const labels = (rows: Row[]) => rows.map((r) => r.label);
const page = (canvasElement: HTMLElement) => canvasElement.ownerDocument.body;

export const SessionRow: Story = {
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    const row = await waitFor(() => {
      const el = body.querySelector(`[data-agent-tree] [data-sessionid="${demoActiveSessionId}"]`);
      if (!el) throw new Error('No session row');
      return el;
    });
    const rows = await openMenu(body, row);
    await expectCanonical(rows);
    const names = labels(rows);
    await expect(names.slice(0, 2)).toEqual(['Go to', 'Pin to top']);
    await expect(rows[2].sepBefore, 'a rule after Go to and Pin').toBe(true);
    const rename = names.indexOf('Rename');
    const copy = names.indexOf('Copy home path');
    await expect(names.slice(rename, copy)).toEqual([
      'Rename',
      'Set icon…',
      'Duplicate session',
      'Move to space…',
      'Move to new window',
      'Move under…',
    ]);
    await expect(rows[rename].sepBefore, 'Rename opens its group').toBe(true);
    await expect(names.slice(copy, copy + 2)).toEqual(['Copy home path', 'Copy name']);
    await expect(names[copy + 2]).toMatch(/^(Reveal in Explorer|Reveal in Finder|Show in Files)$/);
    await expect(rows[copy].sepBefore, 'a rule above the reference group').toBe(true);
    await expect(rows[copy + 3].sepBefore, 'a rule above the close group').toBe(true);
    // The demo session has one helper, so its close group offers closing it.
    const close = ['Close', 'Close all sub-agents (1)', 'Close others', 'Close all'];
    await expect(names.slice(copy + 3)).toEqual(close);
    await expect(labels(rows.filter((r) => r.danger))).toEqual(close);
    await closeMenu(body);
  },
};

export const StatusHeader: Story = {
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    const head = await waitFor(() => {
      const el = body.querySelector('[data-agent-tree] [data-agent-group]');
      if (!el) throw new Error('No status group header');
      return el;
    });
    const rows = await openMenu(body, head);
    await expectCanonical(rows);
    await expect(rows).toEqual([
      { label: 'New agent', danger: false, sepBefore: false },
      { label: 'Close all sessions', danger: true, sepBefore: true },
      { label: 'Close all stale sessions', danger: true, sepBefore: false },
    ]);
    await closeMenu(body);
  },
};

export const FileRow: Story = {
  play: async ({ canvasElement }) => {
    const body = page(canvasElement);
    const row = await waitFor(() => {
      const el = body.querySelector(`.filerow[data-path="${demoHome}/README.md"]`);
      if (!el) throw new Error('No README.md row in Files');
      return el;
    });
    const rows = await openMenu(body, row);
    await expectCanonical(rows);
    await expect(rows.at(-1)).toEqual({ label: 'Delete', danger: true, sepBefore: true });
    await expect(labels(rows.filter((r) => r.danger))).toEqual(['Delete']);
    const copy = labels(rows).indexOf('Copy path');
    await expect(copy, 'Copy path').toBeGreaterThan(0);
    await expect(rows[copy].sepBefore, 'Copy path opens the reference group').toBe(true);
    await closeMenu(body);
  },
};
