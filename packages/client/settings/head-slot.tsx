import { createContext, type ReactNode, useContext } from 'react';
import { createPortal } from 'react-dom';

export const SettingsHeadSlot = createContext<HTMLElement | null>(null);

/** Puts a page's own action beside the title Settings already gives it. Outside Settings, in place. */
export function InSettingsHead({ children }: { children: ReactNode }) {
  const slot = useContext(SettingsHeadSlot);
  return slot ? createPortal(children, slot) : children;
}
