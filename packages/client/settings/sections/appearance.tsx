import type { AppSettings } from '@conduit/workspace/settings';
import { themeById, themePicks } from '@conduit/workspace/themes';
import { Maximize2 } from 'lucide-react';
import { useId, useSyncExternalStore } from 'react';
import { MONO_FONTS } from '../../appearance/themes';
import { Segmented } from '../../components/segmented';
import { SelectField } from '../../components/select-field';
import { Slider } from '../../components/slider';
import { Toggle } from '../../components/toggle';
import { motionLevel, onMotionLevelChange } from '../../motion/allowed';
import { ColorField } from '../color-field';
import { Section, useSavedField } from '../rows';
import type { SettingGroup } from '../setting-groups';
import { ThemeOptionPicker } from '../theme-options';

type Props = {
  settings: AppSettings;
  update(patch: Partial<AppSettings>): void;
  openBackground?: (trigger: HTMLButtonElement) => void;
};

function Animations({ update }: Pick<Props, 'update'>) {
  const motion = useSyncExternalStore(onMotionLevelChange, motionLevel);
  return <Toggle value={motion === 'full'} onChange={(animations) => update({ animations })} />;
}

function FontSizeField({
  value,
  name,
  change,
}: {
  value: number;
  name: string;
  change(value: number): void;
}) {
  const id = useId();
  const field = useSavedField({
    value: String(value),
    validate(next) {
      const size = Number(next);
      return /^\d+$/.test(next) && size >= 8 && size <= 32;
    },
    save(next) {
      change(Number(next));
      return true;
    },
    failed: `Could not save ${name.toLowerCase()}.`,
  });
  return (
    <Section id={id} title={name} status={field['aria-invalid'] && '8 to 32'}>
      <span className="settings-field-face">
        <input
          className="ns-input settings-app-size"
          aria-label={name}
          aria-describedby={field['aria-invalid'] ? `${id}-status` : undefined}
          inputMode="numeric"
          {...field}
        />
      </span>
    </Section>
  );
}

function ResetAppearance({
  label,
  focus,
  onReset,
}: {
  label: string;
  focus: string;
  onReset(): void;
}) {
  return (
    <button
      type="button"
      className="btn btn--sm"
      aria-label={label}
      onClick={(event) => {
        event.currentTarget.parentElement?.querySelector<HTMLElement>(focus)?.focus();
        onReset();
      }}
    >
      Reset
    </button>
  );
}

export function appearanceGroups({ settings, update, openBackground }: Props): SettingGroup[][] {
  const theme = themeById(settings.theme);
  return [
    [
      {
        title: '',
        rows: themePicks(theme, settings.themeOptions).map((pick) => {
          const pictures = pick.option.choices.some((choice) => choice.options);
          return {
            name: pictures ? 'Background' : pick.option.label,
            words: pictures ? ['theme', 'wallpaper'] : ['accent', 'colour'],
            className: pictures ? 'settings-app-background-control' : 'settings-app-color-control',
            control: (
              <>
                <ThemeOptionPicker
                  theme={theme}
                  stored={settings.themeOptions}
                  pick={pick}
                  onChange={(themeOptions) => update({ themeOptions })}
                />
                {pictures && openBackground && (
                  <button
                    className="iconbtn settings-background-trigger"
                    type="button"
                    aria-label="View background"
                    title="View background"
                    onClick={(event) => openBackground(event.currentTarget)}
                  >
                    <Maximize2 size={14} />
                  </button>
                )}
              </>
            ),
          };
        }),
      },
      {
        title: 'Text',
        rows: [
          {
            name: 'Monospace font',
            control: (
              <>
                <SelectField
                  ariaLabel="Monospace font"
                  value={settings.fontMono}
                  options={MONO_FONTS.map(({ id, label }) => ({ value: id, label }))}
                  onChange={(fontMono) =>
                    update({ fontMono, fontMonoPinned: fontMono !== theme.fontMono })
                  }
                />
                {settings.fontMono !== theme.fontMono && (
                  <ResetAppearance
                    label="Reset monospace font"
                    focus='[aria-label="Monospace font"]'
                    onReset={() => update({ fontMono: theme.fontMono, fontMonoPinned: false })}
                  />
                )}
              </>
            ),
          },
          {
            name: 'Interface size',
            words: ['font size'],
            control: (
              <Segmented
                label="Interface size"
                size="small"
                value={settings.fontSize}
                options={[
                  { id: 'small', label: 'S', name: 'Small' },
                  { id: 'medium', label: 'M', name: 'Medium' },
                  { id: 'large', label: 'L', name: 'Large' },
                  { id: 'xlarge', label: 'XL', name: 'Extra large' },
                ]}
                onChange={(fontSize) => update({ fontSize })}
              />
            ),
          },
          {
            name: 'Editor size',
            whole: true,
            words: ['font size', 'zoom'],
            control: (
              <FontSizeField
                name="Editor size"
                value={settings.editorFontSize}
                change={(editorFontSize) => update({ editorFontSize })}
              />
            ),
          },
          {
            name: 'Terminal size',
            whole: true,
            words: ['font size', 'zoom'],
            control: (
              <FontSizeField
                name="Terminal size"
                value={settings.terminalFontSize}
                change={(terminalFontSize) => update({ terminalFontSize })}
              />
            ),
          },
          {
            name: 'Density',
            control: (
              <Segmented
                label="Density"
                size="small"
                value={settings.density}
                options={[
                  { id: 'comfortable', label: 'Comfortable' },
                  { id: 'compact', label: 'Compact' },
                ]}
                onChange={(density) => update({ density })}
              />
            ),
          },
        ],
      },
    ],
    [
      {
        title: 'Code and terminal background',
        rows: [
          {
            name: 'Color',
            words: ['code surface', 'terminal background'],
            control: (
              <>
                <ColorField
                  value={settings.surfaceColor}
                  onChange={(surfaceColor) =>
                    update({
                      surfaceColor,
                      surfaceColorPinned: surfaceColor !== theme.surfaceColor,
                    })
                  }
                />
                {settings.surfaceColor.toLowerCase() !== theme.surfaceColor.toLowerCase() && (
                  <ResetAppearance
                    label="Reset background color"
                    focus='[aria-label="Background color, hex"]'
                    onReset={() =>
                      update({ surfaceColor: theme.surfaceColor, surfaceColorPinned: false })
                    }
                  />
                )}
              </>
            ),
          },
          {
            name: 'Opacity',
            words: ['code opacity'],
            control: (
              <Slider
                min={0}
                max={100}
                step={1}
                value={Math.round(settings.codeOpacity * 100)}
                format={(value) => `${value}%`}
                onChange={(value) => update({ codeOpacity: value / 100 })}
              />
            ),
          },
        ],
      },
      {
        title: 'Motion',
        rows: [
          {
            name: 'Animations',
            words: ['motion', 'reduce motion'],
            control: <Animations update={update} />,
          },
        ],
      },
    ],
  ];
}
