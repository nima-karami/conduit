# Where a test goes

Put a test in the cheapest layer that can fail for the reason you care about. If a lower layer
already proves it, don't prove it again higher up; keep one real path through the app per behaviour.

| What could break | Layer | Where |
|---|---|---|
| Types, imports, source policy, build output | Static check | `npm run check`, `typecheck`, guards in `test/unit` |
| Logic with a definite answer | Unit | `test/unit` |
| Git, files, processes, protocol, saved state | Integration: the real thing, no window | `test/integration` |
| How a component looks, reads or responds | Story, with assertions in `play` | `storybook/` |
| Terminals, native input, focus across the shell, restarts, windows, installers | End-to-end | `test/e2e` |

- A lower-layer test replaces a higher one only when it fails for the same regression. Break the code,
  see both fail, then remove the higher one.
- A test that passes only on a second try is a bug. Fix it; it doesn't count as a pass.
- A scenario for one platform must run on that platform somewhere. Skipping everywhere is a gap.

## When each layer runs

| When | What |
|---|---|
| Commit | Lint on staged files |
| Pull request | Static checks, unit, integration, affected stories, native scenarios when their files change |
| Main | The same, or the earlier result when the tree is identical |
| Nightly | Everything: all stories in all themes, all scenarios on Windows, the platform scenarios on Mac and Linux |
| Release | The earlier results for that exact tree; a fresh dependency audit and secret scan; packaging |

A missing, partial, expired or failed earlier result never counts: the checks run again. A full
Storybook render doesn't hold up a release, because Storybook isn't in the app people install.
