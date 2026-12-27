import { FULL_PERCENT } from '@conduit/protocol/network/freest-machine';
import type { MachineLoad } from '@conduit/protocol/network/machine-facts';
import { MACHINES_STR } from './machines-strings';
import './load-bar.css';

const GB = 1024 ** 3;
const gigabytes = (bytes: number) => (bytes / GB).toFixed(bytes < GB ? 1 : 0);

export const memoryPercent = (load: MachineLoad) => (load.memoryUsed * 100) / load.memoryTotal;
export const memoryText = (load: MachineLoad) =>
  MACHINES_STR.memory(gigabytes(load.memoryUsed), gigabytes(load.memoryTotal));

/** A share and its number. The number is what is read out; the bar only pictures it. */
export function LoadBar({ percent, value }: { percent: number; value: string }) {
  return (
    <span className={`load-bar${percent > FULL_PERCENT ? ' load-bar--full' : ''}`}>
      <span className="load-bar__track" aria-hidden>
        <span className="load-bar__fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="load-bar__value">{value}</span>
    </span>
  );
}
