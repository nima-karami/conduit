import { needsThere, type SnoozeMap } from '@conduit/workspace/attention';
import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { useEffect, useRef } from 'react';
import { post } from '../bridge';
import { setQuietHeard } from '../host/quiet-there';
import { getQuietMachines } from '../messages/use-conduit-mcp';

/**
 * Passes on what this window heard from other machines: what is quiet, to its own alerts and on
 * Desktop to the app, and there also which messages need the owner, for the Dock.
 */
export function useShareQuiet(state: McpUiState | null, snoozed: SnoozeMap, desktop: boolean) {
  const told = useRef('');
  useEffect(() => {
    const quiet = state?.quiet;
    setQuietHeard(quiet);
    if (!desktop || !state) return;
    const message = {
      type: 'attention:quietThere' as const,
      machines: getQuietMachines(),
      sessions: quiet?.sessions ?? {},
      needs: needsThere(state.attention, quiet, snoozed, Date.now()),
    };
    const next = JSON.stringify(message);
    if (next === told.current) return;
    told.current = next;
    post(message);
  }, [state, snoozed, desktop]);
}
