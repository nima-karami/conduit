/** Which side of `hello` is newer: generation first, then semver. */
export type VersionOrder = 'same' | 'appNewer' | 'appOlder';

const semverParts = (v: string): { core: number[]; pre: string[] | null } => {
  const plain = v.split('+')[0] ?? '';
  const dash = plain.indexOf('-');
  const core = (dash < 0 ? plain : plain.slice(0, dash)).split('.');
  return {
    core: core.map((n) => Number.parseInt(n, 10) || 0),
    pre: dash < 0 ? null : plain.slice(dash + 1).split('.'),
  };
};

const NUMERIC_ID = /^\d+$/;

/** semver §11: numeric ids compare numerically and below alphanumeric ones; a prefix is lower. */
function comparePrerelease(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] ?? '';
    const y = b[i] ?? '';
    if (x === y) continue;
    const xNum = NUMERIC_ID.test(x);
    const yNum = NUMERIC_ID.test(y);
    if (xNum && yNum) return Number(x) - Number(y);
    if (xNum !== yNum) return xNum ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * F6 and D26: compare SERVER_PROTOCOL_GENERATION first, then the semver of the app and server
 * versions. A release outranks its own pre-release; pre-releases order by semver's identifier rules.
 */
export function versionOrder(
  app: { generation: number; version: string },
  server: { generation: number; version: string },
): VersionOrder {
  if (app.generation !== server.generation)
    return app.generation > server.generation ? 'appNewer' : 'appOlder';
  const a = semverParts(app.version);
  const s = semverParts(server.version);
  for (let i = 0; i < 3; i++) {
    const d = (a.core[i] ?? 0) - (s.core[i] ?? 0);
    if (d !== 0) return d > 0 ? 'appNewer' : 'appOlder';
  }
  if (a.pre === null && s.pre === null) return 'same';
  if (a.pre === null) return 'appNewer';
  if (s.pre === null) return 'appOlder';
  const d = comparePrerelease(a.pre, s.pre);
  if (d === 0) return 'same';
  return d > 0 ? 'appNewer' : 'appOlder';
}
