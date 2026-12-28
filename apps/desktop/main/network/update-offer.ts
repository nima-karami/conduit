import type { HostToWebview } from '@conduit/workspace/protocol';

type Report = (version: string | null) => Promise<unknown>;

export function createUpdateOffer(
  canInstall: () => boolean,
  requestQuit: (reason: 'update', windowId?: number) => void,
) {
  let offered: string | null = null;
  let requested: string | undefined;
  let report: Report | undefined;
  let pending = Promise.resolve();
  function publish() {
    const send = report;
    if (!send) return;
    const version = offered;
    const run = async () => {
      await send(version);
    };
    // The next connection reports the version again.
    pending = pending.then(run).catch(() => {});
  }
  return {
    connect(send: Report) {
      report = send;
      publish();
    },
    changed(message: Extract<HostToWebview, { type: 'updateStatus' }>) {
      const version = message.status === 'ready' && message.version ? message.version : null;
      if (version === offered) return;
      offered = version;
      requested = undefined;
      publish();
    },
    current() {
      return offered;
    },
    request(version: string | null, windowId?: number) {
      if (!version || version !== offered || !canInstall()) return false;
      requested = version;
      requestQuit('update', windowId);
      return true;
    },
    confirmed() {
      return !!requested && requested === offered && canInstall();
    },
  };
}
