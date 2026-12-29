import { personAsks } from '../bridge';
import { Waiting } from '../loading/loading';
import type { SettingsTarget } from './settings-target';

export function SettingsMachineState({
  target,
  onOpenMachine,
}: {
  target: SettingsTarget;
  onOpenMachine(): void;
}) {
  const { state, machine } = target;
  if (!machine || state.kind === 'ready') return null;
  const tryAgain = () => {
    personAsks(machine.machineId);
    target.reload();
  };
  switch (state.kind) {
    case 'loading':
      return (
        <Waiting kind="settings" label={`Loading settings from ${machine.name}…`} room={100} />
      );
    case 'failed':
      return (
        <div className="settings-machine-state" role="status">
          <span>{state.message}</span>
          <button type="button" className="btn btn--sm" onClick={tryAgain}>
            Try again
          </button>
        </div>
      );
    case 'readonly': {
      const offline = machine.state !== 'up' && machine.state !== 'degraded';
      return (
        <div className="settings-machine-state" role="status">
          <span>{state.reason}</span>
          {/* An offline machine loads by itself when it is back. */}
          {!offline && (
            <button type="button" className="btn btn--sm" onClick={tryAgain}>
              Try again
            </button>
          )}
        </div>
      );
    }
    case 'old':
      return (
        <div className="settings-machine-state" role="status">
          <span>Update Conduit on {machine.name} to manage it here.</span>
          <button type="button" className="btn btn--sm" onClick={onOpenMachine}>
            Open {machine.name}
          </button>
        </div>
      );
  }
}
