import { createElement } from 'react';
import { AddonPanel } from 'storybook/internal/components';
import { addons, types } from 'storybook/manager-api';
import { COMPOSITION_PANEL } from './composition/events';
import { CompositionPanel } from './composition/panel';

addons.register('conduit/composition', () => {
  addons.add(COMPOSITION_PANEL, {
    type: types.PANEL,
    title: 'Composition',
    match: ({ viewMode }) => viewMode === 'story',
    render: ({ active }) =>
      createElement(AddonPanel, {
        active: Boolean(active),
        children: createElement(CompositionPanel),
      }),
  });
});
