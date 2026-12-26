import { evaluateMain } from '../main-process-patch.mjs';

/** Launch env under which an unpackaged app runs its updater. */
export const UPDATER_ENV = { CONDUIT_E2E_UPDATER: '1' };

/** Desktop installs only the version its updater holds ready, so one is made ready. */
export async function readyUpdate(app) {
  await evaluateMain(app, () => {
    // The app's updater is bundled into it: a require here would not reach that instance.
    global.__conduitUpdater.emit('update-downloaded', { version: '999.0.0' });
  });
}
