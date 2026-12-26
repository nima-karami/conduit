import { SelectField } from '../components/select-field';
import type { MachineChoice } from '../folder-browser/machine-choices';
import { DIALOG_STR } from './new-session-strings';

const HERE = '';

export function NewSessionMachine({
  machines,
  selected,
  here,
  disabled,
  onChange,
}: {
  machines: readonly MachineChoice[];
  selected: string | null;
  /** False in a browser, which has no computer of its own to start on. */
  here: boolean;
  disabled: boolean;
  onChange(machineId: string | null): void;
}) {
  if (machines.length === 0 && selected === null) return null;
  const gone = selected !== null && !machines.some((machine) => machine.id === selected);
  return (
    <section className="ns__section">
      <span className="ns__label">{DIALOG_STR.machine}</span>
      <SelectField
        ariaLabel={DIALOG_STR.machine}
        value={selected ?? HERE}
        disabled={disabled}
        options={[
          ...(here ? [{ value: HERE, label: DIALOG_STR.thisComputer }] : []),
          ...(gone ? [{ value: selected, label: DIALOG_STR.machineGone, disabled: true }] : []),
          ...machines.map(({ id, name, unavailable }) => ({
            value: id,
            label: name,
            detail: unavailable,
            disabled: unavailable !== undefined,
          })),
        ]}
        onChange={(id) => onChange(id === HERE ? null : id)}
      />
    </section>
  );
}
