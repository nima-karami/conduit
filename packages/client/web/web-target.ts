import type { Directory, SessionEntry } from '@conduit/protocol/network/directory';
import { isLoopbackHost, isPrivateHost } from '@conduit/protocol/network/localhost-page';
import { qualify, split } from '@conduit/workspace/contracts/machine-id';
import { remoteSessionLookup } from '../sessions/session-access';

/** An agent on another machine, as far as opening a page of its goes. */
export type WebAgent = {
  machine: string;
  session: string;
  name: string;
  level: SessionEntry['access'];
  online: boolean;
};

export type WebTarget =
  // `byClick`: on this computer's own network, so only the person may make it load.
  | { kind: 'direct'; url: string; byClick?: true }
  | { kind: 'localhost'; machine: string; session: string; url: string }
  | { kind: 'refused'; reason: 'view_only' | 'offline' | 'https' };

/** Null for an agent on this computer. */
export function webAgent(sessionId: string, directory: Directory | null): WebAgent | null {
  const { machine, id } = split(sessionId);
  if (machine === null) return null;
  const remote = remoteSessionLookup(directory)(sessionId);
  const host = directory?.machines.find((entry) => entry.id === machine);
  const open = host?.access === 'locked' ? undefined : host;
  const row = directory?.sessions.find((s) => qualify(s.machine, s.session) === sessionId);
  return {
    machine,
    session: id,
    name: remote?.machine ?? 'another machine',
    level: remote?.level ?? 'view',
    online:
      open?.remoteAccess !== false && (open?.online ?? row?.online ?? false) && directory !== null,
  };
}

/** How the bar writes a page of the agent's machine (plan decision 4). */
export function localhostAddress(url: string) {
  const at = new URL(url);
  return `localhost:${at.port || 80}${at.pathname}${at.search}${at.hash}`;
}

// Not saved, so after a restart the person is asked again.
const asked = new Set<string>();
const hearers = new Set<() => void>();
const askedKey = (sessionId: string, url: string) => JSON.stringify([sessionId, url]);
/** The person, not the agent, asked for `url` in this agent's tab. */
export function personAsked(sessionId: string, url: string) {
  asked.add(askedKey(sessionId, url));
  for (const hear of hearers) hear();
}
/** The tab may already be on screen when the person asks for its address again. */
export function onPersonAsked(hear: () => void) {
  hearers.add(hear);
  return () => void hearers.delete(hear);
}
export const didPersonAsk = (sessionId: string, url: string) => asked.has(askedKey(sessionId, url));

/** Where `url`, asked for by or for `agent`, is to be loaded from (plan decision 1). */
export function webTarget(url: string, agent: WebAgent | null): WebTarget {
  const at = agent && URL.canParse(url) ? new URL(url) : null;
  if (!agent || !at || !['http:', 'https:'].includes(at.protocol)) return { kind: 'direct', url };
  // 0.0.0.0 is what a dev server says it listens on; it would otherwise count as private.
  if (!(isLoopbackHost(at.hostname) || at.hostname === '0.0.0.0'))
    return isPrivateHost(at.hostname)
      ? { kind: 'direct', url, byClick: true }
      : { kind: 'direct', url };
  if (agent.level === 'view') return { kind: 'refused', reason: 'view_only' };
  if (!agent.online) return { kind: 'refused', reason: 'offline' };
  if (at.protocol === 'https:') return { kind: 'refused', reason: 'https' };
  at.hostname = 'localhost';
  return { kind: 'localhost', machine: agent.machine, session: agent.session, url: at.href };
}
