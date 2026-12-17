import type { ServerSettings } from './server-protocol';

export const REMOTE_SETTINGS_KEYS = [
  'conduitMcp',
  'autoResume',
  'autoRelaunchStale',
  'restoreSessions',
  'scrollbackPersistence',
  'trackCwd',
  'networkSelfName',
  'defaultAgentId',
] as const satisfies readonly (keyof ServerSettings)[];

export type RemoteSettings = Pick<ServerSettings, (typeof REMOTE_SETTINGS_KEYS)[number]>;
export type ConfigFile = 'agents' | 'limits';
export const CONFIG_FILE_MAX_BYTES = 256 * 1024;
export type Consequence = 'agents_lose_access' | 'native_launch';
