export type Capability = 'messaging' | 'monitor' | 'drive';
export type Capabilities = Record<Capability, boolean>;

/** A caller on another machine. Address form: `${handle}@${machineId}`. */
export interface RemotePrincipal {
  kind: 'remote';
  handle: string /* 'claude-3' | 'you' */;
  machineId: string;
  /** `other`: another person's agent. */
  trust: 'own' | 'guest' | 'other';
  /** The only kind of peer that may run orchestrate tools. */
  controller: boolean;
}
export const principalAddress = (p: RemotePrincipal): string => `${p.handle}@${p.machineId}`;
/** A routed call's lead: the remote principal, with what this side lets it do. */
export type RemoteCaller = RemotePrincipal & {
  capabilities: Capabilities;
  /** The network's access check has allowed this very call, on this session, and ends it when that changes. */
  granted?: true;
};
