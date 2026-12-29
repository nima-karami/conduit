import type { McpUiState } from '@conduit/workspace/conduit-mcp/ui-types';
import { useEffect, useRef } from 'react';
import { post } from '../bridge';
import { setQuietHeard } from '../host/quiet-there';
import { getQuietMachines } from '../messages/use-conduit-mcp';

/** Passes on what this window heard is quiet: to its own alerts, and on Desktop to the app. */
export function useShareQuiet(state: McpUiState | null, desktop: boolean) {
  const told = useRef('');
  useEffect(() => {
    const quiet = state?.quiet;
    setQuietHeard(quiet);
    if (!desktop || !state) return;
    const message = {
      type: 'attention:quietThere' as const,
      machines: getQuietMachines(),
      sessions: quiet?.sessions ?? {},
    };
    const next = JSON.stringify(message);
    if (next === told.current) return;
    told.current = next;
    post(message);
  }, [state, desktop]);
}
