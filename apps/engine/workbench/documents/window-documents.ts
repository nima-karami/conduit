import {
  conduitPath,
  planCommentsPath,
  planPath,
  readPlan,
  readPlanComments,
  UnreadableDocument,
  writePlanCommentsFile,
} from '@conduit/node-support/workbench/conduit-fs';
import { PlanWatcher } from '@conduit/node-support/workbench/plan-watcher';
import { PlanWriter } from '@conduit/node-support/workbench/plan-writer';
import type { Principal } from '@conduit/protocol/network/access';
import { HOST_RULES } from '@conduit/workspace/contracts/host-rules';
import { createLatest } from '@conduit/workspace/latest';
import { isEnginePathDenied } from '@conduit/workspace/network/fs-deny';
import { isInsideRoot, UNPLACED_FOLDER } from '@conduit/workspace/path-guard';
import { placeOf } from '@conduit/workspace/place';
import { applyPlanCommentPatch, commentsFingerprint } from '@conduit/workspace/plan-comments';
import type { HostToWebview } from '@conduit/workspace/protocol';
import { contentHash, normalizeRoot } from '@conduit/workspace/review-marks';
import { contained, permitted, type RealPath, resolvedOnce, type WindowScope } from '../git/scope';
import { type DocumentMessage, documentMessages } from './messages';

function files(m: DocumentMessage) {
  if (m.type === 'plan:setComments') return [planCommentsPath(m.root, m.slug)];
  if (m.type === 'plan:write') return [planPath(m.root, m.slug)];
  return [planPath(m.root, m.slug), planCommentsPath(m.root, m.slug)];
}
type Dispatch = (message: HostToWebview) => void;
function can(
  d: WindowScope,
  root: string,
  paths: string[],
  write = false,
  realPath: RealPath = placeOf,
) {
  const action = write ? 'files.write' : 'files.read';
  const conduit = conduitPath(root);
  return (
    permitted(d, root, undefined, action, realPath) &&
    paths.every(
      (file) =>
        (d.owner
          ? contained(file, [root], realPath) ||
            (isInsideRoot(file, conduit) && contained(file, [conduit], realPath))
          : contained(file, [root], realPath) &&
            !isEnginePathDenied(file) &&
            !isEnginePathDenied(realPath(file) ?? file)) &&
        permitted(d, file, undefined, action, realPath),
    )
  );
}

const TOGETHER_MS = 50;

/** All windows compare a plan against the same serialized writes. Only readers get a push. */
export function createDocuments() {
  const clients = new Set<WindowScope & { planRoots: WindowScope['roots']; close(): void }>();
  let closed = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;
  function broadcast(root: string, paths: string[]): Dispatch {
    return (message) => {
      for (const client of clients) if (can(client, root, paths)) client.emit(message);
    };
  }
  const planFiles = (root: string, slug: string, file: 'plan' | 'comments') =>
    file === 'plan'
      ? [planPath(root, slug), planCommentsPath(root, slug)]
      : [planCommentsPath(root, slug)];
  const plans = new PlanWatcher(
    (root, slug, file, markdown, comments) => {
      const emit = broadcast(root, planFiles(root, slug, file));
      if (file === 'plan')
        emit({ type: 'plan:doc', root, slug, markdown: markdown ?? null, origin: 'external' });
      else emit({ type: 'plan:comments', root, slug, comments, origin: 'external' });
    },
    250,
    (root, slug, file) => [...clients].some((c) => can(c, root, planFiles(root, slug, file))),
  );
  const writer = new PlanWriter((root, slug, hash) => plans.recordWrite(root, slug, 'plan', hash));
  const tails = new Map<string, Promise<void>>();
  const reads = createLatest();
  const planKey = (root: string, slug: string) => `${root}\0${slug}`;
  function serialize(key: string, work: () => Promise<void>) {
    const prior = tails.get(key);
    const result = prior ? prior.then(work, work) : work();
    tails.set(key, result);
    const clear = () => {
      if (tails.get(key) === result) tails.delete(key);
    };
    void result.then(clear, clear);
    return result;
  }
  function syncNow() {
    clearTimeout(waiting);
    waiting = undefined;
    const realPath = resolvedOnce();
    const roots = new Set<string>();
    for (const c of clients) {
      const theirs = c.planRoots();
      const scope = { ...c, roots: () => theirs };
      for (const r of theirs)
        if (can(scope, r, [conduitPath(r, 'plans')], false, realPath)) roots.add(normalizeRoot(r));
    }
    plans.reconcile([...roots]);
  }
  /** Many changes come together. Until then nothing leaks: each message is checked as it leaves. */
  function sync() {
    if (!closed) waiting ??= setTimeout(syncNow, TOGETHER_MS);
  }
  function open(
    scope: Omit<WindowScope, 'owner'> & { who: Principal | 'local' },
    planRoots = scope.roots,
  ) {
    const d = { ...scope, owner: scope.who === 'local' };
    if (closed) throw Error('Documents closed.');
    const client = {
      planRoots,
      ...d,
      close() {
        if (clients.delete(client)) sync();
      },
    };
    clients.add(client);
    sync();
    async function handle(m: DocumentMessage) {
      const rule = HOST_RULES[m.type];
      if (rule.owner !== 'engine' || !clients.has(client)) return;
      const root = normalizeRoot(m.root);
      const op = m.type === 'plan:load' ? 'load' : m.type === 'plan:write' ? 'write' : 'comments';
      try {
        const paths = files(m);
        const valid = () =>
          clients.has(client) && can(d, root, paths, rule.action === 'files.write');
        function requireWrite() {
          if (!valid()) throw Error('Document access changed.');
        }
        // Its person sees why, and not an empty plan.
        if (d.owner && placeOf(root) === null) throw Error(UNPLACED_FOLDER);
        if (rule.action === 'files.write') requireWrite();
        else if (!valid()) return;
        const reply: Dispatch = (msg) => {
          if (valid()) d.emit(msg);
        };
        const send = broadcast(root, paths);
        switch (m.type) {
          case 'plan:load': {
            const { slug } = m;
            const key = planKey(root, slug);
            let doc: Awaited<ReturnType<typeof readPlan>>;
            let turn: number;
            // Everyone gets this one, so it must not come after a write that it doesn't have.
            do {
              turn = reads.ask();
              doc = await readPlan(root, slug);
              if (!valid()) return;
            } while (!reads.accept(key, turn));
            plans.recordShown(root, slug, 'plan', contentHash(doc.markdown ?? ''));
            plans.recordShown(root, slug, 'comments', commentsFingerprint(doc.comments));
            send({ type: 'plan:doc', root, slug, markdown: doc.markdown ?? null, origin: 'load' });
            send({ type: 'plan:comments', root, slug, comments: doc.comments, origin: 'load' });
            break;
          }
          case 'plan:write': {
            const { slug } = m;
            const result = await writer.write(root, slug, m.base, m.markdown, valid);
            if (result.kind === 'written') reads.wrote(planKey(root, slug));
            requireWrite();
            if (result.kind === 'written')
              send({ type: 'plan:doc', root, slug, markdown: m.markdown, origin: 'write-ack' });
            else
              reply({
                type: 'plan:doc',
                root,
                slug,
                markdown: result.markdown,
                origin: 'external',
                writeRefused: true,
              });
            break;
          }
          case 'plan:setComments': {
            const { slug } = m;
            const file = planCommentsPath(root, slug);
            await serialize(placeOf(file) ?? file, async () => {
              requireWrite();
              const current = await readPlanComments(root, slug);
              requireWrite();
              const next = applyPlanCommentPatch(current, m.patch);
              const hash = commentsFingerprint(next);
              if (hash !== commentsFingerprint(current)) {
                await writePlanCommentsFile(root, slug, next);
                // Only then: messages that change nothing would keep a load reading for ever.
                reads.wrote(planKey(root, slug));
              }
              requireWrite();
              plans.recordShown(root, slug, 'comments', hash);
              send({ type: 'plan:comments', root, slug, comments: next, origin: 'ack' });
            });
            break;
          }
        }
      } catch (error) {
        if (!clients.has(client) || (rule.action !== 'files.write' && !permitted(d, root))) return;
        const message = error instanceof Error ? error.message : String(error);
        const told = d.owner || error instanceof UnreadableDocument;
        const code = error instanceof Error && 'code' in error ? String(error.code) : '';
        d.emit({
          type: 'plan:error',
          root,
          slug: m.slug,
          op,
          message: !told ? 'Could not access the plan.' : code ? `${code}: ${message}` : message,
        });
      }
    }
    function post(raw: unknown) {
      const parsed = documentMessages.safeParse(raw);
      return parsed.success ? handle(parsed.data) : null;
    }
    return { post, sync: syncNow, close: client.close };
  }
  return {
    open,
    sync,
    close() {
      closed = true;
      for (const c of clients) c.close();
      clearTimeout(waiting);
      plans.stop();
    },
  };
}
