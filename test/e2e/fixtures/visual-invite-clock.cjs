const { existsSync } = require('node:fs');

const clockFile = process.env.CONDUIT_VISUAL_INVITE_CLOCK;
if (clockFile && process.argv[1]?.endsWith('server/main.js')) {
  const after = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) =>
    after(callback, delay === 600_000 && existsSync(clockFile) ? 8_000 : delay, ...args);
}
