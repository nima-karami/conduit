import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { readStyles } from '../../../test/helpers/styles';
import type { Session } from '../../workspace/types';
import { AgentRow, type AgentRowModel, AgentRowPreview } from './session-card';

const noop = () => {};
const NOW = 10 * 60_000;

function session(o: Partial<Session> = {}): Session {
  return {
    id: 's1',
    name: 'api fix',
    agentId: 'claude',
    home: 'G:/work/api',
    roots: [],
    status: 'running',
    createdAt: 0,
    lastActiveAt: 0,
    ...o,
  };
}

const ROW: AgentRowModel = {
  depth: 0,
  state: 'idle',
  effectiveState: 'idle',
  stateSince: NOW - 3 * 60_000,
  childIds: [],
  descendantCount: 0,
  childState: null,
  folded: false,
};

function row(
  o: {
    s?: Partial<Session>;
    row?: Partial<AgentRowModel>;
    selected?: boolean;
    pinned?: boolean;
    editing?: boolean;
    machine?: { name: string; form?: 'full' | 'lite' };
    statusText?: { text: string; more: number };
    person?: { id: string; name: string };
    remoteOffline?: boolean;
  } = {},
) {
  return renderToStaticMarkup(
    createElement(AgentRow, {
      session: session(o.s),
      row: { ...ROW, ...o.row },
      icon: { type: 'kind', kind: 'claude' },
      label: 'api fix, Idle',
      tooltip: 'api fix\nIdle',
      machine: o.machine,
      person: o.person,
      statusText: o.statusText,
      remoteOffline: o.remoteOffline,
      now: NOW,
      selected: o.selected ?? false,
      tabbable: true,
      pinned: o.pinned ?? false,
      editing: o.editing ?? false,
      onEditStart: noop,
      onEditEnd: noop,
      onRename: noop,
      onSelect: noop,
      onPin: noop,
      onClose: noop,
      onRelaunch: noop,
      onFold: noop,
    }),
  );
}

const attr = (html: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(html)?.[1];

describe('AgentRow — the selector contract', () => {
  it('is a .session treeitem keyed by data-sessionid with level, selection and label', () => {
    const html = row();
    expect(html).toMatch(/^<div class="session session--root"/);
    expect(attr(html, 'role')).toBe('treeitem');
    expect(attr(html, 'data-sessionid')).toBe('s1');
    // Level 1 is the group header of the flat tree.
    expect(attr(html, 'aria-level')).toBe('2');
    expect(attr(html, 'aria-selected')).toBe('false');
    expect(attr(html, 'aria-label')).toBe('api fix, Idle');
    expect(html).not.toContain('aria-expanded');
  });

  it('a child is one level deeper and carries the child class', () => {
    const html = row({ row: { depth: 2 } });
    expect(html).toContain('session session--child');
    expect(attr(html, 'aria-level')).toBe('4');
  });

  it('the select button is labelled Go to and holds the name; no button nests in a button', () => {
    const html = row();
    expect(html).toMatch(
      /<button type="button" class="session__select" data-agent-action="select" aria-label="Go to api fix" tabindex="-1">/,
    );
    expect(html).toContain('<span class="session__name">api fix</span>');
    expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/s);
  });

  it('pin, close and relaunch carry their actions and labels', () => {
    const stale = row({ s: { status: 'stale' } });
    expect(stale).toMatch(/data-agent-action="relaunch" aria-label="Relaunch api fix"/);
    expect(stale).toMatch(/data-agent-action="pin" aria-label="Pin to top"/);
    expect(stale).toMatch(
      /class="session__kill" data-agent-action="close" aria-label="Close api fix"/,
    );
    expect(row({ pinned: true })).toMatch(/data-agent-action="pin" aria-label="Unpin"/);
    // Running, or a home that is gone, offers no relaunch.
    expect(row()).not.toContain('data-agent-action="relaunch"');
    expect(row({ s: { status: 'stale', homeMissing: true } })).not.toContain('session__relaunch');
  });

  it('a row with children has a fold control and aria-expanded on both', () => {
    const open = row({ row: { childIds: ['c'], descendantCount: 1, childState: 'working' } });
    expect(attr(open, 'aria-expanded')).toBe('true');
    expect(open).toMatch(
      /data-agent-action="fold" aria-expanded="true" aria-label="Hide sub-agents"/,
    );
    const folded = row({
      row: { childIds: ['c'], descendantCount: 3, childState: 'blocked', folded: true },
    });
    expect(attr(folded, 'aria-expanded')).toBe('false');
    expect(folded).toMatch(/aria-label="Show sub-agents" title="3 hidden sub-agents"/);
    expect(folded).toContain('<span class="session__kids session__kids--blocked">3</span>');
  });

  it('ends with the machine it runs on and its age', () => {
    expect(row()).toContain('title="This computer"');
    expect(row()).toContain('<span class="session__age" aria-hidden="true">3m</span>');
    expect(row({ machine: { name: 'Bench' } })).toContain('title="Bench"');
  });

  it('shows a person only for somebody else’s agent, and says who to a screen reader', () => {
    expect(row()).not.toContain('session__person');
    const html = row({ person: { id: 'sam', name: 'Sam' } });
    expect(html).toContain('class="session__person" title="Sam"');
    expect(html).toMatch(/<span id="[^"]*" hidden="">Sam<\/span>/);
  });

  it('keeps what the agent says off the row, in its tooltip and description', () => {
    const html = row({ statusText: { text: 'Reading files', more: 0 } });
    expect(html).not.toContain('session__status-text');
    expect(html).toMatch(/title="api fix\nIdle\n[^"]*Reading files/);
    expect(html).toMatch(/<span id="[^"]*" hidden="">[^<]*Reading files/);
    expect(html.match(/Reading files/g)).toHaveLength(2);
  });

  it('carries the state on the icon and draws no state circle', () => {
    const html = row({ row: { state: 'working' } });
    expect(html).toContain('<span class="session__mark" data-state="working">');
    expect(html).toContain('class="live-mark" data-state="working"');
  });

  it('the mark is silent, speaks the design’s states and goes offline with its machine', () => {
    const mark = (o: Parameters<typeof row>[0]) =>
      /<span class="live-mark"[^>]*>/.exec(row(o))?.[0];
    expect(mark({ row: { state: 'blocked' } })).toContain('data-state="needs_you"');
    expect(mark({ row: { state: 'stopped' } })).toContain('data-state="ended"');
    expect(mark({ row: { state: 'working' }, remoteOffline: true })).toContain(
      'data-state="offline"',
    );
    expect(mark({})).toContain('aria-hidden="true"');
    expect(mark({})).not.toContain('aria-label');
  });

  it('selection and attention are distinct classes, and a selected row keeps the wash', () => {
    expect(row({ selected: true })).toContain('session--active');
    expect(attr(row({ selected: true }), 'aria-selected')).toBe('true');
    expect(row({ row: { effectiveState: 'blocked' } })).toContain('session--attention');
    const both = row({ selected: true, row: { effectiveState: 'blocked' } });
    expect(both).toContain('session--active');
    expect(both).toContain('session--attention');
  });

  it('renaming swaps the select button for the .session__edit input', () => {
    const html = row({ editing: true });
    expect(html).toContain('class="session__edit"');
    expect(html).not.toContain('data-agent-action="select"');
    expect(html).not.toContain('session__kill');
  });
});

describe('AgentRowPreview', () => {
  it('is a real, inert, selected agent row', () => {
    const html = renderToStaticMarkup(createElement(AgentRowPreview));
    expect(html).toMatch(/^<div class="cardcfg__card" inert="">/);
    expect(html).toContain('session--active');
    expect(html).toContain('Portfolio Redesign');
    expect(html).toContain('data-state="working"');
  });
});

const CSS = readStyles();
const uncommented = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) => {
  const matches = [...uncommented.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
    selectors.split(',').some((member) => member.trim() === selector),
  );
  expect(matches.length, selector).toBeGreaterThan(0);
  return matches.map(([, , body]) => body).join('\n');
};

describe('agent row CSS', () => {
  it('defines the row token it reads, per density', () => {
    const block = (head: string) => {
      const at = CSS.indexOf(head);
      expect(at, head).toBeGreaterThan(-1);
      return CSS.slice(at, CSS.indexOf('\n}', at));
    };
    const compact = block(':root[data-density="compact"] {');
    expect(CSS).toContain('\n  --density-agent-row-h: 32px;');
    expect(compact).toContain('--density-agent-row-h: 26px;');
  });

  it('rows and Spaces take their heights from density, never a theme block', () => {
    expect(rule('.session')).toContain('height: var(--density-agent-row-h)');
    expect(rule('.space')).toContain('height: var(--density-agent-row-h)');
    const themed = [...CSS.matchAll(/([^{}]*)\{([^}]*)\}/g)].filter(
      ([, sel, body]) =>
        /\[data-(theme|family|ground)\b/.test(sel) &&
        /\.(session|space)\b/.test(sel) &&
        /(^|[\s;])height:/.test(body),
    );
    expect(themed.map(([, sel]) => sel.trim())).toEqual([]);
  });

  it('flat at rest, selection is the selection fill alone', () => {
    expect(rule('.session')).toContain('background: transparent');
    expect(rule('.session--active')).toContain('--edge-color: var(--state-sel-edge)');
    expect(rule('.session--active')).toContain('background: var(--state-sel-bg)');
  });

  it('the row actions and the head menu are reachable by keyboard focus, not only hover', () => {
    for (const selector of [
      '.session:focus-within .session__acts',
      '.sidebar:focus-within .sidebar__more',
    ])
      expect(rule(selector), selector).toBeTruthy();
    expect(rule('.session:focus-within .session__kill')).toContain('opacity: 1');
    expect(rule('.sidebar:focus-within .sidebar__more')).toContain('opacity: 1');
  });

  it('the old card surfaces are gone', () => {
    for (const gone of [
      '.session__state',
      '.session__meta',
      '.session__ask',
      '.session__btn',
      '.session__timer',
      '.session__mcp',
      '.sidebar__update',
      '.proj__add',
    ])
      expect(CSS, gone).not.toContain(`\n${gone} {`);
  });
});
