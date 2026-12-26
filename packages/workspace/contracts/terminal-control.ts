import type { terminalDown, terminalUp } from '@conduit/protocol/network/channel-messages';

type Up = ReturnType<typeof terminalUp.parse>;
type Down = ReturnType<typeof terminalDown.parse>;

/** The words of the network's terminal channel, so that one agent bar serves both. */
export type ControlCommand = Extract<Up, { t: 'take' | 'release' | 'answer' }>;
export type ControlEvent = Extract<Down, { t: 'control' | 'asked' }>;
