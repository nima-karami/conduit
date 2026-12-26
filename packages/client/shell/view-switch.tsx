import { LayoutGrid, PanelLeft } from 'lucide-react';
import { Segmented } from '../components/segmented';
import type { View } from './navigation';
import './view-switch.css';

const STR = { group: 'View', dashboard: 'Dashboard', editor: 'Editor' };
const VIEWS = [
  { id: 'dashboard', label: STR.dashboard, icon: <LayoutGrid size={14} aria-hidden /> },
  { id: 'editor', label: STR.editor, icon: <PanelLeft size={14} aria-hidden /> },
].map((view) => ({ ...view, id: view.id as View, iconOnly: true }));

export function ViewSwitch({ view, show }: { view: View; show: (view: View) => void }) {
  return (
    <Segmented
      className="view-switch"
      label={STR.group}
      value={view}
      options={VIEWS}
      onChange={show}
      // Arrows only move focus: walking past a view must not switch to it.
      selectOnArrow={false}
    />
  );
}
