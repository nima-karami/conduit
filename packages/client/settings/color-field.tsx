import { useSavedField } from './rows';
import './color-field.css';

/** Both controls share the same saved surface color. */
export function ColorField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const field = useSavedField({
    value,
    save(next) {
      const normalized = next.startsWith('#') ? next : `#${next}`;
      if (!/^#[0-9a-f]{6}$/i.test(normalized)) return false;
      onChange(normalized.toLowerCase());
      return true;
    },
    failed: 'Enter a color such as #060608.',
  });
  return (
    <div className="colorfield">
      <label className="colorfield__sample">
        <input
          className="colorfield__swatch"
          type="color"
          value={value}
          aria-label="Background color"
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <input
        className="ns-input settings-app-size"
        aria-label="Background color, hex"
        maxLength={7}
        spellCheck={false}
        {...field}
      />
    </div>
  );
}
