import { evaluateMain } from '../main-process-patch.mjs';

/**
 * Keeps the host's messages of these types from the windows, so that what waits for them can be
 * looked at for longer than a load takes. Returns what lets them go.
 */
export async function holdReplies(app, ...types) {
  await evaluateMain(
    app,
    ({ BrowserWindow }, held) => {
      const waiting = [];
      const restore = BrowserWindow.getAllWindows().map(({ webContents }) => {
        const { send } = webContents;
        webContents.send = (channel, message, ...rest) => {
          if (!held.includes(message?.type))
            return send.call(webContents, channel, message, ...rest);
          waiting.push(() => webContents.isDestroyed() || send.call(webContents, channel, message));
        };
        return () => {
          webContents.send = send;
        };
      });
      global.__letRepliesGo = () => {
        for (const undo of restore) undo();
        for (const go of waiting) go();
      };
    },
    types,
    true,
  );
  return () => evaluateMain(app, () => global.__letRepliesGo());
}
