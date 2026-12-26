import { useRef } from 'react';
import { useSurface } from '../motion/surfaces';
import type { GroupIndex } from './doc-groups';
import { EditorGroupContext } from './editor-group-context';
import { groupPanel } from './group-surfaces';
import { SPLIT_COPY } from './split-editor-copy';

export function EditorGroupPane({
  group,
  hidden,
  active,
  tabs,
  top,
  children,
  onFocusGroup,
}: {
  group: GroupIndex;
  hidden?: boolean;
  active: boolean;
  tabs: React.ReactNode;
  top?: React.ReactNode;
  children: React.ReactNode;
  onFocusGroup: (g: GroupIndex) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useSurface(body, groupPanel(group));
  return (
    <section
      className="editor-group"
      hidden={hidden}
      role="group"
      aria-label={SPLIT_COPY.groupLabel(group, active)}
      data-group={group}
      data-active={active || undefined}
      onPointerDownCapture={() => onFocusGroup(group)}
      onFocusCapture={() => onFocusGroup(group)}
    >
      {tabs}
      {top !== undefined && <div className="editor-group__top">{top}</div>}
      <div
        ref={body}
        className="editor-group__body"
        data-under-top={top !== undefined || undefined}
        tabIndex={-1}
      >
        <EditorGroupContext.Provider value={group}>{children}</EditorGroupContext.Provider>
      </div>
    </section>
  );
}
