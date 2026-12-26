import type { SetupStatus } from '@conduit/workspace/conduit-mcp/setup-types';
import { useCallback, useEffect, useState } from 'react';
import { agentSetupStatus, onMcpInstallChanged } from '../bridge';

export function useAgentSetup(connected: boolean, watchFocus: boolean) {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((generation) => generation + 1), []);

  useEffect(() => onMcpInstallChanged(refresh), [refresh]);
  useEffect(() => {
    if (!watchFocus) return;
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [watchFocus, refresh]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a refresh invalidates the in-flight status read
  useEffect(() => {
    if (!connected) {
      setStatus(null);
      setFailed(false);
      setChecking(false);
      return;
    }
    let live = true;
    setChecking(true);
    setFailed(false);
    void agentSetupStatus().then(
      (status) => {
        if (!live) return;
        setStatus(status);
        setFailed(status === null);
        setChecking(false);
      },
      () => {
        if (!live) return;
        setStatus(null);
        setFailed(true);
        setChecking(false);
      },
    );
    return () => {
      live = false;
    };
  }, [connected, generation, watchFocus]);

  return { status, checking, failed, refresh };
}
