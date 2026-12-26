import { useRef } from 'react';
import { useSegmentFill } from './segmented-fill';

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  useSegmentFill(groupRef, value);
  return (
    <div ref={groupRef} className="seg">
      {options.map((o) => (
        <button
          key={o.id}
          className={`seg__btn ${value === o.id ? 'seg__btn--active' : ''}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
