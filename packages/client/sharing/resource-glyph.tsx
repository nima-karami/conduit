import type { Level } from '@conduit/protocol/network/access';
import { agentIconKindFromText } from '@conduit/workspace/agent-icon';
import type { ResolvedSessionIcon } from '@conduit/workspace/session-icon';
import {
  Bot as IconAgents,
  Eye as IconEye,
  Keyboard as IconKeyboard,
  Play as IconPlay,
} from 'lucide-react';
import { LiveMark, ProgramMark } from '../agent-marks/live-mark';
import { directoryMarkState } from '../agent-marks/mark-state';
import { SpaceMark } from '../dashboard/agents/space-mark';
import { MachineMark } from '../machines/machine-mark';
import type { Named } from './access';
import type { HeldAccess } from './held-access';
import { SHARING_STR } from './sharing-strings';

export function IconMachine({ machine, form }: { machine?: string; form?: 'full' | 'lite' }) {
  return <MachineMark machine={machine} form={form} />;
}

/** `live` where the row shows the agent itself; a picker only names its program. */
export function ResourceGlyph({ of, live = false }: { of: Named; live?: boolean }) {
  if (of.on.kind === 'space') return <SpaceMark name={of.name} />;
  if (of.on.kind === 'machine') return <IconMachine machine={of.on.id} form={of.form} />;
  const icon: ResolvedSessionIcon = {
    type: 'kind',
    kind: agentIconKindFromText(of.harness ?? '') ?? 'terminal',
  };
  return live && of.state ? (
    <LiveMark icon={icon} state={directoryMarkState(of.state, of.offline)} size={18} />
  ) : (
    <ProgramMark icon={icon} size={18} />
  );
}

const LEVEL_ICON = { view: IconEye, control: IconKeyboard, 'control-start': IconPlay };
/** The level where it can't be changed. */
export function LevelIcon({ level }: { level: Level }) {
  const Icon = LEVEL_ICON[level];
  const label = SHARING_STR.level[level];
  return (
    <span className="sharing__level-icon" role="img" aria-label={label} title={label}>
      <Icon size={15} aria-hidden />
    </span>
  );
}

/** Beside someone's access: their agents have it too, or what they have when that is less. */
export function AgentsToo({ person, held }: { person: string; held: HeldAccess }) {
  if (!held.agents) return null;
  const less = held.agents === held.level ? null : held.agents;
  const Less = less && LEVEL_ICON[less];
  const label = less ? SHARING_STR.agentsAt(person, less) : SHARING_STR.agentsToo([person]);
  return (
    <span className="sharing__level-icon" role="img" aria-label={label} title={label}>
      <IconAgents size={15} aria-hidden />
      {Less && <Less size={15} aria-hidden />}
    </span>
  );
}
