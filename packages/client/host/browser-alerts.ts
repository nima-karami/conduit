import type { QuietState } from '@conduit/workspace/conduit-mcp/ui-types';
import { agentAlertText, createAgentAlerts, wakeIn } from '@conduit/workspace/network/agent-alerts';
import type { NetworkStore } from '../shell/seams';
import { quietHeard } from './quiet-there';

/** The browser alerts by the rule Desktop's main process has. */
export function watchAgentAlerts(
  network: Pick<NetworkStore, 'directory' | 'status' | 'subscribe' | 'thisMachine'>,
  show: (title: string, onClick?: () => void) => void,
  openBell: () => void,
  openAgent: (sessionId: string, showQuestion: boolean) => void,
  quiet: () => QuietState | undefined = quietHeard,
) {
  const alerts = createAgentAlerts();
  let wake: ReturnType<typeof setTimeout> | undefined;
  const read = () => {
    const directory = network.status() === 'online' ? network.directory() : null;
    const next = alerts.next(directory, network.thisMachine, quiet());
    clearTimeout(wake);
    if (next.wakeAt !== undefined) wake = setTimeout(read, wakeIn(next.wakeAt, Date.now()));
    for (const alert of next.alerts)
      show(
        agentAlertText(alert),
        alert.session === null ? openBell : () => openAgent(alert.key, !alert.finished),
      );
  };
  read();
  const off = network.subscribe(read);
  return () => {
    clearTimeout(wake);
    off();
  };
}
