import {
  type AssignmentPrincipal,
  assignmentFor,
} from '@conduit/workspace/conduit-mcp/policy-engine';
import {
  effectiveRule,
  OBSERVER,
  profileById,
} from '@conduit/workspace/conduit-mcp/policy-profiles';
import type {
  PolicyState,
  PolicyTarget,
  Scope,
  ToolRule,
} from '@conduit/workspace/conduit-mcp/policy-types';
import { REACH_VALUES, TOOL_NAMES, WHEN_VALUES } from '@conduit/workspace/conduit-mcp/tool-policy';

const NOWHERE: PolicyTarget = { sessionId: null, path: null, folder: null, projectId: null };

function targetIn(scope: Scope): PolicyTarget {
  switch (scope.kind) {
    case 'anywhere':
      return NOWHERE;
    case 'space':
      return { ...NOWHERE, projectId: scope.projectId };
    case 'session':
      return { ...NOWHERE, sessionId: scope.sessionId };
    case 'folder':
      return { ...NOWHERE, folder: scope.path };
    case 'path':
      return { ...NOWHERE, path: scope.path, folder: scope.path };
  }
}

function lessThan<T extends string>(widening: readonly T[], next: T | null, now: T | null) {
  return next !== null && now !== null && widening.indexOf(next) < widening.indexOf(now);
}

function narrows(now: ToolRule, next: ToolRule): boolean {
  if (now.decision === 'deny') return false;
  return (
    next.decision === 'deny' ||
    lessThan(REACH_VALUES, next.reach, now.reach) ||
    lessThan(WHEN_VALUES, next.when, now.when) ||
    lessThan(['no', 'yes'], next.move, now.move)
  );
}

/** Whether `next` leaves this agent less to do. Having to ask first is not a loss. */
export function losesAccess(
  now: PolicyState,
  next: PolicyState,
  principal: AssignmentPrincipal,
): boolean {
  const before = assignmentFor(now, principal).assignment;
  const after = assignmentFor(next, principal).assignment;
  const oldProfile = profileById(now, before.profileId) ?? OBSERVER;
  const newProfile = profileById(next, after.profileId) ?? OBSERVER;
  const exceptions = [...before.exceptions, ...after.exceptions];
  return TOOL_NAMES.some((tool) => {
    const rules = (target: PolicyTarget): [ToolRule, ToolRule] => [
      effectiveRule(oldProfile, before, tool, target),
      effectiveRule(newProfile, after, tool, target),
    ];
    const scopes = exceptions.filter((row) => row.tool === tool).map(({ scope }) => scope);
    // A folder, file or session also lies in a space. Spaces with the same rules give the same answer.
    const spaces = new Map(
      [NOWHERE, ...scopes.filter(({ kind }) => kind === 'space').map(targetIn)].map((target) => [
        JSON.stringify(rules(target)),
        target,
      ]),
    );
    const places = [NOWHERE, ...scopes.filter(({ kind }) => kind !== 'space').map(targetIn)];
    return [...spaces.values()].some(({ projectId }) =>
      places.some((place) => narrows(...rules({ ...place, projectId }))),
    );
  });
}
