/** What electron/updater.ts sends; test/e2e/visual/mac-app-scenes.test.ts keeps the wording the same. */
export const updateMessages = (platform) => ({
  unsupported:
    platform === 'darwin'
      ? "Conduit is running from its disk image, so it can't update itself. Quit Conduit, drag it to the Applications folder, then open it from there."
      : "Updates aren't available in this build.",
  refused:
    "macOS refused the update because its signature doesn't match this copy of Conduit. The installed version still works.",
  offline: "Conduit couldn't reach the update server. Check your connection and try again.",
  installFailed: "Conduit couldn't install the update. The details are in the log.",
});
