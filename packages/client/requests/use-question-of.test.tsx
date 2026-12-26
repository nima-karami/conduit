// @vitest-environment jsdom
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openRequest } from './request-open';
import { useQuestionOf } from './use-question-of';

vi.mock('./request-open', () => ({ openRequest: vi.fn() }));

const state = (open: { id: string; session: string }[], heard: string[] = []) =>
  ({
    requests: { open },
    sessions: Object.fromEntries(heard.map((id) => [id, {}])),
  }) as unknown as McpUiState;

const setWanted = vi.fn();
let root: Root;

function Probe({ mcp, activeId }: { mcp: McpUiState; activeId: string | undefined }) {
  useQuestionOf('a', setWanted, activeId, mcp);
  return null;
}
const show = (mcp: McpUiState, activeId?: string) =>
  act(() => root.render(<Probe mcp={mcp} activeId={activeId} />));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(() => root.unmount()));

describe('useQuestionOf', () => {
  it('opens the agent’s question once it is here', () => {
    show(state([]));
    expect(setWanted).not.toHaveBeenCalled();
    show(state([{ id: 'r', session: 'a' }]));
    expect(openRequest).toHaveBeenCalledWith('r');
    expect(setWanted).toHaveBeenCalledWith(null);
  });

  // A notice can be clicked before the question it tells of has reached the window.
  it('keeps the wish when what was heard so far lists no question', () => {
    show(state([], ['a']));
    expect(setWanted).not.toHaveBeenCalled();
    show(state([{ id: 'r', session: 'a' }], ['a']));
    expect(openRequest).toHaveBeenCalledWith('r');
  });

  it('holds the wish until the agent is active, and drops it once the person goes to another', () => {
    show(state([]), 'b');
    show(state([]), 'a');
    expect(setWanted).not.toHaveBeenCalled();
    show(state([{ id: 'r', session: 'a' }]), 'b');
    expect(setWanted).toHaveBeenCalledWith(null);
    expect(openRequest).not.toHaveBeenCalled();
  });

  it('lets the wish go when no question comes, so a later one does not pop up', () => {
    vi.useFakeTimers();
    show(state([], ['a']));
    act(() => vi.advanceTimersByTime(10_000));
    expect(setWanted).toHaveBeenCalledWith(null);
    vi.useRealTimers();
  });
});
