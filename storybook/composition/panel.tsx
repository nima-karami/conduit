import * as React from 'react';
import { Button, Form } from 'storybook/internal/components';
import { useChannel, useStorybookApi, useStorybookState } from 'storybook/manager-api';
import { styled } from 'storybook/theming/emotion';
import {
  COMPOSITION_LIST,
  COMPOSITION_OUTLINE,
  COMPOSITION_PANEL,
  COMPOSITION_READY,
  COMPOSITION_REQUEST,
  type CompositionList,
  type CompositionSubscription,
} from './events';
import { filterComposition } from './model';

const List = styled.ul({
  listStyle: 'none',
  margin: 0,
  padding: '4px 12px',
});

const Row = styled.li(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  paddingBlock: 4,
  borderBottom: `1px solid ${theme.appBorderColor}`,
}));

const Message = styled.p({ margin: 12 });

export function CompositionPanel() {
  const { storyId, layout } = useStorybookState();
  const { getSelectedPanel } = useStorybookApi();
  const active = layout.showPanel && getSelectedPanel() === COMPOSITION_PANEL;
  const [filter, setFilter] = React.useState('');
  const [list, setList] = React.useState<CompositionList>();
  const [selected, setSelected] = React.useState<{ storyId: string; id: string }>();
  const subscription = React.useRef<CompositionSubscription | undefined>(undefined);
  const emit = useChannel({
    [COMPOSITION_LIST]: setList,
    [COMPOSITION_READY]: (id: string) => {
      if (subscription.current?.storyId === id) emit(COMPOSITION_REQUEST, subscription.current);
    },
  });
  React.useEffect(() => {
    if (!storyId || !active) return;
    const request = { storyId, active, id: null };
    subscription.current = request;
    emit(COMPOSITION_REQUEST, request);
    return () => {
      subscription.current = undefined;
      setSelected(undefined);
      setList(undefined);
      emit(COMPOSITION_REQUEST, { ...request, active: false });
    };
  }, [emit, storyId, active]);

  if (!list || list.storyId !== storyId)
    return <Message role="status">Reading the screen…</Message>;
  if (!list.items.length) return <Message role="status">No components found</Message>;

  const items = filterComposition(list.items, filter);
  return (
    <>
      <Message as="div">
        <label>
          Filter components{' '}
          <Form.Input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
        </label>
      </Message>
      {items.length === 0 && <Message role="status">No matching components</Message>}
      <List role="list">
        {items.map((item) => {
          const pressed = selected?.storyId === storyId && selected?.id === item.id;
          return (
            <Row key={item.id}>
              <Button
                type="button"
                size="small"
                variant={pressed ? 'solid' : 'ghost'}
                ariaLabel={false}
                aria-pressed={pressed}
                onClick={() => {
                  setSelected(pressed ? undefined : { id: item.id, storyId });
                  const id = pressed ? null : item.id;
                  if (subscription.current) subscription.current = { ...subscription.current, id };
                  emit(COMPOSITION_OUTLINE, { storyId, id });
                }}
              >
                {item.name} ({item.count})
              </Button>
              {item.storyId ? (
                <a href={`?path=/story/${item.storyId}`} aria-label={`Open ${item.name} stories`}>
                  Open stories
                </a>
              ) : (
                <span>No story yet</span>
              )}
            </Row>
          );
        })}
      </List>
    </>
  );
}
