/** Native colour picker + the hex value, kept in sync. Emits `#rrggbb` (lowercase). */
export function ColorField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="colorfield">
      <input
        className="colorfield__swatch"
        type="color"
        value={value}
        aria-label="Code block background colour"
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="colorfield__hex">{value.toUpperCase()}</span>
    </div>
  );
}
