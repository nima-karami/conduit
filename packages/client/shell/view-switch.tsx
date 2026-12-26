import { LayoutGrid, PanelLeft } from 'lucide-react';
import { useRef } from 'react';
import { useSlidingFill } from '../motion/sliding-fill';
import type { View } from './navigation';
import './view-switch.css';

const STR = { group: 'View', dashboard: 'Dashboard', editor: 'Editor' };
const VIEWS = [
  { view: 'dashboard', Icon: LayoutGrid },
  { view: 'editor', Icon: PanelLeft },
] as const;

export function ViewSwitch({ view, show }: { view: View; show: (view: View) => void }) {
  const group = useRef<HTMLDivElement>(null);
  useSlidingFill(group, '[aria-pressed="true"]');
  return (
    <div ref={group} className="view-switch" role="group" aria-label={STR.group}>
      {VIEWS.map(({ view: id, Icon }) => (
        <button
          key={id}
          type="button"
          className="view-switch__button"
          title={STR[id]}
          aria-label={STR[id]}
          aria-pressed={view === id}
          onClick={() => show(id)}
        >
          <Icon size={14} aria-hidden />
        </button>
      ))}
    </div>
  );
}
