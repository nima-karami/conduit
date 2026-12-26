import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { GrantChoice } from '@conduit/workspace/conduit-mcp/grant-store';
import { samePath } from '@conduit/workspace/conduit-mcp/policy-engine';
import type {
  ActivityReceipt,
  OneUseOverride,
  PolicyEditResult,
  PolicyTarget,
  PreviewDraft,
  PreviewIntent,
  PreviewResult,
  Principal,
} from '@conduit/workspace/conduit-mcp/policy-types';
import type {
  OwnerPermissionCursor,
  OwnerPermissionPage,
  OwnerPermissionView,
} from '@conduit/workspace/conduit-mcp/request-types';
import { gateToolCall } from '@conduit/workspace/conduit-mcp/tool-policy';
import { toolError } from '@conduit/workspace/conduit-mcp/types';
import type { createAppControlHandlers } from '../app-control-tools';
import { type AnswerFrom, type CallFlow, NO_OWNER_WINDOW } from '../call-flow';
import type { RequestService } from '../requests/request-service';
import type { PolicyService } from './policy-service';
import { resolveTargets, type TargetDeps } from './policy-targets';

export type Owner = AnswerFrom | { kind: 'desktop' };
interface Deps {
  policy: Pick<
    PolicyService,
    'preview' | 'decide' | 'decideWithTrace' | 'activity' | 'saveActivityOverride'
  >;
  requests: Pick<RequestService, 'ownerPermissions'>;
  flow: Pick<CallFlow, 'askTargets' | 'ownsPermissionWait'>;
  prepareCloseSession: ReturnType<typeof createAppControlHandlers>['prepareCloseSession'];
  manages(by: Owner, sessionId: string): boolean;
  hasSession(sessionId: string): boolean;
  running(sessionId: string): boolean;
  principalOf(sessionId: string): Extract<Principal, { kind: 'session' }> | null;
  ownerWindowOf(sessionId: string): number | null;
  windowReady(windowId: number): boolean;
  onScreen(windowId: number, sessionId: string): boolean;
  messagingOn(): boolean;
  targets(): TargetDeps;
  choices(principal: Principal, targets: readonly PolicyTarget[]): GrantChoice[];
  machineName(machineId: string): string;
  now(): number;
}

/** What an owner sees and changes of the permissions here, from a window of this machine or another device. */
export function createOwnerPermissions(d: Deps) {
  const windowOf = (by: Owner, sessionId: string): number =>
    by.kind === 'window' ? by.windowId : (d.ownerWindowOf(sessionId) ?? NO_OWNER_WINDOW);
  const waitsFor = (by: Owner, id: string): boolean =>
    by.kind === 'window'
      ? d.flow.ownsPermissionWait(id, by.windowId)
      : d.flow.askTargets(id) !== null;
  function argsOf(intent: PreviewIntent): Record<string, unknown> | null {
    if (intent.tool === 'close_session')
      return d.hasSession(intent.targetSessionId) ? { session: intent.targetSessionId } : null;
    return path.isAbsolute(intent.path) ? { path: intent.path } : null;
  }
  return {
    /** What would happen. Changes nothing. */
    check(
      by: Owner,
      sessionId: string,
      intent: PreviewIntent,
      draft: PreviewDraft | null,
      token: string,
    ): PreviewResult {
      const principal = d.principalOf(sessionId);
      const args = argsOf(intent);
      if (!principal || !args || !d.running(sessionId) || !d.manages(by, sessionId))
        return { ok: false, error: 'invalid-value' };
      const { tool } = intent;
      const caller = { sessionId, home: principal.homeFolder };
      const targets = resolveTargets(tool, args, caller, d.targets());
      if (targets.length !== 1) return { ok: false, error: 'invalid-value' };
      return d.policy.preview(
        { principal, tool, targets, masterOn: d.messagingOn(), toYou: false },
        draft,
        token,
      );
    },

    page(by: Owner, state: 'open' | 'closed', cursor?: OwnerPermissionCursor): OwnerPermissionPage {
      const rows = d.requests.ownerPermissions().flatMap<OwnerPermissionView>((r) => {
        if (!r.permission || (r.state === 'open') !== (state === 'open')) return [];
        const row = {
          id: r.id,
          requester: r.requester,
          space: r.space,
          lead: r.lead,
          machine: r.machine,
          title: r.title,
          tool: r.permission.tool,
          why: r.permission.why,
          state: r.state,
          createdAt: r.createdAt,
          expiresAt: r.expiresAt,
          endedAt: r.endedAt,
          withdrawReason: r.withdrawReason,
          ...(r.answer?.answeredBy.kind === 'remote'
            ? { answeredOn: d.machineName(r.answer.answeredBy.machineId) }
            : {}),
        };
        // An agent of another machine has no session here, and only this call can be allowed.
        if (r.remote)
          return [
            {
              ...row,
              sessionId: null,
              grantable: false,
              answerable: r.state === 'open',
              nextTimeGrantSaved: false,
              choices: [],
            },
          ];
        if (!r.session) return [];
        const live = r.state === 'open' && waitsFor(by, r.id);
        const current = d.manages(by, r.session);
        const p = d.principalOf(r.session);
        if (r.state === 'open' ? !live : !current) return [];
        const grantable = r.permission.grantable !== false;
        const late =
          r.state === 'expired' &&
          current &&
          p !== null &&
          r.permission.lateGrant === null &&
          grantable;
        const choices =
          grantable && p !== null && (live || late) ? d.choices(p, r.permission.targets) : [];
        if (r.state === 'expired' && p === null) return [];
        return [
          {
            ...row,
            sessionId: r.session,
            grantable,
            answerable: live || (late && choices.length > 0),
            nextTimeGrantSaved: r.permission.lateGrant !== null,
            choices,
          },
        ];
      });
      const key = (r: (typeof rows)[number]) =>
        state === 'open' ? r.createdAt : (r.endedAt ?? '');
      const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
      const direction = state === 'open' ? 1 : -1;
      rows.sort((a, b) => direction * (compare(key(a), key(b)) || compare(a.id, b.id)));
      const retained = state === 'closed' ? rows.slice(0, 200) : rows;
      const after = cursor
        ? retained.filter(
            (r) => direction * (compare(key(r), cursor.at) || compare(r.id, cursor.id)) > 0,
          )
        : retained;

      const permissions = after.slice(0, 50);
      const last = permissions[permissions.length - 1];
      return {
        permissions,
        nextCursor: after.length > 50 && last ? { at: key(last), id: last.id } : null,
      };
    },

    async allowOnce(by: Owner, receipt: ActivityReceipt): Promise<PolicyEditResult> {
      let result: PolicyEditResult = { ok: false, error: 'not-found' };
      const found = d.policy.activity.lookup(receipt.id, receipt.at);
      if (found.ok) {
        const trace = found.row.trace;
        const facts = trace?.facts;
        const actor = facts?.principal;
        const recorded = facts?.targets[0];
        if (
          trace?.winnerDigest &&
          trace.decision === 'deny' &&
          trace.reason.by === 'deny' &&
          trace.runtime.outcome === 'not-reached' &&
          facts &&
          facts.tool === 'close_session' &&
          facts.targets.length === 1 &&
          actor?.kind === 'session' &&
          actor.generation !== null &&
          recorded?.sessionId &&
          recorded.path === null &&
          facts.masterOn &&
          !facts.toYou &&
          !facts.forceAsk &&
          found.row.lane === 'conduit' &&
          found.row.outcome === 'denied' &&
          found.row.action === facts.tool &&
          found.row.principal.sessionId === actor.sessionId &&
          found.row.cli === actor.launchedCli &&
          d.manages(by, actor.sessionId)
        ) {
          const callerId = actor.sessionId;
          const targetId = recorded.sessionId;
          const override: OneUseOverride = {
            id: randomBytes(12).toString('hex'),
            sessionId: callerId,
            generation: actor.generation,
            tool: 'close_session',
            target: recorded,
            createdAt: new Date(d.now()).toISOString(),
          };
          const current = () => {
            const principal = d.principalOf(callerId);
            const targets = principal
              ? resolveTargets(
                  'close_session',
                  { session: targetId },
                  { sessionId: callerId, home: principal.homeFolder },
                  d.targets(),
                )
              : [];
            const target = targets[0];
            if (
              !principal ||
              principal.generation !== actor.generation ||
              principal.launchedCli !== actor.launchedCli ||
              principal.projectId !== actor.projectId ||
              !d.manages(by, callerId) ||
              !d.messagingOn() ||
              targets.length !== 1 ||
              !target ||
              target.sessionId !== recorded.sessionId ||
              !samePath(target.path, recorded.path) ||
              !samePath(target.folder, recorded.folder) ||
              target.projectId !== recorded.projectId
            )
              return null;
            const input = {
              principal,
              tool: 'close_session' as const,
              targets,
              masterOn: true,
              toYou: false,
              forceAsk: false,
            };
            const original = d.policy.decideWithTrace(input, actor.generation);
            if (
              original.decision.decision !== 'deny' ||
              original.decision.reason.by !== 'deny' ||
              original.trace?.winnerDigest !== trace.winnerDigest
            )
              return null;
            const proposed = d.policy.decide({ ...input, heldOverrides: [override] });
            if (
              proposed.decision !== 'allow' ||
              proposed.reason.by !== 'override' ||
              proposed.reason.overrideId !== override.id ||
              gateToolCall({
                sessionId: callerId,
                messagingOn: true,
                tool: 'close_session',
                decision: proposed,
                ownerReady: () => d.windowReady(windowOf(by, callerId)),
                onScreen: () => d.onScreen(windowOf(by, callerId), callerId),
              })
            )
              return null;
            return { principal, proposed };
          };
          const before = current();
          if (before) {
            const controller = new AbortController();
            const prepared = await d.prepareCloseSession(
              { handle: before.principal.handle, sessionId: callerId },
              { session: targetId },
              {
                stillCurrent: () => current() !== null,
                move: before.proposed.rule.move ?? undefined,
                reach: before.proposed.rule.reach ?? undefined,
                signal: controller.signal,
                ui: async () => ({
                  ok: false,
                  error: toolError('tool_disabled', 'Preflight cannot dispatch'),
                }),
              },
            );
            if (prepared.ok && !('done' in prepared.value)) {
              prepared.value.release();
              const after = current();
              if (
                after &&
                JSON.stringify(after.proposed.rule) === JSON.stringify(before.proposed.rule)
              )
                result = d.policy.saveActivityOverride(receipt, override);
            }
          }
        }
      }

      return result;
    },
  };
}
