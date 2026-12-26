import {
  isWorkbenchRequest,
  WORKBENCH_REPLIES,
} from '@conduit/workspace/contracts/workbench-replies';
import type { HostToWebview, WebviewToHost } from '@conduit/workspace/protocol';

/** Result variants the remote engine promises. */
export function promised(message: WebviewToHost): string[] {
  if (
    !isWorkbenchRequest(message.type) ||
    !('requestId' in message) ||
    message.requestId === undefined
  )
    return [];
  const types = WORKBENCH_REPLIES[message.type];
  return (typeof types === 'string' ? [types] : types).map((type) =>
    JSON.stringify([type, message.requestId]),
  );
}
export function createReplies() {
  const searches = new Map<string, number>();
  const expected = new Map<string, readonly string[]>();
  return {
    sent(message: WebviewToHost) {
      if (message.type === 'contentSearch') {
        searches.set(message.root, message.requestId);
        return;
      }
      if (!('requestId' in message) || message.requestId === undefined) return;
      const answers = promised(message);
      if (!answers.length)
        answers.push(JSON.stringify([`${message.type}Result`, message.requestId]));
      for (const answer of answers) expected.set(answer, answers);
    },
    accept(message: HostToWebview) {
      if (message.type === 'contentSearchResults')
        return searches.get(message.root) === message.requestId && searches.delete(message.root);
      if (!('requestId' in message)) {
        switch (message.type) {
          case 'error':
          case 'timer:error':
          case 'validateCommitsResult':
          case 'dirEntries':
          case 'fileContent':
          case 'fileDiff':
          case 'plan:error':
          case 'git:blameResult':
          case 'git:historyResult':
          case 'git:switchResult':
          case 'git:refsResult':
          case 'searchResults':
          case 'pathExistsResult':
          case 'projectFiles':
            return true;
          default:
            return false;
        }
      }
      const answers = expected.get(JSON.stringify([message.type, message.requestId]));
      if (!answers) return false;
      for (const answer of answers) expected.delete(answer);
      return true;
    },
    clear() {
      searches.clear();
      expected.clear();
    },
  };
}
