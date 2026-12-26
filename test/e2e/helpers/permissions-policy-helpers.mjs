import { saveAssignmentPage } from './policy-assignment-helpers.mjs';

/** Save a complete assignment through the same tokened owner path as the UI. */
export async function assignProfileCas(
  c2,
  point,
  profileId,
  { machine, claimSessions = false } = {},
) {
  let snapshot = await c2.call('events.subscribe');
  if (claimSessions) {
    const ownedSessionIds = snapshot.sessions.map(({ id }) => id);
    await c2.call('ui.presence', {
      windows: [
        { windowId: 1, focused: true, ready: true, visibleSessionIds: [], ownedSessionIds },
      ],
    });
    snapshot = await c2.call('events.subscribe');
  }
  const policy =
    machine === undefined
      ? snapshot.mcp.policy
      : snapshot.mcp.policy.machines.find((row) => row.machineId === machine)?.policy;
  if (!policy || typeof policy.editToken !== 'string') throw new Error('Missing policy edit token');
  const samePoint = (a, b) =>
    a.kind === b.kind &&
    (a.kind === 'default' ||
      (a.kind === 'session' && a.sessionId === b.sessionId) ||
      (a.kind === 'cli' && a.cli === b.cli) ||
      (a.kind === 'peer' && a.machineId === b.machineId));
  const existing = policy.assignments.find((entry) => samePoint(entry.point, point))?.assignment;
  const assignment =
    profileId === null
      ? null
      : {
          ...(existing ?? { exceptions: [], onScreenOnly: false }),
          profileId,
        };
  const message =
    machine === undefined
      ? {
          type: 'mcp:saveAssignment',
          requestId: 1,
          point,
          assignment,
          expectedToken: policy.editToken,
        }
      : {
          type: 'mcp:remoteEdit',
          requestId: 1,
          machine,
          expectedToken: policy.editToken,
          edit: { kind: 'assignment', point, assignment },
        };
  try {
    return await c2.call('mcp.fromRenderer', { windowId: 1, message });
  } finally {
    if (claimSessions) {
      await c2.call('ui.presence', {
        windows: [
          { windowId: 1, focused: true, ready: true, visibleSessionIds: [], ownedSessionIds: [] },
        ],
      });
    }
  }
}

/** Use the live renderer's owner identity for a session assignment. */
export async function assignLocalSessionProfile(page, c2, sessionId, profileId) {
  const { policy } = (await c2.call('events.subscribe')).mcp;
  const point = { kind: 'session', sessionId };
  const existing = policy.assignments.find(
    (entry) => entry.point.kind === 'session' && entry.point.sessionId === sessionId,
  )?.assignment;
  return saveAssignmentPage(
    page,
    point,
    { ...(existing ?? { exceptions: [], onScreenOnly: false }), profileId },
    policy.editToken,
  );
}
