import type { SettingsTarget } from '../settings-target';

export function SettingsMachineState({
  target,
  hasValues,
  onConnect,
  onUpdate,
}: {
  target: SettingsTarget;
  hasValues: boolean;
  onConnect(): void;
  onUpdate(): void;
}) {
  const { state, machine } = target;
  if (!machine || state.kind === 'ready') return null;
  switch (state.kind) {
    case 'loading':
      return (
        <div className="settings-machine-state settings-machine-state--loading" role="status">
          <span>Loading settings from {machine.name}…</span>
          <div className="settings-machine-placeholder" aria-hidden="true" />
          <div className="settings-machine-placeholder" aria-hidden="true" />
        </div>
      );
    case 'failed':
      return (
        <div className="settings-machine-state" role="status">
          <span>{state.message}</span>
          <button type="button" className="btn btn--sm" onClick={target.reload}>
            Try again
          </button>
        </div>
      );
    case 'readonly': {
      const offline = machine.state !== 'up' && machine.state !== 'degraded';
      return (
        <div className="settings-machine-state" role="status">
          <span>
            {offline && !hasValues ? `Reconnect to see ${machine.name}’s settings.` : state.reason}
          </span>
          <button
            type="button"
            className="btn btn--sm"
            onClick={offline ? onConnect : target.reload}
          >
            {offline ? 'Reconnect' : 'Try again'}
          </button>
        </div>
      );
    }
    case 'old':
      return (
        <div className="settings-machine-state" role="status">
          <span>Update Conduit on {machine.name} to manage it here.</span>
          <button type="button" className="btn btn--sm" onClick={onUpdate}>
            Update
          </button>
        </div>
      );
  }
}
