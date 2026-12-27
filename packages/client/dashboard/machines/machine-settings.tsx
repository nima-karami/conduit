import { useId, useRef, useState } from 'react';
import { personAsks } from '../../bridge';
import { ConfirmDialog } from '../../components/confirm-dialog';
import { ModalLayer } from '../../components/modal-layer';
import { Toggle } from '../../components/toggle';
import { useFocusTrap } from '../../overlays/use-focus-trap';
import { useNetworkStore } from '../../shell/seams';
import type { OpenMachine } from './machine-list';
import { MACHINES_STR } from './machines-strings';
import type { ChangeMachine, KnownSettings } from './use-machine-settings';
import '../../new-session/new-session.css';

export function MachineSettingsDialog({
  machine,
  settings,
  change: send,
  onClose,
}: {
  machine: OpenMachine;
  settings: KnownSettings;
  change: ChangeMachine;
  onClose(): void;
}) {
  const here = useNetworkStore().thisMachine === machine.id;
  const [failed, setFailed] = useState<Parameters<ChangeMachine>[1] | null>(null);
  const [saving, setSaving] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const startId = useId();
  const remoteId = useId();
  const reasonId = useId();
  const { restoreFocus } = useFocusTrap(frame);
  const close = () => {
    restoreFocus();
    onClose();
  };
  const known = settings.known.get(machine.id);
  const now = known === 'failed' ? undefined : known;
  // The machine may have said this before somebody turned it off elsewhere.
  const remoteAccess = machine.remoteAccess && (now?.remoteAccess ?? true);
  const notSaved =
    failed !== null &&
    failed.to !== (failed.set === 'remoteAccess' ? remoteAccess : now?.[failed.set]);
  // With remote access off a machine answers nobody but itself.
  const onlyThere = !here && !remoteAccess;
  const offline = !machine.online && !onlyThere;

  const change = async (to: Parameters<ChangeMachine>[1]) => {
    setSaving(true);
    setFailed(null);
    if (!(await send(machine.id, to))) setFailed(to);
    setSaving(false);
  };
  return (
    <ModalLayer pops onDismiss={close}>
      <div
        ref={frame}
        className="modal ns machine-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="ns__head">
          <span id={titleId} className="modal__title">
            {MACHINES_STR.settingsOf(machine.name)}
          </span>
        </div>
        <div className="ns__body">
          {/* Null where the system has no way to set it. */}
          {typeof now?.startsWithComputer === 'boolean' && (
            <div className="machine-settings__row">
              <span id={startId}>{MACHINES_STR.startsWithComputer}</span>
              <Toggle
                value={now.startsWithComputer}
                ariaLabel={MACHINES_STR.startsWithComputer}
                disabled={saving || offline}
                onChange={(to) => void change({ set: 'startsWithComputer', to })}
              />
            </div>
          )}
          <div className="machine-settings__row">
            <span id={remoteId}>
              {MACHINES_STR.remoteAccess}
              {(onlyThere || offline) && (
                <small id={reasonId}>
                  {onlyThere
                    ? MACHINES_STR.turnOnAt(machine.name)
                    : MACHINES_STR.isOffline(machine.name)}
                </small>
              )}
            </span>
            <Toggle
              value={remoteAccess}
              ariaLabel={MACHINES_STR.remoteAccess}
              describedBy={onlyThere || offline ? reasonId : undefined}
              disabled={saving || onlyThere || offline || now === undefined}
              onChange={(to) =>
                to || here ? void change({ set: 'remoteAccess', to }) : setTurningOff(true)
              }
            />
          </div>
        </div>
        {(notSaved || (known === 'failed' && !onlyThere && !offline)) && (
          <div className="ns__error" role="alert">
            {notSaved ? MACHINES_STR.saveFailed : MACHINES_STR.settingsFailed}
            {!notSaved && (
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  personAsks(machine.id);
                  void settings.read(machine.id);
                }}
              >
                {MACHINES_STR.tryAgain}
              </button>
            )}
          </div>
        )}
        <div className="modal__foot">
          <button type="button" className="btn" onClick={close}>
            {MACHINES_STR.close}
          </button>
        </div>
        {turningOff && (
          <ConfirmDialog
            state={{
              title: MACHINES_STR.turnOff.title(machine.name),
              message: MACHINES_STR.turnOff.message(machine.name),
              confirmLabel: MACHINES_STR.turnOff.confirm,
              danger: true,
              focusCancel: true,
              onConfirm: () => void change({ set: 'remoteAccess', to: false }),
            }}
            onClose={() => setTurningOff(false)}
          />
        )}
      </div>
    </ModalLayer>
  );
}
