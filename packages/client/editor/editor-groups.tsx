import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Divider } from '../components/divider';
import type { CenterLayout, GroupIndex, GroupView } from './doc-groups';
import type { OpenDoc } from './docs';
import { splitRatioBounds } from './editor-split';
import { SPLIT_COPY } from './split-editor-copy';
import {
  acceptTabDrop,
  currentTabDrag,
  dropHitZone,
  EDGE_ZONE_FRACTION,
  endTabDrag,
  subscribeTabDrag,
  type TabDrag,
  tabDragOf,
} from './tab-drag';

const HALF = 0.5;

type DropKind = 'group' | 'edge';

/** What a tab drop at `clientX` over group `g`'s body does (spec §2.4 flows 3–4). */
function dropKindAt(
  drag: TabDrag,
  g: GroupIndex,
  split: boolean,
  zone: HTMLElement,
  clientX: number,
): DropKind | null {
  if (drag.group !== g) return 'group';
  if (split) return null;
  const box = zone.getBoundingClientRect();
  return clientX >= box.right - box.width * EDGE_ZONE_FRACTION ? 'edge' : null;
}

export function EditorGroups({
  layout,
  singleGroup,
  ratio,
  onRatioCommit,
  renderGroup,
  webDocs,
  webPlacement,
  renderWeb,
  onFocusGroup,
  onMoveTab,
  terminalGroup,
}: {
  layout: CenterLayout;
  singleGroup?: GroupIndex;
  ratio: number;
  onRatioCommit: (r: number) => void;
  renderGroup: (view: GroupView) => React.ReactNode;
  webDocs: readonly OpenDoc[];
  webPlacement: (id: string) => { group: GroupIndex; visible: boolean } | null;
  renderWeb: (doc: OpenDoc, onGuestFocus: () => void) => React.ReactNode;
  onFocusGroup: (g: GroupIndex) => void;
  onMoveTab: (id: string, toGroup: GroupIndex, beforeId: string | null, duplicate: boolean) => void;
  terminalGroup: GroupIndex | null;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [liveRatio, setLiveRatio] = useState(ratio);
  useEffect(() => setLiveRatio(ratio), [ratio]);
  // Stable per group, so a web view's listeners don't rebind on every render.
  const focusGroupOf = useMemo<Record<GroupIndex, () => void>>(
    () => ({ 1: () => onFocusGroup(1), 2: () => onFocusGroup(2) }),
    [onFocusGroup],
  );
  const tabDrag = useSyncExternalStore(subscribeTabDrag, currentTabDrag, currentTabDrag);
  const [over, setOver] = useState<{ group: GroupIndex; kind: DropKind } | null>(null);
  useEffect(() => {
    if (tabDrag === null) setOver(null);
  }, [tabDrag]);

  const split = singleGroup === undefined && layout.groups.length === 2;
  const r = split ? liveRatio : 1;
  const columns = split ? `minmax(0, ${r}fr) auto minmax(0, ${1 - r}fr)` : 'minmax(0, 1fr)';

  /** The width the two fr columns share: the grid's, less the divider's own column. */
  const dividerRange = () => {
    const grid = gridRef.current;
    const gap = grid?.querySelector<HTMLElement>(':scope > .editorgroups__divider');
    const width = (grid?.clientWidth ?? 0) - (gap?.offsetWidth ?? 0);
    const [least, most] = splitRatioBounds(width);
    return { least, most, unit: width || 1 };
  };

  return (
    <div
      ref={gridRef}
      className="editorgroups"
      data-split={split || undefined}
      data-single-group={singleGroup}
      style={{ gridTemplateColumns: columns }}
    >
      {layout.groups.map((view) => renderGroup(view))}
      {split && (
        <Divider
          className="editorgroups__divider"
          label={SPLIT_COPY.divider}
          grows="right"
          format="percent"
          value={liveRatio}
          standard={HALF}
          holdAt={HALF}
          range={dividerRange}
          onChange={setLiveRatio}
          onCommit={onRatioCommit}
        />
      )}
      {tabDrag !== null &&
        layout.groups.map(({ group: g }) => {
          const hit = dropHitZone(tabDrag, g, split, terminalGroup === g);
          if (hit === 'none') return null;
          const kind = over?.group === g ? over.kind : null;
          return (
            <div
              key={`drop-${g}`}
              className={`editorgroups__drop${kind === 'edge' ? ' editorgroups__drop--edge' : ''}`}
              data-group={g}
              data-over={kind ?? undefined}
              data-hit={hit}
              onDragOver={(e) => {
                const drag = tabDragOf(e);
                const next = drag && dropKindAt(drag, g, split, e.currentTarget, e.clientX);
                if (next) acceptTabDrop(e);
                setOver(next ? { group: g, kind: next } : null);
              }}
              onDragLeave={() => setOver((o) => (o?.group === g ? null : o))}
              onDrop={(e) => {
                const drag = tabDragOf(e);
                if (!drag) return;
                e.preventDefault();
                const kind = dropKindAt(drag, g, split, e.currentTarget, e.clientX);
                endTabDrag();
                if (kind) onMoveTab(drag.id, kind === 'edge' ? 2 : g, null, e.ctrlKey);
              }}
            >
              {hit === 'edge' && (
                <div
                  className="editorgroups__dropedge"
                  style={{ width: `${EDGE_ZONE_FRACTION * 100}%` }}
                />
              )}
            </div>
          );
        })}
      {webDocs.map((doc) => {
        const placement = webPlacement(doc.id);
        if (!placement) return null;
        const focusGroup = focusGroupOf[placement.group];
        return (
          // see split-editor plan P7: a direct child of the grid for its whole life, never reparented.
          <div
            key={doc.id}
            className="webhost"
            data-group={placement.group}
            hidden={!placement.visible}
            onFocusCapture={focusGroup}
            onPointerDownCapture={focusGroup}
          >
            {renderWeb(doc, focusGroup)}
          </div>
        );
      })}
    </div>
  );
}
