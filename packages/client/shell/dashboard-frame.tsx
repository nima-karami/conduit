import { PanelLeft } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { ContextMenu, type MenuState } from '../components/context-menu';
import { useLongPress } from '../dashboard/agents/use-long-press';
import { type DashboardSection, SECTIONS } from '../dashboard/sections';
import { IconPlus } from '../icons';
import { useSlidingFill } from '../motion/sliding-fill';
import { useSurface } from '../motion/surfaces';
import { keepToastsAbove } from '../overlays/toast-side';
import { useOverlayEntry } from '../overlays/use-overlay-entry';
import { DashboardHeader, PhoneHeader, type PhoneTools } from './dashboard-header';
import { DashPanel, PanelPage } from './dashboard-panel';
import { quietPointerFocus } from './dashboard-pointer-focus';
import { DASHBOARD_STR } from './dashboard-strings';
import { type DashboardPlace, placeKey } from './navigation';
import {
  type Place,
  type Section,
  type SectionChild,
  type SectionHeader,
  type SectionId,
  type SectionNav,
  useNavigation,
} from './seams';
import { useMarked } from './use-marked';
import { useWindowSize } from './window-size';
import './dashboard-frame.css';

/** Where a section's own row and the phone's tab lead. */
const top = (section: SectionId): DashboardPlace => ({ view: 'dashboard', section });

const isAt = (place: DashboardPlace, child: SectionChild) =>
  placeKey(child.place) === placeKey(place);

function Count({ count, waiting }: Pick<SectionChild, 'count' | 'waiting'>) {
  return (
    <>
      {waiting !== undefined && waiting > 0 && (
        <span
          className="dash__waiting"
          role="img"
          title={DASHBOARD_STR.waiting(waiting)}
          aria-label={DASHBOARD_STR.waiting(waiting)}
        />
      )}
      {count !== undefined && <span className="dash__count">{count.toLocaleString()}</span>}
    </>
  );
}

/** A place's own actions, asked for with a right click, the menu key or a long press. */
function PlaceButton({
  entry,
  onGo,
  children,
  ...button
}: {
  entry: Pick<SectionChild, 'place' | 'menu'>;
  onGo: (place: Place) => void;
} & Pick<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'tabIndex' | 'aria-current' | 'children'
>) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const press = useLongPress();
  const open = (at: { x: number; y: number }, keyboard: boolean) => {
    if (entry.menu?.length) setMenu({ ...at, keyboard, items: [...entry.menu] });
  };
  return (
    <>
      <button
        type="button"
        {...button}
        onPointerDown={(e) => press.start(e, (at) => open(at, false))}
        onPointerMove={press.move}
        onPointerUp={press.stop}
        onPointerCancel={press.stop}
        onTouchEnd={press.lift}
        onClick={() => {
          if (!press.took()) onGo(entry.place);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          press.stop();
          // The menu key asks at a point of the browser's choosing.
          const { left, bottom } = e.currentTarget.getBoundingClientRect();
          const keyboard = e.button !== 2 && !e.ctrlKey;
          open(keyboard ? { x: left, y: bottom } : { x: e.clientX, y: e.clientY }, keyboard);
        }}
      >
        {children}
      </button>
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </>
  );
}

function NavSection({
  section,
  place,
  onGo,
}: {
  section: DashboardSection;
  place: DashboardPlace;
  onGo: (place: Place) => void;
}) {
  const { count, children, alwaysOpen, add, overlays } = section.useNav();
  const inside = place.section === section.id;
  const open = inside || alwaysOpen === true;
  const child = inside ? children.find((entry) => isAt(place, entry)) : undefined;
  const current = inside && !child;
  return (
    <li>
      <button
        type="button"
        className="dash__item"
        tabIndex={current ? 0 : -1}
        aria-current={current ? 'page' : undefined}
        aria-expanded={children.length > 0 || add ? open : undefined}
        onClick={() => onGo(top(section.id))}
      >
        <span className="dash__icon" aria-hidden>
          {section.icon}
        </span>
        <span className="dash__label">{section.label}</span>
        <Count count={count} />
      </button>
      {open && (children.length > 0 || add) && (
        <ul className="dash__children" data-section={section.id}>
          {children.map((entry) => (
            <li key={entry.id}>
              <PlaceButton
                className="dash__item dash__item--child"
                tabIndex={entry === child ? 0 : -1}
                aria-current={entry === child ? 'page' : undefined}
                entry={entry}
                onGo={onGo}
              >
                <span className="dash__label">{entry.label}</span>
                <Count count={entry.count} waiting={entry.waiting} />
                {entry.badge}
              </PlaceButton>
            </li>
          ))}
          {add && (
            <li>
              <button
                type="button"
                className="dash__item dash__item--child"
                tabIndex={-1}
                onClick={() => add.run()}
              >
                <span className="dash__icon" aria-hidden>
                  <IconPlus size={14} />
                </span>
                <span className="dash__label">{add.label}</span>
              </button>
            </li>
          )}
        </ul>
      )}
      {overlays}
    </li>
  );
}

function moveInNavigation(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('.dash__item')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
  if (next === undefined || at === -1) return;
  e.preventDefault();
  items[(next + items.length) % items.length]?.focus();
}

function SideNavigation({
  sections,
  place,
  onGo,
  over = false,
}: {
  sections: readonly DashboardSection[];
  place: DashboardPlace;
  onGo: (place: Place) => void;
  /** It lies over the page instead of beside it. */
  over?: boolean;
}) {
  const nav = useRef<HTMLElement>(null);
  useSurface(nav, over ? null : { id: 'left', layer: 'page', home: 'main' });
  useSlidingFill(nav, '.dash__item[aria-current]');
  return (
    <nav
      ref={nav}
      className="dash__nav"
      aria-label={DASHBOARD_STR.navigation}
      onKeyDown={moveInNavigation}
    >
      <ul>
        {sections.map((section) => (
          <NavSection key={section.id} section={section} place={place} onGo={onGo} />
        ))}
      </ul>
    </nav>
  );
}

function OpenOverNavigation({ onClose }: { onClose: (byKeyboard: boolean) => void }) {
  useOverlayEntry('popover', () => onClose(true));
  return null;
}

/**
 * Below 1024 px the navigation opens over the section (Network core §13 row 3). It stays mounted:
 * a dialog closes it, and its own menus open dialogs.
 */
function OverNavigation({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: (byKeyboard: boolean) => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[aria-current]')?.focus();
  }, [open]);
  return (
    <div
      ref={root}
      className="dash__over"
      hidden={!open}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose(false);
      }}
    >
      {open && <OpenOverNavigation onClose={onClose} />}
      {children}
    </div>
  );
}

function PhonePlaces({
  section,
  nav: { children, add, overlays },
  place,
}: {
  section: DashboardSection;
  nav: SectionNav;
  place: DashboardPlace;
}) {
  const { go } = useNavigation();
  const row = useRef<HTMLDivElement>(null);
  const child = children.find((entry) => isAt(place, entry));
  // All comes first in the row.
  const chosen = child ? children.indexOf(child) + 1 : 0;
  // The row scrolls sideways, and a place chosen from elsewhere can be past its edge.
  useLayoutEffect(() => {
    row.current?.children[chosen]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [chosen]);
  if (children.length === 0 && !add) return null;
  const all = { id: section.id, label: DASHBOARD_STR.all, place: top(section.id) };
  return (
    <div className="dash__places" ref={row}>
      {[all, ...children].map((entry) => (
        <PlaceButton
          key={entry.id}
          className="dash__place"
          aria-current={entry === (child ?? all) ? 'page' : undefined}
          entry={entry}
          onGo={go}
        >
          {entry.label}
        </PlaceButton>
      ))}
      {add && (
        <button
          type="button"
          className="dash__place"
          title={add.label}
          aria-label={add.label}
          onClick={() => add.run()}
        >
          <IconPlus size={14} />
        </button>
      )}
      {overlays}
    </div>
  );
}

function PhoneSectionHeader({
  section,
  place,
  tools,
  header,
}: {
  section: DashboardSection;
  place: DashboardPlace;
  tools: PhoneTools | null;
  header: SectionHeader;
}) {
  const { back } = useNavigation();
  const nav = section.useNav();
  const listed =
    placeKey(place) === placeKey(top(section.id)) ||
    nav.children.some((entry) => isAt(place, entry));
  return (
    <PhoneHeader
      header={header}
      section={section.label}
      back={listed ? undefined : back}
      tools={tools}
      places={<PhonePlaces section={section} nav={nav} place={place} />}
    />
  );
}

function Page({
  shown,
  label,
  place,
  phone,
  children,
}: {
  shown: boolean;
  label: string;
  place: DashboardPlace;
  phone: boolean;
  children: ReactNode;
}) {
  return (
    <section className="dash__page" aria-label={label} hidden={!shown}>
      <PanelPage.Provider value={shown && !phone ? placeKey(place) : null}>
        {children}
      </PanelPage.Provider>
    </section>
  );
}

function SectionPage(props: SectionPageProps) {
  const { section, place, shown, phone } = props;
  if ('useView' in section) return <EagerSectionPage {...props} useView={section.useView} />;
  return (
    <Page shown={shown} label={section.label} place={place} phone={phone}>
      <section.View
        place={place}
        render={(view) => <SectionPageBody {...props} {...view} wrapped />}
      />
    </Page>
  );
}

function EagerSectionPage({
  useView,
  ...props
}: SectionPageProps & { useView: Section['useView'] }) {
  return <SectionPageBody {...props} {...useView(props.place)} />;
}

type SectionPageProps = {
  section: DashboardSection;
  place: DashboardPlace;
  shown: boolean;
  start: ReactNode;
  phone: boolean;
  /** Null in a section that isn't on screen. */
  tools: PhoneTools | null;
};

function SectionPageBody({
  section,
  place,
  shown,
  start,
  phone,
  tools,
  header,
  content,
  split,
  wrapped,
}: SectionPageProps & ReturnType<Section['useView']> & { wrapped?: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [offsets] = useState(() => new Map<string, number>());
  const key = placeKey(place);
  // Hiding a scroller resets it, so its position is put back whenever it or its place returns.
  useLayoutEffect(() => {
    if (shown && scroller.current) scroller.current.scrollTop = offsets.get(key) ?? 0;
  }, [shown, key, offsets]);
  const body = (
    <DashPanel
      // One element for both would hold the next page already when the motion copies the last one.
      key={split ? 'split' : 'whole'}
      surface={split ? null : 'main'}
      className="dash__view"
    >
      {phone ? (
        <PhoneSectionHeader section={section} place={place} tools={tools} header={header} />
      ) : (
        <DashboardHeader header={header} start={start} split={split} />
      )}
      <div
        ref={scroller}
        className="dash__content"
        data-split={split || undefined}
        // A tab stop, so a page with no control in it can still be scrolled by keyboard.
        tabIndex={0}
        onScroll={(e) => {
          if (shown && e.target === e.currentTarget) offsets.set(key, e.currentTarget.scrollTop);
        }}
      >
        {content}
      </div>
    </DashPanel>
  );
  return wrapped ? (
    body
  ) : (
    <Page shown={shown} label={header.title} place={place} phone={phone}>
      {body}
    </Page>
  );
}

/**
 * Everything in Dashboard below the app bar. A section stays mounted once opened, so its filter and
 * scroll are there on return (Network core §2.4 item 2).
 */
export function DashboardFrame({
  place,
  shown,
  inert = false,
  tools,
  sections = SECTIONS,
}: {
  place: DashboardPlace;
  shown: boolean;
  /** Something covers it, as Settings does. */
  inert?: boolean;
  tools: PhoneTools;
  sections?: readonly DashboardSection[];
}) {
  const { go } = useNavigation();
  const size = useWindowSize();
  const [over, setOver] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const [visited, setVisited] = useState<Partial<Record<SectionId, DashboardPlace>>>({});
  if (visited[place.section] !== place) setVisited({ ...visited, [place.section]: place });

  const closeOver = useCallback((byKeyboard: boolean) => {
    setOver(false);
    if (byKeyboard) opener.current?.focus();
  }, []);
  const start = size === 'narrow' && (
    <button
      ref={opener}
      type="button"
      className="iconbtn"
      title={DASHBOARD_STR.sections}
      aria-label={DASHBOARD_STR.sections}
      aria-expanded={over}
      onClick={() => setOver(true)}
    >
      <PanelLeft size={16} aria-hidden />
    </button>
  );

  const frame = useRef<HTMLDivElement>(null);
  useMarked(frame, '.shell', 'data-dash-phone', shown && size === 'phone');
  return (
    <div
      ref={frame}
      className="dash"
      data-size={size}
      hidden={!shown}
      inert={inert}
      {...quietPointerFocus}
    >
      {size === 'full' && <SideNavigation sections={sections} place={place} onGo={go} />}
      {size === 'narrow' && (
        <OverNavigation open={over && shown} onClose={closeOver}>
          <SideNavigation
            over
            sections={sections}
            place={place}
            onGo={(to) => {
              closeOver(false);
              go(to);
            }}
          />
        </OverNavigation>
      )}
      <main className="dash__main">
        {sections.map((section) => {
          const at = section.id === place.section ? place : visited[section.id];
          return (
            at && (
              <SectionPage
                key={section.id}
                section={section}
                place={at}
                shown={shown && section.id === place.section}
                start={section.id === place.section && start}
                phone={size === 'phone'}
                // Sections stay mounted; a second bell would open a second list.
                tools={shown && section.id === place.section ? tools : null}
              />
            )
          );
        })}
      </main>
      {size === 'phone' && (
        <nav ref={keepToastsAbove} className="dash__tabs" aria-label={DASHBOARD_STR.navigation}>
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              className="dash__tab"
              aria-current={section.id === place.section ? 'page' : undefined}
              onClick={() => go(top(section.id))}
            >
              <span aria-hidden>{section.icon}</span>
              {section.label}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
