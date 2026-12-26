import { join } from 'node:path';
import type { AppliedState } from '@conduit/protocol/network/library';
import { createMaterializer, type MaterializerOptions, PlanFailure } from '../materializer';
import { answer, type createMirror, type LibraryCloud, type Snapshot } from '../mirror';
import { createConfirmation, type Requester } from './confirm';
import { intervening } from './history';
import type { Choice, SettingsVersion } from './plan';

type State = Omit<AppliedState, 'machine'>;
type Harness = State['harness'];
const harnesses = ['claude', 'codex'] as const;
export function createSettings(
  options: MaterializerOptions & { person: string; onState?: (states: State[]) => void },
) {
  const { person, profiles } = options;
  const confirmation = createConfirmation(person);
  const installed = harnesses.flatMap((harness) =>
    profiles[harness]
      ? [
          {
            harness,
            writer: createMaterializer({
              ...options,
              stateDir: join(options.stateDir, harness),
              profiles: { [harness]: profiles[harness] },
            }),
          },
        ]
      : [],
  );
  const states: State[] = harnesses.map((harness) => ({
    harness,
    state: profiles[harness] ? 'waiting' : 'not_installed',
    version: null,
  }));
  const status = () => states.map((s) => ({ ...s }));
  function set(harness: Harness, state: State['state'], version?: number) {
    const row = states.find((s) => s.harness === harness);
    if (!row) throw Error('Unknown harness.');
    if (state !== 'conflict') problems.delete(harness);
    row.state = state;
    if (version !== undefined) row.version = version;
    options.onState?.(status());
  }
  type Item = (typeof installed)[number];
  type Problem = { harness: Harness; path: string; reason: string };
  const problems = new Map<Harness, Problem>();
  function fail(harness: Harness, error: unknown) {
    const problem = {
      harness,
      path: error instanceof PlanFailure ? error.path : 'materialization.json',
      reason: error instanceof PlanFailure ? error.reason : 'unavailable',
    };
    problems.set(harness, problem);
    set(harness, 'conflict');
    return problem;
  }
  function selected(harness: Harness) {
    const item = installed.find((i) => i.harness === harness);
    if (!item) throw Error('Harness unavailable.');
    return item;
  }
  function plan(v: SettingsVersion, item: Item, choices: Choice[] = []) {
    return {
      ...item,
      ...item.writer.preview({ revision: v.commit, read: v.read }, person, v.n, choices),
    };
  }
  function plans(v: SettingsVersion, choices: Choice[] = []) {
    const interrupted: Harness[] = [],
      conflicts: Problem[] = [];
    const list = installed.flatMap((item) => {
      try {
        if (item.writer.readState().pending) {
          interrupted.push(item.harness);
          return [];
        }
        return [plan(v, item, choices)];
      } catch (e) {
        conflicts.push(fail(item.harness, e));
        return [];
      }
    });
    return { list, interrupted, conflicts };
  }
  function install(list: ReturnType<typeof plans>['list']) {
    for (const { writer, harness, journal } of list) {
      set(harness, 'applying');
      try {
        writer.install(journal);
        set(harness, 'up_to_date', journal.consent?.version);
      } catch (error) {
        fail(harness, error);
      }
    }
    return status();
  }
  function preview(who: Requester, v: SettingsVersion, choices: Choice[] = []) {
    confirmation.check(who);
    const { list, interrupted, conflicts } = plans(v, choices);
    return {
      ...confirmation.issue(
        who,
        list.map((p) => p.journal),
        JSON.stringify(['preview', v.commit, choices]),
      ),
      interrupted,
      conflicts,
      choices,
    };
  }
  function confirm(who: Requester, v: SettingsVersion, token: string, choices: Choice[] = []) {
    confirmation.check(who);
    const { list } = plans(v, choices);
    confirmation.consume(
      who,
      token,
      list.map((p) => p.journal),
      JSON.stringify(['preview', v.commit, choices]),
    );
    return install(list);
  }
  function recover() {
    for (const { writer, harness } of installed) {
      try {
        writer.recover(person);
        const { consent, pending } = writer.readState();
        if (consent?.person === person)
          set(harness, pending ? 'conflict' : 'up_to_date', consent.version);
      } catch (error) {
        fail(harness, error);
      }
    }
    return status();
  }
  function update(v: SettingsVersion, history: SettingsVersion[] = []) {
    for (const { writer, harness } of installed) {
      try {
        if (
          writer.readState().consent?.person === person &&
          v.read('materialization.json') === undefined
        ) {
          writer.remove(person);
          set(harness, 'waiting');
          continue;
        }
        writer.recover(person);
        const { consent, applied } = writer.readState();
        if (consent?.person !== person) continue;
        const plan = writer.preview({ revision: v.commit, read: v.read }, person, v.n);
        if (applied === v.commit && consent.version === v.n && !plan.journal.writes.length) {
          set(harness, 'up_to_date', v.n);
          continue;
        }
        if (
          plan.sensitive &&
          !writer.authorized(person, [...history.filter((h) => h.n > consent.version), v])
        ) {
          set(harness, 'waiting', consent.version);
          continue;
        }
        install([{ writer, harness, ...plan }]);
      } catch (error) {
        fail(harness, error);
      }
    }
    return status();
  }
  function comparison(v: SettingsVersion, harness: Harness, path: string) {
    const item = selected(harness);
    const library = plan(v, item, [{ harness, path, choice: 'library' }]);
    const mine = plan(v, item, [{ harness, path, choice: 'mine' }]);
    const write = library.journal.writes.find((w) => w.path === path);
    if (!write) throw Error('No change to compare.');
    return {
      library,
      mine,
      write,
      journals: [library.journal, mine.journal],
      purpose: JSON.stringify(['compare', harness, path]),
    };
  }
  function compare(who: Requester, v: SettingsVersion, harness: Harness, path: string) {
    confirmation.check(who);
    const { journals, purpose, write } = comparison(v, harness, path);
    return {
      token: confirmation.issue(who, journals, purpose).token,
      mine: write.before?.text ?? null,
      library: write.after,
    };
  }
  function resolve(
    who: Requester,
    v: SettingsVersion,
    harness: Harness,
    path: string,
    choice: Choice['choice'],
    token: string,
  ) {
    confirmation.check(who);
    if (selected(harness).writer.readState().consent?.person !== person)
      throw Error('Preview required.');
    const result = comparison(v, harness, path);
    confirmation.consume(who, token, result.journals, result.purpose);
    if (result.library.journal.writes.some((w) => w.path !== path))
      throw Error('Review the other settings first.');
    return install([result[choice]]);
  }
  function stop(harness: Harness, discard: boolean) {
    confirmation.invalidate();
    const { writer } = selected(harness);
    if (discard) writer.discard(person);
    else writer.remove(person);
    const row = states.find((s) => s.harness === harness);
    if (row) row.version = null;
    set(harness, 'waiting');
    return status();
  }
  function revoke() {
    for (const { harness } of installed)
      try {
        stop(harness, false);
      } catch (e) {
        fail(harness, e);
      }
  }
  function since() {
    return installed.flatMap(({ writer }) => {
      try {
        const consent = writer.readState().consent;
        return consent?.person === person ? [consent.version] : [];
      } catch {
        return [];
      }
    });
  }
  return {
    preview,
    confirm,
    update,
    status,
    compare,
    resolve,
    recover,
    revoke,
    since,
    issues: () => [...problems.values()],
    off(who: Requester, h: Harness) {
      confirmation.check(who);
      return stop(h, false);
    },
    discard(who: Requester, h: Harness) {
      confirmation.check(who);
      return stop(h, true);
    },
  };
}

export type SettingsOptions = {
  person: string;
  network: string;
  profiles: MaterializerOptions['profiles'];
};
export function createMachineSettings(
  options: SettingsOptions,
  stateDir: string,
  mirror: ReturnType<typeof createMirror>,
  cloud: LibraryCloud,
  self: () => string | undefined,
) {
  const { network, person } = options;
  const settings = createSettings({ ...options, stateDir: join(stateDir, network, person) });
  let reported = '';
  let cachedHistory: { key: string; history: SettingsVersion[] } | undefined;

  function current(): SettingsVersion {
    const snap = mirror.current(network);
    if (self() !== person || snap?.person !== person || !snap.version)
      throw Error('Library unavailable.');
    const ids = new Map(snap.entries.map((e) => [e.path, e.oid]));
    return {
      ...snap.version,
      read(path) {
        if (snap.blocked?.includes(path)) throw Error('File blocked.');
        const id = ids.get(path);
        if (!id) return;
        const bytes = mirror.open(network, id);
        if (!bytes || bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes))
          throw Error('Expected text.');
        return bytes.toString();
      },
    };
  }
  async function publish() {
    const body = settings.status(),
      state = JSON.stringify(body);
    if (state === reported) return;
    try {
      await answer(cloud.library(network, 'PUT applied', { body }));
      reported = state;
    } catch {
      reported = '';
    }
  }
  return {
    status: settings.status,
    issues: settings.issues,
    reportPending: () => reported !== JSON.stringify(settings.status()),
    revoke(id: string) {
      if (network === id) settings.revoke();
    },
    off(who: Requester, h: Harness) {
      if (self() !== person) throw Error('Signed out.');
      const result = settings.off(who, h);
      void publish();
      return result;
    },
    discard(who: Requester, h: Harness) {
      if (self() !== person) throw Error('Signed out.');
      return settings.discard(who, h);
    },

    recover() {
      if (person === self()) settings.recover();
    },
    preview: (who: Requester, choices?: Choice[]) => settings.preview(who, current(), choices),
    async confirm(who: Requester, token: string, choices?: Choice[]) {
      const result = settings.confirm(who, current(), token, choices);
      await publish();
      return result;
    },
    compare: (who: Requester, h: Harness, path: string) =>
      settings.compare(who, current(), h, path),
    async resolve(
      who: Requester,
      h: Harness,
      path: string,
      choice: Choice['choice'],
      token: string,
    ) {
      const result = settings.resolve(who, current(), h, path, choice, token);
      await publish();
      return result;
    },
    async update(snap: Snapshot) {
      if (snap.network !== network || snap.person !== person || self() !== person) {
        cachedHistory = undefined;
        return;
      }
      if (!snap.version) cachedHistory = undefined;
      if (snap.version) {
        const v = current();
        const since = Math.min(v.n, ...settings.since());

        const active = () =>
          self() === person && mirror.current(network)?.version?.commit === v.commit;
        let history: SettingsVersion[] = [];
        if (since < v.n - 1) {
          try {
            const key = JSON.stringify([
              since,
              v.commit,
              snap.collections,
              snap.blocked,
              snap.entries.map((e) => [e.path, e.oid]),
            ]);
            if (cachedHistory?.key === key) history = cachedHistory.history;
            else {
              cachedHistory = undefined;
              history = await intervening(cloud, network, since, snap.version, active);
              if (active() && history.length === v.n - since - 1) cachedHistory = { key, history };
            }
          } catch {
            history = [];
          }
        }
        if (!active()) return;
        settings.update(v, history);
      }

      await publish();
    },
  };
}
