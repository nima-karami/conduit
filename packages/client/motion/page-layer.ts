import type { Entrance } from './content';
import type { Found } from './found';
import { inSteps } from './frames';
import { isInside, Layer, type Next, type Panel, REPLACED } from './layer';
import { type Box, joinedTo, type Outline, Piece, Spring, tuckedInto } from './piece';
import { CLOSES_S, type Member, Sections } from './sections';
import type { Shape } from './shapes';

/** So that the curve of a tab ends on the one the page draws at rest, --tab-join. */
const TAB_JOINED = 23.5;
const TAB_PACE = 1;
/** Content is uncovered from the top once the sections have set off. */
const UNCOVERED: Entrance = { how: 'wipe', wait: 0.13, time: 0.3 };

/** What stays on a section that begins somewhere else goes there on its own, or it would be torn. */
interface Ride {
  away: Spring;
  wait: number;
}

/** The open tab: one shape with the section it stands on. */
class Tab implements Outline {
  readonly piece: Piece;
  constructor(
    piece: Piece,
    public on: Member,
    private readonly away: () => number,
  ) {
    this.piece = piece;
  }
  get box(): Box {
    const [left, top, right, bottom] = this.piece.box;
    const x = this.away();
    return [left + x, top, right + x, bottom];
  }
  get window() {
    return this.box;
  }
  get target() {
    return this.piece.target;
  }
  get radius() {
    return this.piece.radius;
  }
  shift(x: number) {
    this.piece.shift(x);
  }
  settle() {
    this.piece.settle();
  }
}

/** What stands on no section has no shape of its own, only a place. */
class Bare implements Outline {
  constructor(readonly box: Box) {}
  get window() {
    return this.box;
  }
  get target() {
    return this.box;
  }
}

type Shaped = Member | Tab | Bare;

/** The sections of the page, which become each other, and the tabs that stand on them. */
export class PageLayer extends Layer<Shaped> {
  private readonly sections = new Sections();
  private readonly rides = new Map<string, Ride>();

  override rest(next: Next) {
    this.sections.rest(sectionsOf(next));
    super.rest(next);
  }

  protected override begin(next: Next, turned: boolean) {
    this.sections.turn(sectionsOf(next));
    for (const [id, found] of next) {
      const { spec, element } = found.surface;
      if (!spec.rides) continue;
      const known = this.panels.get(id);
      if (turned || !known || known.surface.element !== element) {
        this.shiftTabs(id, this.awayOf(id));
        this.rides.delete(id);
        continue;
      }
      const moved = known.panel[0] - found.panel[0];
      if (Math.abs(moved) <= 0.5) continue;
      const ride = this.rides.get(id) ?? { away: new Spring(0, 170, 21), wait: 0 };
      ride.away.value += moved;
      this.shiftTabs(id, -moved);
      // Over a gap that is still open it would be cut in two.
      ride.wait = this.sections.get(id)?.join ? CLOSES_S : 0;
      this.rides.set(id, ride);
    }
  }

  /** What stands on a section counts its place from where that will be. */
  private shiftTabs(on: string, x: number) {
    for (const { surface, piece } of this.panels.values())
      if (piece instanceof Tab && surface.spec.joined === on) piece.shift(x);
  }

  private awayOf(id: string | undefined) {
    return (id !== undefined && this.rides.get(id)?.away.value) || 0;
  }

  protected override standing(found: Found) {
    const { id, joined, bare } = found.surface.spec;
    if (bare) return new Bare(found.panel);
    const section = this.sections.get(joined ?? id);
    if (!section) throw new Error(`${id} stands on no section`);
    if (joined === undefined) return section;
    const piece = new Piece(joinedTo(section.target, found.panel), found.radius);
    return new Tab(piece, section, () => this.awayOf(joined));
  }

  protected override shape(found: Found, known: Panel<Shaped> | undefined) {
    const { joined } = found.surface.spec;
    const now = this.standing(found);
    if (!(now instanceof Tab)) return now;
    if (known?.piece instanceof Tab && known.going === null) {
      known.piece.on = now.on;
      known.piece.piece.to(now.target, found.radius, TAB_PACE);
      return known.piece;
    }
    const start = new Piece(tuckedInto(now.on.box, found.panel), found.radius);
    start.to(now.target, found.radius, TAB_PACE);
    return new Tab(start, now.on, () => this.awayOf(joined));
  }

  protected override dismiss(gone: Panel<Shaped>) {
    const { panel, piece, radius } = gone;
    // The sections know by themselves what becomes of one that has gone.
    if (!(piece instanceof Tab)) return false;
    piece.piece.to(tuckedInto(piece.on.box, panel), radius, TAB_PACE);
    gone.going = Number.POSITIVE_INFINITY;
    return true;
  }

  protected override entrance(
    as: 'panel' | 'page' | 'other',
    isElement: boolean,
    piece: Shaped,
  ): Entrance {
    if (piece instanceof Bare)
      return { how: 'fade', wait: 0, time: 0.2, once: () => this.sections.isClear(piece.box) };
    return as === 'other' && !isElement ? REPLACED : UNCOVERED;
  }

  protected override awayFrom({ surface: { spec } }: Panel<Shaped>) {
    const id = spec.joined ?? spec.id;
    const by = this.awayOf(id);
    return by ? { by, end: this.sections.get(id)?.window[2] ?? Number.POSITIVE_INFINITY } : null;
  }

  protected override advance(seconds: number) {
    this.sections.step(seconds);
    const rides = [...this.rides.values()].filter((ride) => {
      ride.wait -= seconds;
      return ride.wait <= 0;
    });
    const tabs = [...this.panels.values()].flatMap(({ piece }) =>
      piece instanceof Tab ? [piece.piece] : [],
    );
    inSteps(seconds, (part) => {
      for (const { away } of rides) away.step(part);
      for (const tab of tabs) tab.step(part);
    });
    for (const [id, { away }] of this.rides) if (away.unrest < 0.8) this.rides.delete(id);
    return (
      tabs.reduce((sum, { unrest }) => sum + unrest, 0) +
      (this.sections.moving || this.rides.size ? 9 : 0)
    );
  }

  protected override isBack({ piece }: Panel<Shaped>) {
    if (!(piece instanceof Tab)) return false;
    // Without what it stood on nothing holds it any more.
    return !this.sections.members.includes(piece.on) || isInside(piece.on.box, piece.box, true);
  }

  protected override shapes(): Shape[] {
    const members = this.sections.members;
    const tabs = [...this.panels.values()].flatMap(({ piece }) =>
      piece instanceof Tab && members.includes(piece.on) ? [piece] : [],
    );
    const withTab = new Set(tabs.map(({ on }) => on));
    const place = new Map(members.map((member, i) => [member, i]));
    const placesOf = (kin: Iterable<Member>) => [...kin].flatMap((one) => place.get(one) ?? []);
    return [
      ...members.map((member) => ({
        box: member.box,
        strings: member.body.at,
        radius: member.radius,
        // Two reach as far for each other as the one that reaches less.
        reach: Math.max(member.reach.value, withTab.has(member) ? TAB_JOINED : 0),
        kin: placesOf(member.kin),
        gap: member.gap.value,
        soft: this.sections.softness(member),
        lift: null,
      })),
      ...tabs.map(({ on, box, radius }) => ({
        box,
        strings: null,
        radius,
        reach: TAB_JOINED,
        // It would be cut off from what goes into its section.
        kin: placesOf([on, ...on.kin]),
        gap: on.gap.value,
        soft: 0,
        lift: null,
      })),
    ];
  }

  protected override get raised(): boolean {
    return false;
  }

  protected override settleShapes() {
    this.sections.settle();
    this.rides.clear();
    for (const { piece } of this.panels.values()) if (piece instanceof Tab) piece.settle();
  }
}

const sectionsOf = (next: Next) =>
  [...next].flatMap(([id, { surface, panel, radius }]) =>
    surface.spec.joined === undefined && !surface.spec.bare ? [{ id, box: panel, radius }] : [],
  );
