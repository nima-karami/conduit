import { Segmented } from '../components/segmented';
import { type SectionHeader, useNavigation } from './seams';

export function HeaderTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: NonNullable<SectionHeader['tabs']>;
}) {
  const { go } = useNavigation();
  return (
    <Segmented
      variant="tabs"
      className="dash__headtabs"
      label={label}
      value={tabs.selected}
      options={tabs.items}
      onChange={(id) => {
        const tab = tabs.items.find((item) => item.id === id);
        if (tab) go(tab.place);
      }}
    />
  );
}
