import { agentAlertText, createAgentAlerts } from '@conduit/workspace/network/agent-alerts';
import type { NetworkStore } from '../shell/seams';

/** The browser alerts by the rule Desktop's main process has. */
export function watchAgentAlerts(
  network: Pick<NetworkStore, 'directory' | 'status' | 'subscribe' | 'thisMachine'>,
  show: (title: string, onClick?: () => void) => void,
  openBell: () => void,
  openAgent: (sessionId: string, showQuestion: boolean) => void,
) {
  const alerts = createAgentAlerts();
  const read = () => {
    const directory = network.status() === 'online' ? network.directory() : null;
    for (const alert of alerts.next(directory, network.thisMachine).alerts)
      show(
        agentAlertText(alert),
        alert.session === null ? openBell : () => openAgent(alert.key, !alert.finished),
      );
  };
  read();
  return network.subscribe(read);
}
