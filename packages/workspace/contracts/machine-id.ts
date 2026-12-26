import { id as machineId } from '@conduit/protocol/network/result';

/** No local id or absolute path starts like this, on any system. */
const PREFIX = 'machine:';
const UUID_CHARS = 36;

export type OnMachine = {
  /** Null means this computer. */
  machine: string | null;
  /** The id or path exactly as that machine knows it. */
  id: string;
};

/** Marks an id or a path with the machine it belongs to. A local one is returned as it is. */
export function qualify(machine: string | null, id: string): string {
  return machine === null ? id : `${PREFIX}${machineId.parse(machine)}:${id}`;
}

export function split(value: string): OnMachine {
  const end = PREFIX.length + UUID_CHARS;
  if (!value.startsWith(PREFIX) || value[end] !== ':') return { machine: null, id: value };
  const machine = machineId.safeParse(value.slice(PREFIX.length, end));
  return machine.success
    ? { machine: machine.data, id: value.slice(end + 1) }
    : { machine: null, id: value };
}
