import { useEffect } from 'react';

/** Says while there is an edit to lose, and that there is none once the editor is gone. */
export function useDirty(dirty: boolean, onDirtyChange?: (dirty: boolean) => void): void {
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
}
