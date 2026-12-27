import { ArrowUpDown, Funnel, StretchHorizontal, UserPlus } from 'lucide-react';
import {
  type AnimationEvent,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { MenuEntry } from '../components/context-menu';
import { MenuButton, useMenuButton } from '../components/menu-button';
import { PersonMark } from '../components/person-mark';
import { IconChevron, IconMore, IconPlus, IconSearch } from '../icons';
import type { ViewMenuSection } from '../sessions/sidebar-view-menu';
import { DashPanel } from './dashboard-panel';
import { focusOpened, isMouseClick } from './dashboard-pointer-focus';
import { DASHBOARD_STR } from './dashboard-strings';
import { HeaderTabs } from './header-tabs';
import { type Choice, type Filter, type SectionHeader, useDirectory } from './seams';
import { ViewMenu } from './view-menu';

const ICON = 16;

/** What search is asked for: the sub-page on screen, where there are several. */
const searched = ({ title, tabs }: SectionHeader) =>
  tabs?.items.find((tab) => tab.id === tabs.selected)?.label ?? title;

/** Or it would play again each time a hidden page is shown. */
const arrived = (e: AnimationEvent, mark: string) => e.currentTarget.removeAttribute(mark);

type SearchProps = { title: string } & Required<Pick<SectionHeader, 'search'>>;

function Search(props: SearchProps) {
  const [asked, setAsked] = useState(false);
  return <SearchField {...props} asked={asked} setAsked={setAsked} />;
}

/** The icon, or the field it opens into. `back` stands in for the icon where a menu asks. */
function SearchField({
  title,
  search,
  asked,
  setAsked,
  back,
}: SearchProps & {
  asked: boolean;
  setAsked: (asked: boolean) => void;
  back?: RefObject<HTMLButtonElement | null>;
}) {
  const byMouse = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  // The field grows out of what asked for it and goes back there (./dashboard-frame.css).
  const grown = useRef(false);
  const seek = useRef<CSSProperties>({});
  useLayoutEffect(() => {
    const input = field.current;
    const box = input?.parentElement;
    if (!asked || !box || document.activeElement === input) return;
    grown.current = true;
    const more = back?.current;
    if (more) {
      const way = more.getBoundingClientRect().right - box.getBoundingClientRect().right;
      seek.current = { '--seek-from': `${way}px` } as CSSProperties;
      box.style.setProperty('--seek-from', `${way}px`);
    }
    box.dataset.grows = more ? 'back' : '';
    focusOpened(input, byMouse.current);
  }, [asked, back]);
  const icon = useRef<HTMLButtonElement>(null);
  const focusIcon = useRef(false);
  if (!asked && search.text === '') {
    if (back)
      // What is left of the field on its way back into "…".
      return grown.current ? (
        <span
          key="back"
          className="dash__search dash__search--back"
          style={seek.current}
          aria-hidden
          onAnimationEnd={(e) => {
            e.currentTarget.hidden = true;
          }}
        >
          <IconSearch size={14} />
        </span>
      ) : null;
    return (
      <button
        ref={(el) => {
          icon.current = el;
          if (el && grown.current) el.dataset.shrinks = '';
          if (el && focusIcon.current) el.focus();
          focusIcon.current = false;
        }}
        type="button"
        className="iconbtn"
        onAnimationEnd={(e) => arrived(e, 'data-shrinks')}
        title={DASHBOARD_STR.search}
        aria-label={DASHBOARD_STR.search}
        onClick={(e) => {
          byMouse.current = isMouseClick(e);
          setAsked(true);
        }}
      >
        <IconSearch size={ICON} />
      </button>
    );
  }
  return (
    <span className="dash__search" onAnimationEnd={(e) => arrived(e, 'data-grows')}>
      <IconSearch size={14} />
      <input
        ref={field}
        type="text"
        value={search.text}
        aria-label={DASHBOARD_STR.searchIn(title)}
        onChange={(e) => {
          setAsked(true);
          search.change(e.target.value);
        }}
        onBlur={() => setAsked(false)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          if (search.text !== '') {
            search.change('');
            return;
          }
          focusIcon.current = true;
          setAsked(false);
          back?.current?.focus();
        }}
      />
    </span>
  );
}

const choices = (id: string, label: string, choice: Choice | undefined): ViewMenuSection[] =>
  choice
    ? [
        {
          id,
          label,
          kind: 'radio',
          options: choice.options.map((option) => ({
            id: option.value,
            label: option.label,
            checked: option.value === choice.value,
            onSelect: () => choice.pick(option.value),
          })),
        },
      ]
    : [];

const filters = (filter: Filter): ViewMenuSection[] =>
  filter.groups.map((group) => ({
    id: group.id,
    label: group.label,
    kind: 'check',
    options: [],
    chips: [
      {
        label: group.label,
        items: group.options.map(({ value, label }) => {
          const checked = group.picked.includes(value);
          return {
            id: value,
            label,
            checked,
            onSelect: () =>
              filter.change(
                group.id,
                checked ? group.picked.filter((v) => v !== value) : [...group.picked, value],
              ),
          };
        }),
      },
    ],
  }));

const viewSections = ({ sort, group }: SectionHeader): ViewMenuSection[] => [
  ...choices('sort', DASHBOARD_STR.sort, sort),
  ...choices('group', DASHBOARD_STR.group, group),
];

function FilterMenu({ filter, more = [] }: { filter: Filter; more?: ViewMenuSection[] }) {
  return (
    <ViewMenu
      label={DASHBOARD_STR.filter}
      icon={<Funnel size={ICON} aria-hidden />}
      customizedLabel={DASHBOARD_STR.on}
      resetLabel={DASHBOARD_STR.clear}
      model={{
        sections: [...filters(filter), ...more],
        reset: filter.groups.some(({ picked }) => picked.length > 0) ? filter.clear : null,
      }}
    />
  );
}

function View({ header }: { header: SectionHeader }) {
  const sections = viewSections(header);
  if (sections.length === 0) return null;
  return (
    <ViewMenu
      label={DASHBOARD_STR.view}
      icon={<ArrowUpDown size={ICON} aria-hidden />}
      model={{ sections, reset: null }}
    />
  );
}

function Add({ add }: { add: NonNullable<SectionHeader['add']> }) {
  const icon = <IconPlus size={ICON} />;
  if ('menu' in add) return <MenuButton label={add.label} icon={icon} items={add.menu} />;
  return (
    <button
      type="button"
      className="iconbtn"
      title={add.label}
      aria-label={add.label}
      onClick={() => add.run()}
    >
      {icon}
    </button>
  );
}

function People({ ids }: { ids: readonly string[] }) {
  const known = useDirectory()?.people ?? [];
  return (
    <span className="dash__people">
      {ids.map((id) => {
        const person = known.find((entry) => entry.id === id);
        return person && <PersonMark key={id} person={person} />;
      })}
    </span>
  );
}

function Share({ header }: { header: SectionHeader }) {
  if (!header.share) return null;
  return (
    <button
      type="button"
      className="iconbtn"
      title={DASHBOARD_STR.share}
      aria-label={DASHBOARD_STR.share}
      onClick={() => header.share?.()}
    >
      <UserPlus size={ICON} aria-hidden />
    </button>
  );
}

function Actions({ header }: { header: SectionHeader }) {
  return (
    <>
      {header.actions?.map((action) => (
        <button
          key={action.label}
          type="button"
          className={action.icon ? 'iconbtn' : 'btn btn--sm'}
          title={action.icon ? action.label : undefined}
          aria-label={action.icon ? action.label : undefined}
          onClick={() => action.run()}
        >
          {action.icon ?? action.label}
        </button>
      ))}
    </>
  );
}

function More({ menu }: { menu: SectionHeader['menu'] }) {
  if (!menu || menu.length === 0) return null;
  return <MenuButton label={DASHBOARD_STR.more} icon={<IconMore size={ICON} />} items={menu} />;
}

/** The icons of a page that is a table: filter, group, new, and the rest under "…". */
function TableTools({
  header,
  table,
  filter,
}: {
  header: SectionHeader;
  table: NonNullable<SectionHeader['table']>;
  filter: ReactNode;
}) {
  const [searching, setSearching] = useState(false);
  const { group, columns } = table;
  const items = (): MenuEntry[] => {
    const rest: MenuEntry[] = [
      { label: DASHBOARD_STR.search, onClick: () => setSearching(true) },
      ...(header.menu ?? []),
    ];
    return [
      ...columns.options.map((column, i) => ({
        label: column.label,
        key: column.value,
        heading: i === 0 ? columns.heading : undefined,
        checked: column.shown,
        keepOpen: true,
        onClick: () => columns.toggle(column.value),
      })),
      { ...rest[0], heading: table.more },
      ...rest.slice(1),
    ];
  };
  const more = useMenuButton(items, undefined, true);
  return (
    <>
      {header.search && (
        <SearchField
          title={searched(header)}
          search={header.search}
          asked={searching}
          setAsked={setSearching}
          back={more.trigger}
        />
      )}
      {filter}
      <MenuButton
        label={DASHBOARD_STR.group}
        icon={<StretchHorizontal size={ICON} aria-hidden />}
        className={group.value === 'none' ? 'iconbtn' : 'iconbtn iconbtn--on'}
        items={group.options.map(({ value, label }) => ({
          label,
          radio: true,
          checked: value === group.value,
          onClick: () => group.pick(value),
        }))}
      />
      <Actions header={header} />
      {header.add && <Add add={header.add} />}
      <button
        {...more.pressed}
        type="button"
        className="iconbtn"
        title={DASHBOARD_STR.more}
        aria-label={DASHBOARD_STR.more}
      >
        <IconMore size={ICON} />
      </button>
      {more.menu}
    </>
  );
}

export function DashboardHeader({
  header,
  start,
  split,
}: {
  header: SectionHeader;
  start: ReactNode;
  split?: boolean;
}) {
  const filter = header.filter && <FilterMenu filter={header.filter} />;
  // A split page's head shows only what the design draws; these wait, ahead of it, so nothing moves.
  const extra = (
    <>
      <View header={header} />
      <Share header={header} />
      <More menu={header.menu} />
    </>
  );
  return (
    <DashPanel
      as="header"
      surface={split ? 'main' : null}
      // Choosing among what one page lists is no other page.
      shows={header.title}
      className={header.table ? 'dash__head dash__head--table' : 'dash__head'}
    >
      {/* The tabs wrap under the title, and the icons stay on the first line. */}
      <div className="dash__lead">
        {start}
        {header.back && (
          <button
            type="button"
            className="iconbtn iconbtn--rot"
            title={DASHBOARD_STR.back}
            aria-label={DASHBOARD_STR.back}
            onClick={() => header.back?.()}
          >
            <IconChevron size={ICON} />
          </button>
        )}
        <h1 className="dash__title">{header.title}</h1>
        {header.tabs && <HeaderTabs label={header.title} tabs={header.tabs} />}
      </div>
      {header.table ? (
        <div className="dash__tools">
          {header.share && (
            <span className={split ? 'dash__extra' : undefined}>
              <Share header={header} />
            </span>
          )}
          {header.people && <People ids={header.people} />}
          <TableTools header={header} table={header.table} filter={filter} />
        </div>
      ) : (
        <div className="dash__tools">
          {split && <span className="dash__extra">{extra}</span>}
          {header.people && <People ids={header.people} />}
          {header.search && <Search title={searched(header)} search={header.search} />}
          {filter}
          {!split && extra}
          <Actions header={header} />
          {header.add && <Add add={header.add} />}
        </div>
      )}
    </DashPanel>
  );
}

/** The phone has no app bar in Dashboard, so these two sit in its header (NT6_01). */
export interface PhoneTools {
  readonly needsYou: ReactNode;
  readonly you: ReactNode;
}

/**
 * Without
 * `back`, the page is one of the section's own and the section names the screen.
 */
export function PhoneHeader({
  header,
  section,
  back,
  tools,
}: {
  header: SectionHeader;
  section: string;
  back?: () => void;
  tools: PhoneTools | null;
}) {
  const more = header.people || header.share || header.actions?.length;
  return (
    <>
      <header className="dash__head">
        {back && (
          <button
            type="button"
            className="iconbtn iconbtn--rot"
            title={DASHBOARD_STR.back}
            aria-label={DASHBOARD_STR.back}
            onClick={back}
          >
            <IconChevron size={ICON} />
          </button>
        )}
        <h1 className="dash__title">{back ? header.title : section}</h1>
        {tools?.needsYou}
        {header.search && <Search title={searched(header)} search={header.search} />}
        {/* The phone has room for one of the two icons (NT6_01), so there the choices share a menu. */}
        {header.filter ? (
          <FilterMenu filter={header.filter} more={viewSections(header)} />
        ) : (
          <View header={header} />
        )}
        {header.add && <Add add={header.add} />}
        {/* Alone it would take a row of its own, so it stands with the page's other icons. */}
        {!more && <More menu={header.menu} />}
        {tools?.you}
      </header>
      {header.tabs && <HeaderTabs label={header.title} tabs={header.tabs} />}
      {more && (
        <div className="dash__more">
          {header.people && <People ids={header.people} />}
          <span className="dash__more-actions">
            <Share header={header} />
            <Actions header={header} />
            <More menu={header.menu} />
          </span>
        </div>
      )}
    </>
  );
}
