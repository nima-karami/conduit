import {
  type ThemeDefinition,
  type ThemeOptions,
  type ThemePick,
  themeOptionValues,
} from '@conduit/workspace/themes';
import { Segmented } from '../components/segmented';
import { stillName } from '../themes/scene';

/** One pick the chosen theme offers: by its pictures, or by its colours. */
export function ThemeOptionPicker({
  theme,
  stored,
  pick: { key, option, value },
  onChange,
}: {
  theme: ThemeDefinition;
  stored: ThemeOptions;
  pick: ThemePick;
  onChange: (next: ThemeOptions) => void;
}) {
  const picked = (choice: string): ThemeOptions => ({
    ...stored,
    [theme.family]: { ...stored[theme.family], [key]: choice },
  });
  const pictures = option.choices.some((choice) => choice.options);
  return (
    <Segmented
      label={option.label}
      fullWidth={pictures}
      size={pictures ? 'picture' : 'small'}
      value={value}
      options={option.choices.map(({ id, label, swatch, options }) => ({
        id,
        label,
        swatch,
        // In the colours it would come back in.
        icon: options && (
          <span
            className="themepic"
            data-still={stillName(themeOptionValues(theme, picked(id)))}
            aria-hidden="true"
          />
        ),
      }))}
      onChange={(choice) => onChange(picked(choice))}
    />
  );
}
