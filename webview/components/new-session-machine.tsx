export interface NewSessionMachineOption {
  id: string;
  name: string;
  unavailable?: 'Offline' | 'Update Conduit';
  agents: readonly { id: string; label: string }[];
}

export function NewSessionMachine({
  machines,
  selected,
  disabled,
  onChange,
}: {
  machines: readonly NewSessionMachineOption[];
  selected: string | null;
  disabled: boolean;
  onChange(machineId: string | null): void;
}) {
  if (machines.length === 0 && selected === null) return null;
  return (
    <select
      className="ns-chip ns-machine"
      aria-label="Machine"
      title={machines.find((machine) => machine.id === selected)?.name ?? 'This computer'}
      value={selected ?? ''}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">This computer</option>
      {selected && !machines.some((machine) => machine.id === selected) && (
        <option value={selected} disabled>
          Machine unavailable
        </option>
      )}
      {machines.map((machine) => (
        <option key={machine.id} value={machine.id} disabled={machine.unavailable !== undefined}>
          {machine.name}
          {machine.unavailable ? ` · ${machine.unavailable}` : ''}
        </option>
      ))}
    </select>
  );
}
