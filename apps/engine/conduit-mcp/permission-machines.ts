import { z } from 'zod';
import type { PolicyIo } from './permissions/policy-file-fs';

interface PermissionMachine {
  machineId: string;
  name: string;
}

const namesSchema = z.record(z.string(), z.string());

/**
 * The machines a permission rule can be about: the owner's other machines, and those that left and still
 * have a rule, which the network no longer names.
 */
export function createPermissionMachines(io: PolicyIo, warn: (error: unknown) => void) {
  function kept(): Record<string, string> {
    try {
      const text = io.read();
      return text === null ? {} : namesSchema.parse(JSON.parse(text));
    } catch (error) {
      warn(error);
      return {};
    }
  }
  return (own: PermissionMachine[], ruled: string[]): PermissionMachine[] => {
    const before = kept();
    const names = { ...before };
    for (const { machineId, name } of own) names[machineId] = name;
    if (own.some(({ machineId, name }) => before[machineId] !== name)) {
      try {
        io.writeSync(JSON.stringify(names));
      } catch (error) {
        warn(error);
      }
    }
    const present = new Set(own.map(({ machineId }) => machineId));
    const left = ruled
      .filter((id) => !present.has(id))
      .map((machineId) => ({ machineId, name: names[machineId] ?? 'Removed machine' }));
    return [...own, ...left];
  };
}
