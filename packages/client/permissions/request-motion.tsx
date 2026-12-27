import type { RefObject } from 'react';
import { type Group, useUnfolding } from '../motion/unfolding';

/** The panels of Deny and Allow, which open below their buttons. */
const PANELS: Group = {
  blocks: '.permissions-request-body > *',
  lines: '.permissions-request-body__panel > *',
};

export function RequestMotion({
  body,
  open,
}: {
  body: RefObject<HTMLElement | null>;
  open: string;
}) {
  useUnfolding(body, open, PANELS);
  return null;
}
