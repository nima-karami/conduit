import { useContext } from 'react';
import { ControlHint, ControlName } from './toggle';

export function Slider({
  min,
  max,
  step,
  value,
  onChange,
  format,
  ariaLabel,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
  ariaLabel?: string;
}) {
  const name = useContext(ControlName);
  const hint = useContext(ControlHint);
  // The track fills up to the thumb (5c/5f), which a native range input cannot express —
  // the ratio has to reach CSS as a value.
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="range-slider" style={{ '--slider-fill': `${pct}%` } as React.CSSProperties}>
      <input
        className="range-slider__range"
        type="range"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : name}
        aria-describedby={hint}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="range-slider__val">{format(value)}</span>
    </div>
  );
}
