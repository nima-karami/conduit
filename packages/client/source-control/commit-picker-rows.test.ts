// @vitest-environment jsdom
import '../components/loading-dom.testing';
import { act, createElement, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { HostToWebview, WebviewToHost } from '../../workspace/protocol';
import { CommitPickerMenu } from './commit-picker-menu';

const bus = vi.hoisted(() => ({
  posted: [] as WebviewToHost[],
  listeners: new Set<(message: HostToWebview) => void>(),
}));

vi.mock('../bridge', () => ({
  post: (message: WebviewToHost) => bus.posted.push(message),
  subscribe: (listener: (message: HostToWebview) => void) => {
    bus.listeners.add(listener);
    return () => bus.listeners.delete(listener);
  },
}));

const rowTexts = () =>
  [...document.querySelectorAll('.commit-picker__row')].map((row) => row.textContent);

const emit = (message: HostToWebview) =>
  act(() => {
    for (const listener of [...bus.listeners]) listener(message);
  });

it('keeps every row above Compare refs… the same while commits and presets load', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() =>
    root.render(
      createElement(CommitPickerMenu, {
        sessionId: 's',
        repoRoot: '/r',
        source: { kind: 'commit', sha: 'f'.repeat(40), subject: 'off the list' },
        triggerRef: createRef<HTMLButtonElement>(),
        onSelect: () => {},
        onClose: () => {},
        onOpenCompare: () => {},
      }),
    ),
  );
  const fixed = ['Working tree', 'Compare refs…'];
  expect(rowTexts().slice(0, 2)).toEqual(fixed);

  emit({
    type: 'git:historyResult',
    sessionId: 's',
    repoRoot: '/r',
    commits: [{ sha: 'a'.repeat(40), parents: [], refs: [], author: 'a', date: 0, subject: 'one' }],
    layout: { rows: [], edges: [], laneCount: 0 },
    hasMore: false,
    state: 'ok',
  });
  expect(rowTexts().some((text) => text?.includes('Last commit'))).toBe(true);
  expect(rowTexts().slice(0, 2)).toEqual(fixed);

  for (const ask of bus.posted)
    if (ask.type === 'git:resolveRange')
      emit({
        type: 'git:resolveRangeResult',
        sessionId: 's',
        repoRoot: '/r',
        preset: ask.preset,
        requestId: ask.requestId,
        base: { kind: 'branch', ref: 'origin/main', remote: true },
        head: { kind: 'working' },
      });
  expect(rowTexts().some((text) => text?.includes('Unpushed'))).toBe(true);
  expect(rowTexts().slice(0, 2)).toEqual(fixed);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
