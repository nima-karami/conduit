import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** A view's controls, drawn in the panel's title row. Without a title row (undefined) they stay
 *  where the view has them; null is a row that is not there yet. */
export const inHead = (slot: HTMLElement | null | undefined, node: ReactNode): ReactNode =>
  slot === undefined ? node : slot && createPortal(node, slot);
