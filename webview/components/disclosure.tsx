import type { ReactNode } from 'react';
import { IconChevron } from '../icons';

export function Disclosure({
  label,
  open,
  children,
}: {
  label: ReactNode;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="disclosure" open={open}>
      <summary className="disclosure__summary">
        <IconChevron size={13} className="disclosure__chevron" />
        <span>{label}</span>
      </summary>
      {children}
    </details>
  );
}
