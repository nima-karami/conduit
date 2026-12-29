import type { NetworkErrorCode } from '@conduit/protocol/network/result';
import { langFromPath } from '../lang';
import type { HostToWebview, WebviewToHost } from '../protocol';
import { rangeKey } from '../source-control/git-range';

/** The plan reads a workbench connection restores after it opens again. */
export function documentReadKey(message: WebviewToHost): string | null {
  return message.type === 'plan:load'
    ? JSON.stringify([message.type, message.root, message.slug])
    : null;
}

export type NoAnswer = Extract<
  HostToWebview,
  {
    type:
      | 'term:submitted'
      | 'dirEntries'
      | 'mcp:personMessageResult'
      | 'md:imageResult'
      | 'html:canPreviewResult'
      | 'fileContent'
      | 'fileDiff'
      | 'plan:error'
      | 'git:historyResult'
      | 'git:commitDiffResult'
      | 'git:blameResult'
      | 'git:headBlobResult'
      | 'git:rangeDiffResult'
      | 'git:resolveRangeResult'
      | 'git:refsResult'
      | 'git:switchResult'
      | 'resolveModuleResult'
      | 'projectFiles'
      | 'searchResults'
      | 'contentSearchResults'
      | 'validateCommitsResult'
      | 'pathExistsResult'
      | 'resolvePathTokenResult';
  }
>;

const PLAN_OPS = {
  'plan:load': 'load',
  'plan:write': 'write',
  'plan:setComments': 'comments',
} as const;

/**
 * What a view gets in place of an answer that won't come: without one it would wait forever. Null for every other
 * message.
 */
export function noAnswer(
  message: WebviewToHost,
  why: string,
  code: NetworkErrorCode = 'machine_offline',
): NoAnswer | null {
  switch (message.type) {
    case 'readDir':
      return {
        type: 'dirEntries',
        path: message.path,
        entries: [],
        error: why,
        ...(message.asked === undefined ? {} : { asked: message.asked }),
      };
    case 'term:submit':
      return { type: 'term:submitted', requestId: message.requestId, status: 'unavailable' };
    case 'mcp:personMessage':
      return {
        type: 'mcp:personMessageResult',
        requestId: message.requestId,
        result: { ok: false, error: code, message: why },
      };
    case 'md:image':
      return { type: 'md:imageResult', requestId: message.requestId, error: why };
    case 'html:canPreview':
      return {
        type: 'html:canPreviewResult',
        requestId: message.requestId,
        result: { ok: false, reason: 'unreadable', detail: why },
      };
    case 'readFile': {
      const { path } = message;
      const nothing = { content: '', truncated: false, binary: false };
      const doc = { path, language: langFromPath(path), ...nothing, error: why };
      return {
        type: 'fileContent',
        doc,
        ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
        ...(message.asked === undefined ? {} : { asked: message.asked }),
      };
    }
    case 'readDiff': {
      const { path, base, side } = message;
      const doc = { path, head: '', work: '', binary: false, error: why };
      return { type: 'fileDiff', doc, ...(base && { base }), ...(side && { side }) };
    }
    case 'git:history': {
      const { sessionId, requestId, repoRoot, query } = message;
      return {
        type: 'git:historyResult',
        sessionId,
        requestId,
        repoRoot,
        query: query?.trim(),
        commits: [],
        layout: { rows: [], edges: [], laneCount: 0 },
        hasMore: false,
        state: 'error',
      };
    }
    case 'git:commitDiff': {
      const { sessionId, requestId, root, sha } = message;
      return {
        type: 'git:commitDiffResult',
        sessionId,
        requestId,
        root,
        sha,
        files: [],
        error: why,
      };
    }
    case 'git:blame':
      return {
        type: 'git:blameResult',
        sessionId: message.sessionId,
        path: message.path,
        lines: [],
        error: why,
        ...(message.asked === undefined ? {} : { asked: message.asked }),
      };
    case 'git:headBlob':
      return {
        type: 'git:headBlobResult',
        requestId: message.requestId,
        path: message.path,
        headSha: null,
        text: null,
        reason: 'error',
      };
    case 'git:rangeDiff': {
      const { sessionId, requestId, repoRoot, base, head } = message;
      return {
        type: 'git:rangeDiffResult',
        sessionId,
        requestId,
        repoRoot,
        key: rangeKey(base, head),
        files: [],
        error: why,
      };
    }
    case 'git:resolveRange': {
      const { sessionId, requestId, repoRoot, preset } = message;
      return { type: 'git:resolveRangeResult', sessionId, requestId, repoRoot, preset, error: why };
    }
    case 'git:refs': {
      const { sessionId, requestId, repoRoot } = message;
      return {
        type: 'git:refsResult',
        sessionId,
        requestId,
        repoRoot,
        branches: [],
        current: null,
        remotes: [],
        tags: [],
        error: why,
      };
    }
    case 'git:switch':
      return {
        type: 'git:switchResult',
        sessionId: message.sessionId,
        repoRoot: message.repoRoot,
        ok: false,
        reason: 'failed',
        message: why,
      };
    case 'resolveModule':
      return { type: 'resolveModuleResult', requestId: message.requestId, ok: false, reason: why };
    case 'indexProject':
      return {
        type: 'projectFiles',
        error: why,
        root: message.root,
        files: [],
        seq: message.incremental ? 1 : 0,
        ...(message.incremental && { supplemental: true }),
        total: 0,
        done: true,
        skipped: 0,
        capped: 0,
      };
    case 'searchFiles':
      return { type: 'searchResults', root: message.root, results: [], error: why };
    case 'contentSearch':
      return {
        type: 'contentSearchResults',
        requestId: message.requestId,
        root: message.root,
        results: [],
        truncated: false,
        error: `Couldn't search. ${why}`,
      };
    case 'validateCommits':
      return {
        type: 'validateCommitsResult',
        error: why,
        sessionId: message.sessionId,
        results: message.tokens.map((token) => ({ token, commit: null })),
      };
    case 'pathExists':
      return {
        type: 'pathExistsResult',
        path: message.path,
        exists: false,
        isDir: false,
        error: why,
      };
    case 'resolvePathToken':
      return {
        type: 'resolvePathTokenResult',
        error: why,
        sessionId: message.sessionId,
        requestId: message.requestId,
        cwd: '',
        rootsSig: '',
        roots: [],
        results: [],
      };
    case 'plan:load':
    case 'plan:write':
    case 'plan:setComments': {
      const { root, slug, type } = message;
      return {
        type: 'plan:error',
        root,
        slug,
        op: PLAN_OPS[type],
        message: why,
        ...(type === 'plan:write' ? { uncertain: true } : {}),
      };
    }
    default:
      return null;
  }
}

/** The same for a message that a view waits for and for its answer. Null when it is neither. */
export function awaited(message: WebviewToHost | HostToWebview): string | null {
  switch (message.type) {
    case 'mcp:personMessage':
    case 'mcp:personMessageResult':
      return JSON.stringify(['personMessage', message.requestId]);
    case 'md:image':
    case 'md:imageResult':
      return JSON.stringify(['picture', message.requestId]);
    case 'html:canPreview':
    case 'html:canPreviewResult':
      return JSON.stringify(['page', message.requestId]);
    case 'readFile':
    case 'fileContent': {
      const path = message.type === 'readFile' ? message.path : message.doc.path;
      return JSON.stringify(
        message.requestId === undefined ? ['file', path] : ['file', path, message.requestId],
      );
    }
    case 'readDir':
    case 'dirEntries':
      return JSON.stringify(['folder', message.path]);
    case 'readDiff':
      return JSON.stringify(['diff', message.path, message.base, message.side, message.maxBytes]);
    case 'fileDiff':
      return JSON.stringify([
        'diff',
        message.doc.path,
        message.base,
        message.side,
        message.maxBytes,
      ]);
    default:
      return null;
  }
}
