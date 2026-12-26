import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { useEffect, useRef } from 'react';
import { openRequest } from './request-open';

/** After this a question is no longer the one the notice told of. */
const WISH_MS = 10_000;

/**
 * A notice about an agent shows what that agent asks, when it asks something. The question can reach
 * the window after the click, so the wish is held for a while.
 */
export function useQuestionOf(
  wanted: string | null,
  setWanted: (none: null) => void,
  activeId: string | undefined,
  state: McpUiState | null,
): void {
  // The agent becomes active only after the click, so being elsewhere counts as leaving once it was.
  const arrived = useRef(false);
  useEffect(() => {
    arrived.current = false;
    if (wanted === null) return;
    const timer = setTimeout(() => setWanted(null), WISH_MS);
    return () => clearTimeout(timer);
  }, [wanted, setWanted]);
  useEffect(() => {
    if (wanted === null) return;
    if (activeId === wanted) arrived.current = true;
    else if (arrived.current && activeId !== undefined) return setWanted(null);
    const asked = state?.requests?.open.find((r) => r.session === wanted);
    if (!asked) return;
    openRequest(asked.id);
    setWanted(null);
  }, [wanted, setWanted, activeId, state]);
}
