import {
  type ThemeDefinition,
  type ThemeOptions,
  themeOptionValues,
} from '@conduit/workspace/themes';
import { SegmentedRadios } from '../components/segmented-radios';

/** The picks the chosen theme offers, under its picture. Most themes offer none. */
export function ThemeOptionPickers({
  theme,
  stored,
  labelled = true,
  onChange,
}: {
  theme: ThemeDefinition;
  stored: ThemeOptions;
  /** False where the row around it already names the pick. */
  labelled?: boolean;
  onChange: (next: ThemeOptions) => void;
}) {
  const values = themeOptionValues(theme, stored);
  return theme.options.map((option) => (
    <div key={option.id} className="themeopt">
      {labelled && <span className="themeopt__label">{option.label}</span>}
      <SegmentedRadios
        label={option.label}
        className="seg--sm"
        value={values[option.id]}
        options={option.choices.map(({ id, label, swatch }) => ({ id, label, swatch }))}
        onChange={(choice) =>
          onChange({ ...stored, [theme.family]: { ...stored[theme.family], [option.id]: choice } })
        }
      />
    </div>
  ));
}
