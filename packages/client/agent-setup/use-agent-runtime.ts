import type { AgentNode } from '@conduit/workspace/agent-node';
import type { AgentRuntime } from '@conduit/workspace/sidebar-state';
import { advanceAgentRuntime } from '@conduit/workspace/sidebar-state';
import { useEffect, useMemo, useRef, useState } from 'react';

export function useAgentRuntime(input: {
  sessionsLoaded: boolean;
  sessions: readonly AgentNode[];
  askSessionIds: ReadonlySet<string>;
  viewedTerminalIds: ReadonlySet<string>;
}): AgentRuntime {
  const [runtime, setRuntime] = useState<AgentRuntime>({ seen: {}, stateSince: {} });
  const stepRef = useRef<{
    previous: AgentRuntime | null;
    before: readonly AgentNode[];
    asks: ReadonlySet<string>;
  }>({ previous: null, before: [], asks: new Set() });

  const next = useMemo(() => {
    if (!input.sessionsLoaded) return runtime;
    const step = stepRef.current;
    return advanceAgentRuntime({
      previous: step.previous,
      before: step.before,
      sessions: input.sessions,
      previousAskSessionIds: step.asks,
      askSessionIds: input.askSessionIds,
      viewedTerminalIds: input.viewedTerminalIds,
      now: Date.now(),
    });
  }, [input.sessionsLoaded, input.sessions, input.askSessionIds, input.viewedTerminalIds, runtime]);

  useEffect(() => {
    if (!input.sessionsLoaded) return;
    stepRef.current = { previous: next, before: input.sessions, asks: input.askSessionIds };
    setRuntime(next);
  }, [input.sessionsLoaded, input.sessions, input.askSessionIds, next]);

  return next;
}
