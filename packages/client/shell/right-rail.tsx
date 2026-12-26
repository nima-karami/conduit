import type { ComponentProps } from 'react';
import { PanelToggles } from './panel-toggles';

export function RightRail(toggles: ComponentProps<typeof PanelToggles>) {
  return (
    <div className="right-rail" role="group" aria-label="Agent views">
      <PanelToggles {...toggles} />
    </div>
  );
}
