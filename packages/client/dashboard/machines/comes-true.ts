import type { Directory } from '@conduit/protocol/network/directory';
import type { NetworkStore } from '../../shell/seams';

const NEWS_MS = 5000;

/**
 * Whether the directory shows `done`, now or as soon as its next news is here. A lost answer doesn't tell whether the
 * thing it was about happened.
 */
export function comesTrue(store: NetworkStore, done: (directory: Directory) => boolean) {
  const shows = () => {
    const directory = store.directory();
    return directory !== null && done(directory);
  };
  return new Promise<boolean>((resolve) => {
    if (shows()) return resolve(true);
    const end = (answer: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(answer);
    };
    const timer = setTimeout(() => end(false), NEWS_MS);
    const unsubscribe = store.subscribe(() => {
      if (shows()) end(true);
    });
  });
}
