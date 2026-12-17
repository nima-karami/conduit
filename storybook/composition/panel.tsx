import * as React from 'react';
import { Button } from 'storybook/internal/components';
import { useChannel, useStorybookState } from 'storybook/manager-api';
import { styled } from 'storybook/theming/emotion';
import {
  COMPOSITION_LIST,
  COMPOSITION_OUTLINE,
  COMPOSITION_REQUEST,
  type CompositionList,
} from './events';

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
  const { storyId } = useStorybookState();
  const [list, setList] = React.useState<CompositionList>();
  const [selected, setSelected] = React.useState<{ storyId: string; id: string }>();
  const emit = useChannel({ [COMPOSITION_LIST]: setList });
  React.useEffect(() => {
    if (storyId) emit(COMPOSITION_REQUEST, storyId);
  }, [emit, storyId]);

  if (!list || list.storyId !== storyId) return <Message>Reading the screen…</Message>;
  if (!list.items.length) return <Message>No components found</Message>;

  return (
    <List role="list">
      {list.items.map((item) => {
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
                emit(COMPOSITION_OUTLINE, { storyId, id: pressed ? null : item.id });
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
  );
}
