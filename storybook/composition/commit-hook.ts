export interface Fiber {
  type: unknown;
  elementType: unknown;
  stateNode: unknown;
  child: Fiber | null;
  sibling: Fiber | null;
  memoizedState: { element?: unknown } | null;
}

interface FiberRoot {
  current: Fiber;
}

interface CommitHook {
  supportsFiber: boolean;
  inject(renderer: unknown): number;
  onCommitFiberRoot(rendererId: number, root: FiberRoot, ...args: unknown[]): void;
}

declare global {
  var __REACT_DEVTOOLS_GLOBAL_HOOK__: CommitHook | undefined;
  var __conduitMark: ((file: string, bindings: Record<string, unknown>) => void) | undefined;
}

export const roots = new Set<FiberRoot>();
export const bindings = new Map<unknown, string[]>();
const listeners = new Set<() => void>();

globalThis.__conduitMark = (file, types) => {
  for (const [name, type] of Object.entries(types)) {
    const id = `${file}#${name}`;
    const names = bindings.get(type) ?? [];
    if (!names.includes(id)) bindings.set(type, [...names, id]);
  }
};

export function onCompositionCommit(listener: () => void) {
  listeners.add(listener);
}

let rendererId = 0;
globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
  supportsFiber: true,
  inject: () => ++rendererId,
  onCommitFiberRoot: () => {},
};
const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
const priorCommit = hook.onCommitFiberRoot;
hook.onCommitFiberRoot = function (id, root, ...args) {
  priorCommit.call(this, id, root, ...args);
  if (root.current.memoizedState?.element == null) roots.delete(root);
  else roots.add(root);
  for (const listener of listeners) listener();
};
