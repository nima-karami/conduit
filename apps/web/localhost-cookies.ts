import type { createCookieJar } from '@conduit/protocol/network/cookie-jar';

export type LocalhostCookies = Map<string, ReturnType<typeof createCookieJar>>;

/** The jars of whoever is signed in, by a machine's session and port: see ADR 0009. */
export function localhostCookies(network: {
  status(): string;
  subscribe(listener: () => void): unknown;
}): LocalhostCookies {
  const jars: LocalhostCookies = new Map();
  network.subscribe(() => {
    if (network.status() === 'signed-out') jars.clear();
  });
  return jars;
}
