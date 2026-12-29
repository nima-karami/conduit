import { MAX_NOTE_BODY } from '@conduit/workspace/review-notes';
import { isCommitHex } from '@conduit/workspace/workbench/commit-token';
import { z } from 'zod';

const text = z.string().min(1);
const oid = text.refine(isCommitHex);
const requestId = z.number();
const sessionId = text,
  root = text,
  path = text,
  repoRoot = text.optional();
const endpoint = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('working') }),
  z.strictObject({ kind: z.literal('branch'), ref: text, remote: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('tag'), ref: text }),
  z.strictObject({ kind: z.literal('commit'), sha: oid, subject: z.string().optional() }),
]);
const relative = text.refine(
  (s) =>
    !s.startsWith('/') && !s.includes('\\') && !s.split('/').includes('..') && !/^[a-z]:/i.test(s),
);
const id = text,
  at = text,
  body = z.string().max(MAX_NOTE_BODY);
const note = z.strictObject({
  id,
  path: relative,
  side: z.enum(['old', 'new']),
  line: z.int().positive(),
  anchor: text,
  snippet: z.string(),
  body,
  createdAt: at,
  resolvedAt: at.optional(),
  sentAt: at.optional(),
});
const patch = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), note }),
  z.strictObject({ op: z.literal('edit'), id, body }),
  z.strictObject({ op: z.literal('delete'), id }),
  z.strictObject({ op: z.literal('resolve'), id, resolved: z.boolean(), at }),
  z.strictObject({ op: z.literal('sent'), ids: z.array(id), at }),
]);
/** The file with the marks is read and written whole for each of them, and anyone who may read a project adds to it. */
const mark = z.strictObject({
  source: text.max(1024),
  path: relative.max(1024),
  contentHash: text.max(64),
  at: text.max(64),
});
const reviewRequestId = z.int().min(1).max(999_999_999_999_999).optional();
export const gitMessages = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('readDiff'),
    path,
    auto: z.boolean().optional(),
    maxBytes: z.int().positive().optional(),
    base: z.enum(['index', 'head']).optional(),
    side: z.enum(['worktree', 'index']).optional(),
  }),
  z.strictObject({
    type: z.literal('git:history'),
    sessionId,
    limit: z.int().positive().optional(),
    before: oid.optional(),
    requestId: requestId.optional(),
    query: z.string().optional(),
    repoRoot,
  }),
  z.strictObject({
    type: z.literal('git:commitDiff'),
    sessionId,
    sha: oid,
    path: path.optional(),
    root: root.optional(),
    requestId,
  }),
  z.strictObject({ type: z.literal('git:headBlob'), path, requestId }),
  z.strictObject({ type: z.literal('git:blame'), sessionId, path, asked: z.number().optional() }),
  z.strictObject({
    type: z.literal('git:rangeDiff'),
    sessionId,
    base: endpoint,
    head: endpoint,
    requestId,
    repoRoot,
  }),
  z.strictObject({
    type: z.literal('git:resolveRange'),
    sessionId,
    preset: z.enum(['unpushed', 'branchPoint']),
    requestId,
    repoRoot,
  }),
  z.strictObject({
    type: z.literal('git:refs'),
    sessionId,
    requestId: requestId.optional(),
    repoRoot,
  }),
  z.strictObject({
    type: z.literal('git:switch'),
    sessionId,
    target: z.strictObject({ kind: z.literal('branch'), ref: text }),
    repoRoot,
  }),
  z.strictObject({ type: z.literal('validateCommits'), sessionId, tokens: z.array(oid) }),
  z.strictObject({ type: z.literal('repo:pin'), sessionId, repoRoot: root }),
  z.strictObject({ type: z.literal('repo:unpin'), sessionId }),
  z.strictObject({ type: z.literal('repo:context'), sessionId, path }),
  z.strictObject({ type: z.literal('repo:refresh'), sessionId, root }),
  z.strictObject({ type: z.literal('changes:subscribe'), sessionIds: z.array(sessionId) }),
  z.strictObject({ type: z.literal('review:loadNotes'), root }),
  z.strictObject({
    type: z.literal('review:setMark'),
    root,
    mark,
    on: z.boolean(),
    requestId: reviewRequestId,
  }),
  z.strictObject({
    type: z.literal('review:setNotes'),
    root,
    patch,
    requestId: reviewRequestId,
    baseBody: body.optional(),
  }),
]);
