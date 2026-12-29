import {
  App,
  installBrowserShell,
  installTransport,
  networkEvents,
  openAgent,
  openBell,
  prepareBrowser,
  SettingsProvider,
  TooManyTabs,
  tooManyTabs,
} from '@conduit/client/app';
import { watchAgentAlerts } from '@conduit/client/host/browser-alerts';
import { createBrowserHost, createBrowserNotifications } from '@conduit/client/host/browser-host';
import { markSoftwareRendering } from '@conduit/client/rendering-mode';
import type { ConnectNetworkPeer } from '@conduit/protocol/network/peer';
import { createRoot } from 'react-dom/client';
import { localhostCookies } from './localhost-cookies';
import { cannotConnect, connectWhenAvailable, watchChunks } from './recovery';

declare const CONDUIT_VERSION: string;
const loadPeer = () =>
  import('@conduit/protocol/network/connect-peer').then(
    ({ connectNetworkPeer }): ConnectNetworkPeer =>
      (options) =>
        connectNetworkPeer({ ...options, onConnectionLimit: tooManyTabs }),
  );
/** Asked for now, so it downloads while the account is checked. A failure is told where it is used. */
void loadPeer().catch(() => {});
/** Under the start screen's logo, in the tagline's place. It is gone once the app is there. */
function startLine() {
  const line = document.querySelector<HTMLElement>('#start p');
  line?.setAttribute('role', 'status');
  return line;
}
function tell(element: HTMLElement, text: string) {
  (startLine() ?? element).textContent = text;
}
async function start(element: HTMLElement) {
  const client = await connectWhenAvailable(
    () =>
      createBrowserHost({
        origin: location.origin,
        version: CONDUIT_VERSION,
        loadPeer,
        events: networkEvents,
        install: installTransport,
      }),
    () => {
      tell(element, 'Conduit could not reach the Cloud. Trying again…');
    },
  );
  const notifications = createBrowserNotifications(
    async () => 'Notification' in window && (await Notification.requestPermission()) === 'granted',
    (title, onClick) => {
      if (!document.hidden || Notification.permission !== 'granted') return;
      const notification = new Notification(title);
      if (!onClick) return;
      notification.onclick = () => {
        window.focus();
        onClick();
        notification.close();
      };
    },
  );
  const jars = localhostCookies(client.network);
  const dispose = installBrowserShell(CONDUIT_VERSION, {
    person: client.person,
    network: client.network,
    notifications(on) {
      if (on) void notifications.enable().catch(() => notifications.disable());
      else notifications.disable();
    },
    async preview(frame, target, path, warn, titled) {
      if (!client.preview) throw Error('Browser previews are unavailable.');
      const { mountPreview, previewSuffix } = await import('./preview');
      const suffix = previewSuffix(
        document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')
          ?.content ?? null,
      );
      if (!suffix) throw Error('Browser previews are unavailable.');
      const { channel, open } = await client.preview(target);
      const owner = target.kind === 'localhost' ? target.session : null;
      try {
        const localhost = open && (await import('./localhost'));
        return mountPreview(
          frame,
          suffix,
          channel,
          path,
          open && localhost && owner
            ? (origin) =>
                localhost.createLocalhostPort(channel, origin, open, warn, { owner, jars, titled })
            : undefined,
          warn,
        );
      } catch (error) {
        channel.close();
        throw error;
      }
    },
  });
  await prepareBrowser();
  const off = watchAgentAlerts(client.network, notifications.notify, openBell, openAgent);
  const stopWatching = watchChunks();
  markSoftwareRendering(document);
  const root = createRoot(element);
  root.render(
    <SettingsProvider>
      <App network={client.network} />
      <TooManyTabs again={() => location.reload()} />
    </SettingsProvider>,
  );
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    stopWatching();
    root.unmount();
    off();
    notifications.disable();
    dispose();
    void client.close();
  });
}
const element = document.getElementById('root');
if (!element) throw Error('Missing root element');
void start(element).catch(() => {
  document.getElementById('start')?.dispatchEvent(new Event('still'));
  cannotConnect(startLine() ?? element, () => location.reload());
});
