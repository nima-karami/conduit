import { globalsFromUrl, settingsFor } from '../lib/globals';
import { installStoryHost } from './story-host';

installStoryHost(settingsFor(globalsFromUrl(location.search)));
