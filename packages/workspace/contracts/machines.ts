export type MachineMode = 'full' | 'light';
export type MachineOs = 'linux' | 'windows' | 'macos';
export type MachineArch = 'x64' | 'arm64';
export interface MachineMeta {
  os: MachineOs;
  arch: MachineArch;
  version: string;
  mode: MachineMode;
  agents: string[];
  enabled: boolean;
  /** null: the machine was never bootstrapped by us, so the install's answer is not known. */
  survivesLogout: boolean | null;
}
export type MachineState =
  | 'connecting'
  | 'up'
  | 'degraded'
  | 'down'
  | 'incompatible'
  | 'identity-changed'
  | 'revoked'
  | 'disabled';
export interface MachineView {
  machine: string;
  machine_id: string;
  target: string;
  state: MachineState;
  mode: MachineMode | null;
  os: string | null;
  arch: string | null;
  conduit_version: string | null;
  agents: string[];
  sessions: number;
  last_seen: string | null;
  survives_logout: boolean | null;
}
/** Null is unknown. What a machine has stays known while it is off. */
export interface MachineNumbers {
  arch: string | null;
  processors: number | null;
  memory_gb: number | null;
  load: {
    processor_percent: number;
    processor_percent_5min: number;
    memory_free_gb: number;
    /** Started so recently that the other numbers don't show them yet. */
    agents_starting: number;
  } | null;
}
export type MachineRow = MachineView & MachineNumbers;
/** The machine the asking agent runs on. */
export interface ThisMachine extends MachineNumbers {
  machine: string;
  machine_id: string;
  agents: string[];
  sessions: number;
}
/** list_machines' structuredContent: MCP requires an object, so the rows sit under `machines`. */
export interface ListMachinesOutput {
  machines: MachineRow[];
  this_machine: ThisMachine;
  /** The one with the most left, by a name open_session takes. Null when no agent can start anywhere. */
  freest: string | null;
}
/** An owner's agent-CLI setup step on a machine, each run in a visible terminal (spec F2, RS-D12). */
export type AgentSetupStep = 'install' | 'login';
