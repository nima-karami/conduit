import { useState } from 'react';
import { Toggle } from '../../components/toggle';
import { MCP_STR } from '../../messages/conduit-mcp-strings';
import { useSettingsTarget, useSettingsTargetDetail } from '../settings-target';
import { SettingFeedback } from './machine';

/** Turning it off takes the tools from every agent at once, so that takes a second press. */
export function ToolsSwitch({ serverConnected }: { serverConnected: boolean }) {
  const target = useSettingsTarget();
  const { hasValues } = useSettingsTargetDetail();
  const [armed, setArmed] = useState(false);
  if (
    target.state.kind === 'old' ||
    !hasValues ||
    (target.mcp.state?.policy && !target.mcp.state.policy.batchEdits)
  )
    return null;
  const on = target.values.conduitMcp;
  const disabled = target.machine
    ? target.state.kind !== 'ready' || target.status('conduitMcp') === 'saving'
    : !serverConnected;
  const press = () => {
    if (on && !armed) return setArmed(true);
    setArmed(false);
    target.set('conduitMcp', !on);
  };
  return (
    <div
      className="settings-tools"
      data-setting={MCP_STR.settingsToggle}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setArmed(false);
      }}
    >
      <span className="settings-tools__label">{MCP_STR.settingsToggle}</span>
      {armed && (
        <button
          type="button"
          className="btn btn--sm btn--danger permission-tools-armed"
          disabled={disabled}
          onClick={press}
        >
          Turn off?
        </button>
      )}
      <Toggle
        value={on}
        ariaLabel={armed ? 'Turn off Conduit tools for agents?' : MCP_STR.settingsToggle}
        disabled={disabled}
        onChange={press}
      />
      {target.machine && <SettingFeedback field="conduitMcp" current={on ? 'On' : 'Off'} />}
    </div>
  );
}

export function ToolsOffHint({ serverConnected = true }: { serverConnected?: boolean }) {
  const target = useSettingsTarget();
  const { hasValues } = useSettingsTargetDetail();
  if (!target.machine && !serverConnected)
    return <p className="settools__hint">Connect to Conduit to change these settings.</p>;
  if ((target.machine && !hasValues) || target.values.conduitMcp) return null;
  return <p className="settools__hint">{MCP_STR.install.masterOffHint}</p>;
}
