/** An item on its way to a new name. Until it was looked through again, nobody else may read it there. */
export const STAGED_PREFIX = '.conduit-moving-';

const moving = new Set<string>();
export const setOut = (name: string) => void moving.add(name);
export const arrived = (name: string) => void moving.delete(name);

/**
 * It moves right now, or is in a folder that does, so no list shows it. One that a crash or a failed move left
 * is shown: its owner would not find it otherwise.
 */
export const isOnItsWay = (rel: string) =>
  rel.includes(STAGED_PREFIX) && rel.split('/').some((name) => moving.has(name));
