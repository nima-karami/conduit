import { createRoot } from 'react-dom/client';
import './appearance/fonts';
import './styles.css';
import { App } from './app';
import { desktopNetwork, initialSettings } from './bridge';
import { installNativeFileDrag } from './drag-drop/native-file-drag';
import { installUnclaimedDropGuard } from './drag-drop/unclaimed-drop-guard';
import { installLoads } from './install-loads';
import { loadEverything } from './on-demand';
import { installPerfProbe } from './perf-probe';
import { markSoftwareRendering } from './rendering-mode';
import { SettingsProvider } from './settings/settings';
import { loadBootFonts } from './terminal/terminal-fonts';

// window.__conduitPerf — responsiveness probe for the stress lane (idle until started).
installPerfProbe();
markSoftwareRendering(document);
installUnclaimedDropGuard(window);
installNativeFileDrag(window);
// The fake shell has no log.
if (window.agentDeck) installLoads();

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');
const root = createRoot(rootEl);
// Terminals measure their cell at construction, so the selected faces load first; the load never
// rejects and gives up on a timer (packages/client/terminal/terminal-fonts.ts).
// All the code comes first too: it is on disk, and nothing may flash in later.
void Promise.all([loadBootFonts(initialSettings), loadEverything()]).then(() =>
  root.render(
    <SettingsProvider>
      <App network={desktopNetwork} />
    </SettingsProvider>,
  ),
);
