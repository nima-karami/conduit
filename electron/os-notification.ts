import { Notification } from 'electron';

type NotificationRecorder = (options: { title: string; body: string }, onClick: () => void) => void;

export function showOsNotification(body: string, onClick: () => void): void {
  const options = { title: 'Conduit', body };
  // Electron's built-in export is non-configurable, including in Playwright's main process.
  if (process.env.CONDUIT_E2E === '1') {
    const { __conduitE2eNotification: record } = globalThis as typeof globalThis & {
      __conduitE2eNotification?: NotificationRecorder;
    };
    if (record) {
      record(options, onClick);
      return;
    }
  }
  if (!Notification.isSupported()) return;
  const notification = new Notification(options);
  notification.on('click', onClick);
  notification.show();
}
