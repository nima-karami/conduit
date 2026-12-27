import type { MachineIcon } from '@conduit/protocol/network/machine-facts';
import { Lock } from 'lucide-react';
import { useContext } from 'react';
import {
  IconBolt,
  IconChip,
  IconCloud,
  IconHome,
  IconLab,
  IconLaptop,
  IconMonitor,
  IconRocket,
  IconServer,
  IconStar,
} from '../icons';
import { NetworkStoreContext } from '../shell/seams';
import { useMachineFacts } from './machine-facts';

export const MACHINE_GLYPHS: Record<MachineIcon, typeof IconMonitor> = {
  monitor: IconMonitor,
  server: IconServer,
  laptop: IconLaptop,
  cloud: IconCloud,
  chip: IconChip,
  home: IconHome,
  lab: IconLab,
  rocket: IconRocket,
  star: IconStar,
  bolt: IconBolt,
};

/**
 * A machine's icon: the one its owner chose, else by its form. `machine` is null for this computer and
 * absent where the machine isn't known.
 */
export function MachineMark({
  machine,
  form,
  locked = false,
  size = 16,
}: {
  machine?: string | null;
  form?: 'full' | 'lite';
  locked?: boolean;
  size?: number;
}) {
  const here = useContext(NetworkStoreContext)?.thisMachine;
  const id = machine === null ? here : machine;
  const chosen = useMachineFacts(false).get(id ?? '')?.icon;
  if (locked) return <Lock size={size} aria-hidden />;
  const Icon = MACHINE_GLYPHS[chosen ?? (form === 'lite' ? 'server' : 'monitor')];
  return <Icon size={size} />;
}
