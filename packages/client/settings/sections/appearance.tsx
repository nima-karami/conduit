import type {
  AppSettings,
  AutoSaveMode,
  Density,
  FontSize,
  HtmlDefaultView,
  IconPack,
} from '@conduit/workspace/settings';
import { AUTO_SAVE_MODES } from '@conduit/workspace/settings';
import { themeById, themePicks } from '@conduit/workspace/themes';
import { Fragment } from 'react';
import { MONO_FONTS, UI_FONTS } from '../../appearance/themes';
import { Segmented } from '../../components/segmented';
import { SelectField } from '../../components/select-field';
import { Slider } from '../../components/slider';
import { Toggle } from '../../components/toggle';
import { AUTO_SAVE_COPY } from '../../editor/auto-save-copy';
import { AgentRowPreview } from '../../sessions/session-card';
import { APPEARANCE_SECTIONS, type AppearanceControlId } from '../appearance-sections';
import { AutoSaveDelayField } from '../auto-save-delay-field';
import { ColorField } from '../color-field';
import { PinNote, Section, SetGroup } from '../rows';
import { ThemeOptionPicker } from '../theme-options';

export function Appearance({
  settings,
  update,
}: {
  settings: AppSettings;
  update: (p: Partial<AppSettings>) => void;
}) {
  const themeDef = themeById(settings.theme);

  // Routes a control id into its section; the controls keep their own labels/bindings.
  const renderControl = (id: AppearanceControlId): React.ReactNode => {
    switch (id) {
      case 'theme':
        return themePicks(themeDef, settings.themeOptions).map((pick) => (
          <Section key={pick.option.id} title={pick.option.label}>
            <ThemeOptionPicker
              theme={themeDef}
              stored={settings.themeOptions}
              pick={pick}
              onChange={(themeOptions) => update({ themeOptions })}
            />
          </Section>
        ));
      case 'fontUi':
        return (
          <Section key={id} title="Interface font">
            <SelectField
              ariaLabel="Interface font"
              value={settings.fontUi}
              options={UI_FONTS.map((f) => ({ value: f.id, label: f.label }))}
              onChange={(v) => update({ fontUi: v })}
            />
            <PinNote
              pinned={settings.fontUiPinned}
              onFollow={() => update({ fontUi: themeDef.fontUi, fontUiPinned: false })}
            />
          </Section>
        );
      case 'fontMono':
        return (
          <Section key={id} title="Monospace font">
            <SelectField
              ariaLabel="Monospace font"
              value={settings.fontMono}
              options={MONO_FONTS.map((f) => ({ value: f.id, label: f.label }))}
              onChange={(v) => update({ fontMono: v })}
            />
            <PinNote
              pinned={settings.fontMonoPinned}
              onFollow={() => update({ fontMono: themeDef.fontMono, fontMonoPinned: false })}
            />
          </Section>
        );
      case 'fontSize':
        return (
          <Section key={id} title="Interface font size">
            <Segmented<FontSize>
              label="Interface font size"
              value={settings.fontSize}
              options={[
                { id: 'small', label: 'S' },
                { id: 'medium', label: 'M' },
                { id: 'large', label: 'L' },
                { id: 'xlarge', label: 'XL' },
              ]}
              onChange={(v) => update({ fontSize: v })}
            />
          </Section>
        );
      case 'density':
        return (
          <Section key={id} title="Density">
            <Segmented<Density>
              label="Density"
              value={settings.density}
              options={[
                { id: 'comfortable', label: 'Comfortable' },
                { id: 'compact', label: 'Compact' },
              ]}
              onChange={(v) => update({ density: v })}
            />
          </Section>
        );
      case 'surfaceColor':
        return (
          <Section key={id} title="Code surface" hint="Tint behind editor and diff bodies">
            <ColorField
              value={settings.surfaceColor}
              onChange={(v) => update({ surfaceColor: v })}
            />
            <PinNote
              pinned={settings.surfaceColorPinned}
              onFollow={() =>
                update({ surfaceColor: themeDef.surfaceColor, surfaceColorPinned: false })
              }
            />
          </Section>
        );
      case 'codeOpacity':
        return (
          <Section key={id} title="Code opacity" hint="Lower lets the panel show through">
            <Slider
              min={0}
              max={100}
              step={1}
              value={Math.round(settings.codeOpacity * 100)}
              format={(n) => (n === 100 ? '1.0' : `.${String(n).padStart(2, '0')}`)}
              onChange={(n) => update({ codeOpacity: n / 100 })}
            />
          </Section>
        );
      case 'iconPack':
        return (
          <Section key={id} title="File icons">
            <Segmented<IconPack>
              label="File icons"
              value={settings.iconPack}
              options={[
                { id: 'none', label: 'None' },
                { id: 'minimal', label: 'Minimal' },
                { id: 'colored', label: 'Colored' },
              ]}
              onChange={(v) => update({ iconPack: v })}
            />
            <PinNote
              pinned={settings.iconPackPinned}
              onFollow={() => update({ iconPack: themeDef.iconPack, iconPackPinned: false })}
            />
          </Section>
        );
      case 'sessionCard':
        return <AgentRowSection key={id} />;
    }
  };

  return (
    <>
      {APPEARANCE_SECTIONS.map((sec) => (
        <SetGroup key={sec.id} title={sec.title}>
          {sec.controls.map(renderControl)}
        </SetGroup>
      ))}
      <SetGroup title="Motion">
        <Section title="Animations">
          <Toggle
            value={settings.animationsEnabled}
            onChange={(v) => update({ animationsEnabled: v })}
          />
        </Section>
        <Section title="Reduce motion">
          <Toggle
            value={settings.reduceMotion}
            disabled={!settings.animationsEnabled}
            onChange={(v) => update({ reduceMotion: v })}
          />
        </Section>
      </SetGroup>
    </>
  );
}

/** The agent row has no configurable fields any more (spec §6); this shows what one looks like. */
function AgentRowSection() {
  return (
    <section className="set set--col">
      <div className="set__label">
        <span className="set__title">Agent row</span>
      </div>
      <div className="cardcfg">
        <div className="cardcfg__preview">
          <span className="cardcfg__previewlabel">Preview</span>
          <AgentRowPreview />
        </div>
      </div>
    </section>
  );
}
