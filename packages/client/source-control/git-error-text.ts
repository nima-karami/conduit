import type { GitFailure } from '@conduit/protocol/git';

export const gitErrorText = (failure: GitFailure) =>
  failure === 'timeout' ? "Couldn't read git status — timed out" : "Couldn't read git status";
