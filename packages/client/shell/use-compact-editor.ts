import { useState } from 'react';
import type { AppNavigation } from './navigation';
import type { PhoneTab } from './seams';
import { useEditorDrawer } from './use-editor-drawer';
import type { WindowSize } from './window-size';

export function useCompactEditor(size: WindowSize, app: AppNavigation) {
  const { navigation } = app;
  const place = navigation.place;
  const narrow = size === 'narrow';
  const drawers = useEditorDrawer(narrow, place.view === 'editor');
  const surface =
    size === 'phone' ? (place.view === 'editor' ? (place.phone ?? 'agents') : 'agents') : undefined;
  const page = surface === 'document' ? surface : undefined;
  const tab = surface === 'agents' || surface === 'document' ? undefined : surface;
  const explorer = tab && tab !== 'terminal' ? tab : undefined;
  const [rememberedExplorer, rememberExplorer] = useState<typeof explorer>();
  if (explorer && explorer !== rememberedExplorer) rememberExplorer(explorer);
  return {
    narrow,
    drawers,
    surface,
    tab,
    page,
    explorer,
    explorerMounted: !!rememberedExplorer,
    explorerTab: surface ? (explorer ?? rememberedExplorer) : undefined,
    back() {
      if (app.canBack) navigation.back();
      else navigation.go({ view: 'editor', session: null, phone: 'agents' });
    },
    pick(phone: PhoneTab) {
      if (place.view === 'editor') navigation.go({ ...place, phone });
    },
  };
}
