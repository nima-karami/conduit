import { Lock, Monitor, Server } from 'lucide-react';
import { isOpen, type Machine } from './machine-list';

/** A screen for one with the app, a server for one without, a lock for one the reader can't use. */
export function MachineIcon({ machine, size = 16 }: { machine: Machine; size?: number }) {
  const Icon = !isOpen(machine) ? Lock : machine.form === 'lite' ? Server : Monitor;
  return <Icon size={size} aria-hidden />;
}
