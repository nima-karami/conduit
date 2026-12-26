import { type ComponentProps, useRef, useState } from 'react';
import { onDemandDialog } from '../on-demand-view';
import type { AgentStage } from './permissions-assignments';
import type { SessionDrawer as Drawer } from './session-drawer';

const SessionDrawer = onDemandDialog(async () => (await import('./session-drawer')).SessionDrawer);

export interface OpenPermissions {
  sessionId: string;
  stage?: AgentStage;
  opener?: HTMLElement;
  /** Tells apart two openings, also of one session. */
  revision: number;
}

type Shared = Pick<
  ComponentProps<typeof Drawer>,
  'sessions' | 'policy' | 'mcp' | 'serverConnected' | 'onOpenActivity' | 'onRelaunch'
>;

/** The permissions drawer of a session, on this computer or on another machine. */
export function SessionPermissions({
  open,
  onClose,
  onOpenInSettings,
  ...shared
}: Shared & {
  open: OpenPermissions | null;
  onClose(): void;
  onOpenInSettings(opened: OpenPermissions): void;
}) {
  // A save can still ask or fail after its drawer has made way for another one.
  const [saving, setSaving] = useState<readonly OpenPermissions[]>([]);
  const front = useRef(open);
  front.current = open;
  const drawers = [
    ...saving.filter(({ revision }) => revision !== open?.revision),
    ...(open ? [open] : []),
  ];
  return drawers.map((drawer) => (
    <SessionDrawer
      {...shared}
      key={drawer.revision}
      sessionId={drawer.sessionId}
      stage={drawer.stage}
      opener={drawer.opener}
      behind={drawer !== open}
      onSaving={(running) =>
        setSaving((all) => [
          ...all.filter(({ revision }) => revision !== drawer.revision),
          ...(running ? [drawer] : []),
        ])
      }
      onClose={() => {
        if (front.current?.revision === drawer.revision) onClose();
      }}
      onOpenInSettings={() => onOpenInSettings(drawer)}
    />
  ));
}
