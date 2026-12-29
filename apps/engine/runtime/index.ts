import type { HcClient } from '@conduit/workspace/contracts/hc';
import { ServerAttention } from '../attention';
import type { ServerEventSink, TokenStorePort } from '../contracts/server-ports';
import { diskScrollbackFiles, type ScrollbackFiles, ServerScrollback } from '../scrollback';
import type { HolderRecords } from './holder-log';
import { HcTerminalRuntime } from './runtime';
import { createTyping } from './typing';

export interface RuntimeServicesDeps {
  hc: HcClient;
  tokens: TokenStorePort;
  emit: ServerEventSink;
  instance: string;
  hcSession: string;
  appVersion: string;
  logPath: string;
  /** userData: where scrollback-<id>.json files live. */
  userData: string;
  /** ServerSettings.scrollbackPersistence, read per write. */
  recording(): boolean;
  sessionName?(sessionId: string): string | undefined;
  log(message: string): void;
  holder?: HolderRecords;
  files?: ScrollbackFiles;
}

/** W6's half of apps/engine/compose.ts: C1 plus the C7 ports it provides. */
export function createRuntimeServices(deps: RuntimeServicesDeps) {
  let runtime: HcTerminalRuntime | undefined;
  const scrollback = new ServerScrollback({
    files: deps.files ?? diskScrollbackFiles(deps.userData, deps.log),
    emit: deps.emit,
    sizeOf: (id) => runtime?.get(id)?.size ?? runtime?.lastSizeOf(id),
    recording: deps.recording,
    log: deps.log,
  });
  runtime = new HcTerminalRuntime({
    hc: deps.hc,
    tokens: deps.tokens,
    ring: scrollback,
    instance: deps.instance,
    hcSession: deps.hcSession,
    appVersion: deps.appVersion,
    logPath: deps.logPath,
    log: deps.log,
    holder: deps.holder,
  });
  const attention = new ServerAttention({ runtime, sessionName: deps.sessionName });
  return {
    runtime,
    typing: createTyping(runtime),
    screens: runtime.screens,
    attention,
    scrollback,
  };
}
