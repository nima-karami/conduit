# Terminals of another machine: keep the place, and rest when hidden

Tier: STANDARD. Not started. Both parts change only terminals of another machine.

## 1. The machine keeps the place of a dropped terminal

`hc` can't continue where a viewer left off, so each attach brings up to 2,000 lines again. Today the window
finds the place by comparing text (`packages/client/terminal/terminal-rejoin.ts`). That has limits:

- When only an older line differs, for example after a resize during a redraw, up to 2,000 lines show twice.
  With a new difference before every drop this happens each time, until the window's 10,000 lines are full
  and older text falls out.
- In a log that repeats itself, the number of repeats can be too low. What stood only on the window's screen can
  go too, when more than 2,000 such lines followed it meanwhile.
- When more than 2,000 lines were printed meanwhile, the window's older text is replaced.
- When the program ended meanwhile, its text shows twice.

The exact way: the engine keeps what a dropped terminal misses, up to 1 MB and for a few minutes, and sends
only that when the same window returns. The comparison stays for longer drops.

## 2. A hidden terminal rests

After 30 seconds out of sight, the window disconnects a terminal of another machine, and connects it again
when it is shown. It saves about 15 KB/s for each terminal that moves.

- Not while this person controls it, has typing on its way, has scrolled up or has text selected.
- The old picture stays until the new one is there. `hc` answers in about 35 ms, and drawing takes about 10 ms.
- Coming back costs 3 KB for a Claude Code screen and about 205 KB for 2,000 lines, so part 1 comes first.
