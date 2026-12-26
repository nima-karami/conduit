import { readFileSync } from 'node:fs';

const pins = JSON.parse(
  readFileSync(new URL('../../packages/runtime/runtime-pins.json', import.meta.url), 'utf8'),
);

export const HC_VERSION = pins[`${process.platform}-${process.arch}`]?.hc.version;
