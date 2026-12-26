import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';

// Bundle the previous release from the same sources with a short idle timeout.
// All three runtimes use the real supervisor, pipe, core and on-disk profile.
async function fixture(dir, version, broken) {
  const target = join(dir, version);
  await cp(join(dir, 'current'), target, { recursive: true });
  await build({
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    bundle: true,
    outdir: target,
    entryPoints: {
      install: 'apps/engine/cli/install.ts',
      conduit: 'apps/engine/cli/main.ts',
      'runtime/server/main': 'apps/engine/main.ts',
    },
    plugins: [
      {
        name: 'previous-version',
        setup(b) {
          b.onLoad({ filter: /cli\/install\.ts$/ }, async ({ path }) => {
            let contents = await readFile(path, 'utf8');
            for (const [name, anchor] of [
              ['staged', 'await publishDirectory(stage, release);'],
              ['pending', 'await publishFile(pending, key, 0o600);'],
              ['rollback', 'await stopStarted?.();'],
              ['started', 'const state = await api.state();'],
              ['published', 'await switchEngine('],
            ]) {
              assert.ok(contents.includes(anchor));
              const stop = `if(process.env.TEST_KILL_AT==='${name}')process.kill(process.pid,'SIGKILL');${name === 'started' ? `if(process.env.TEST_KILL_AT==='hangup'){process.kill(process.pid,'SIGHUP');await new Promise(r=>setTimeout(r,100))}` : ''}`;
              if (name === 'published') {
                const end = 'await rm(pending, { force: true });';
                const index = contents.lastIndexOf(end);
                assert.ok(index > 0);
                contents = contents.slice(0, index) + stop + contents.slice(index);
              } else contents = contents.replace(anchor, anchor + stop);
            }
            return { loader: 'ts', contents };
          });
          b.onLoad({ filter: /runtime-dir\/integrity\.ts$/ }, async ({ path }) => {
            const src = await readFile(path, 'utf8');
            const anchor = 'await rename(target, old);';
            assert.ok(src.includes(anchor));
            return {
              loader: 'ts',
              contents: src.replace(
                anchor,
                `${anchor}if (process.env.TEST_KILL_AT==='moved') process.kill(process.pid,'SIGKILL');`,
              ),
            };
          });
          // Let the old engine idle out during a deliberately slow repair.
          b.onLoad({ filter: /cli\/engine\.ts$/ }, async ({ path }) => {
            const src = await readFile(path, 'utf8');
            const anchor = 'const runtime = await prepareRuntime(';
            assert.ok(src.includes(anchor));
            return {
              loader: 'ts',
              contents: src.replace(
                anchor,
                `if (live && process.env.TEST_SLOW_REPAIR) await sleep(5500);${anchor}`,
              ),
            };
          });
          b.onLoad({ filter: /package\.json$/ }, async ({ path }) => {
            if (path !== resolve('package.json')) return;
            const data = JSON.parse(await readFile(path, 'utf8'));
            return { loader: 'json', contents: JSON.stringify({ ...data, version }) };
          });
          b.onLoad({ filter: /lifecycle\/shell\.ts$/ }, async ({ path }) => {
            const src = await readFile(path, 'utf8');
            const contents = src.replace(
              'const IDLE_EXIT_MS = 10 * 60_000;',
              'const IDLE_EXIT_MS = process.env.TEST_LITE_IDLE ? 3000 : 10 * 60_000;',
            );
            assert.notEqual(src, contents);
            return { loader: 'ts', contents };
          });
        },
      },
    ],
  });
  if (broken) await writeFile(join(target, 'runtime/server/main.js'), 'process.exit(1)');
}
export async function verifySwitches({
  dir,
  session,
  archive,
  version,
  digest,
  origin,
  env,
  isolation,
  token,
}) {
  const kits = join(dir, 'kits'),
    current = join(kits, 'current');
  await mkdir(current, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', current]);
  const old = `${version}-alpha.1`,
    bad = `${version}-beta.1`;
  await Promise.all([
    fixture(kits, old, false),
    fixture(kits, bad, true),
    fixture(kits, version, false),
  ]);
  const brokenCommand = `${version}-beta.2`;
  await fixture(kits, brokenCommand, false);
  await writeFile(join(kits, brokenCommand, 'conduit.js'), 'process.exit(1)');
  const common = `
 set -eu
 node=/kits/current/runtime/node
 check(){ "$node" /session.cjs "$@"; }
 install(){
   path=$1
   if [ "$path" = "$NEW" ]; then path=current; fi
   # Manual installs exercise repair without configuring a real login service or account.
   "$node" -e 'require(process.argv[1]).install(undefined,false).catch(e=>{console.error(e.message);process.exitCode=1})' "/kits/$path/install.js" "$HOME/.local" "$ORIGIN" "$1" "$DIGEST" \${2:+"$2"}
 }
 launcher="$HOME/.local/bin/conduit"
 profile="$HOME/.config/conduit"
 secret="$profile/server-secret"
 releases="$HOME/.local/share/conduit-lite"
 `;
  // Each case copies multiple runtimes and starts real engines. Limit the
  // number of simultaneous homes without serializing races inside a case.
  const active = new Set();
  async function run(name, script) {
    while (active.size >= 3) await Promise.race(active);
    const result = runHome(name, script);
    const finished = result.then(
      () => active.delete(finished),
      () => active.delete(finished),
    );
    active.add(finished);
    return result;
  }
  async function runHome(name, script) {
    const home = join(dir, name);
    await mkdir(home, { recursive: true });
    const values = { ...env, OLD: old, BAD: bad, NEW: version, DIGEST: digest, ORIGIN: origin };
    const child = spawn(
      'bwrap',
      [
        ...isolation,
        '--bind',
        home,
        env.HOME,
        '--chdir',
        env.HOME,
        '--ro-bind',
        kits,
        '/kits',
        '--ro-bind',
        session,
        '/session.cjs',
        ...Object.entries(values).flatMap(([k, v]) => ['--setenv', k, v]),
        '/bin/sh',
        '-ec',
        common + script,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], timeout: 150000 },
    );
    const finished = once(child, 'exit');
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.startsWith('approve ')) continue;
        const approval = await fetch(`${origin}/v2/join/${line.slice(8)}/connect`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: '{}',
        });
        assert.equal((await approval.json()).ok, true);
      }
      assert.equal((await finished)[0], 0, name);
      console.log(`Passed Lite ${name}`);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }
  // Exiting the PID namespace kills every remaining process. Reuse only the
  // home directory, then run the exact command from the login unit.
  async function reboot(step) {
    const name = `reboot-${step}`;
    await run(
      name,
      `
 install "$OLD"
 if TEST_KILL_AT=${step} CONDUIT_LITE_UPDATING=1 "$node" "/kits/$NEW/install.js" "$HOME/.local" "$ORIGIN" "$NEW" "$DIGEST"; then exit 1; else test "$?" = 137;fi
 `,
    );
    await run(
      name,
      `
 /bin/sh "$launcher" status
 check hello "${step === 'staged' ? '$OLD' : '$NEW'}"
 test ! -f "$HOME/.local/share/conduit-lite/switch-version"
 `,
    );
  }
  async function interrupted(name, step, target, before, after) {
    await run(
      name,
      `
 ${before}
 install "$OLD"
 if TEST_KILL_AT=${step} CONDUIT_LITE_UPDATING=1 "$node" "/kits/${target}/install.js" "$HOME/.local" "$ORIGIN" "${target}" "$DIGEST"; then exit 1; else test "$?" = 137; fi
 `,
    );
    await run(
      name,
      `
 ${after}
 test ! -e "$releases/switch-version"
 /bin/sh "$launcher" status
 `,
    );
  }
  // Bound simultaneous engines so a slow rollback cannot starve another case.
  const restored = '/bin/sh "$launcher" status; check hello "$OLD"';
  const upgraded = '/bin/sh "$launcher" status; check hello "$NEW"';
  const recovery = await Promise.allSettled([
    interrupted('bad-command', 'pending', brokenCommand, '', restored),
    interrupted('bad-pending', 'pending', '$BAD', '', restored),
    interrupted('bad-rollback', 'rollback', '$BAD', '', restored),
    interrupted(
      'damaged-pending',
      'pending',
      '$NEW',
      '',
      `
 file="$releases/$(cat "$releases/switch-version")/conduit.js"
 : > "$file"
 ${restored}`,
    ),
    interrupted(
      'linked-share',
      'pending',
      '$NEW',
      'mkdir -p "$HOME/.local" "$HOME/shared"; ln -s "$HOME/shared" "$HOME/.local/share"',
      upgraded,
    ),
    interrupted(
      'three-commands',
      'pending',
      '$NEW',
      '',
      `
 /bin/sh "$launcher" status & a=$!
 /bin/sh "$launcher" status & b=$!
 /bin/sh "$launcher" status & c=$!
 wait "$a"; wait "$b"; wait "$c"
 check hello "$NEW"`,
    ),
    run(
      'during-repair',
      `
 install "$OLD"
 path=$(echo "$releases"/"$OLD"-*)
 : > "$path/.conduit-files.json"
 mkdir "$path.repair"
 if TEST_KILL_AT=moved CONDUIT_LITE_UPDATING=1 "$node" "/kits/$OLD/install.js" "$HOME/.local" "$ORIGIN" "$OLD" "$DIGEST"; then exit 1; else test "$?" = 137; fi
 `,
    ).then(() =>
      run(
        'during-repair',
        `
 /bin/sh "$launcher" status
 check hello "$OLD"
 install "$OLD"
 test -z "$(find "$releases" -name '*.tmp-*' -print -quit)"
 `,
      ),
    ),
    run(
      'interrupted-repair',
      `
 install "$OLD"
 path=$(echo "$releases"/"$OLD"-*)
 backup="$path.tmp-123-01234567-1234-1234-1234-123456789abc"
 mv "$path" "$backup"
 `,
    ).then(() =>
      run(
        'interrupted-repair',
        `
 install "$OLD"
 check hello "$OLD"
 test -z "$(find "$releases" -name '*.tmp-*' -print -quit)"
 /bin/sh "$launcher" status
 `,
      ),
    ),
    run(
      'bad-records',
      `
 mkdir -p "$profile"
 echo '{' > "$profile/profile-version"
 if install "$OLD" 2>failure; then exit 1; fi
 grep -q -- '--use-lite' failure
 install "$OLD" --use-lite
 check hello "$OLD"
 echo '@@@' > "$releases/switch-version"
 install "$NEW"
 check hello "$NEW"
 test ! -e "$releases/switch-version"
 `,
    ),
  ]);
  const results = await Promise.allSettled([
    ...['staged', 'pending', 'started', 'published'].map(reboot),
    run(
      'missing',
      `
 TEST_LITE_IDLE=1 install "$OLD"
 releases="$HOME/.local/share/conduit-lite"
 mv "$releases"/"$OLD"-* "$HOME/lost"
 TEST_SLOW_REPAIR=1 install "$OLD"
 check hello "$OLD"
 : > "$launcher"
 install "$OLD"
 mv "$launcher" "$HOME/removed"
 obsolete="$HOME/.config/conduit/runtime/0.0.1"
 mkdir -p "$obsolete/server"
 touch "$obsolete/server/supervise.js"
 mkdir "$releases/.install-Xy6Aa3"
 touch "$launcher.01234567-1234-1234-1234-123456789abc"
 install "$NEW"
 check hello "$NEW"
 test ! -e "$obsolete"
 test ! -e "$releases/.install-Xy6Aa3"
 test ! -e "$launcher.01234567-1234-1234-1234-123456789abc"
 /bin/sh "$launcher" status
 `,
    ),
    run(
      'hangup',
      `
 install "$OLD"
 if TEST_KILL_AT=hangup CONDUIT_LITE_UPDATING=1 "$node" "/kits/$NEW/install.js" "$HOME/.local" "$ORIGIN" "$NEW" "$DIGEST" 2>failure;then exit 1;fi
 grep -q 'Installation interrupted' failure || { cat failure >&2;exit 1; }
 test ! -f "$HOME/.local/share/conduit-lite/switch-version"
 check hello "$OLD"
 `,
    ),
    run(
      'repair',
      `
 install "$NEW"
 release=$(echo "$HOME"/.local/share/conduit-lite/"$NEW"-*)
 : > "$release/conduit.js"
 : > "$HOME/.config/conduit/runtime/$NEW/server/supervise.js"
 if CONDUIT_LITE_UPDATING=1 "$node" /kits/current/install.js "$HOME/.local" "$ORIGIN" "$NEW" "$DIGEST" 2>failure; then exit 1; else test "$?" = 78; fi
 grep -q 'repair Conduit' failure
 check hello "$NEW"
 install "$NEW"
 test -f "$release/update-worker.js"
 active=$(sed -n 's,.*conduit-lite/\\([a-zA-Z0-9.-]*\\)".*,\\1,p' "$launcher")
 test -n "$active"
 cmp "$releases/$active/conduit.js" /kits/current/conduit.js
 cmp "$HOME/.config/conduit/runtime/$NEW/server/supervise.js" /kits/current/runtime/server/supervise.js
 /bin/sh "$launcher" status
 `,
    ),
    run(
      'uninstall',
      `
 install "$NEW"
 check hello "$NEW"
 "$launcher" uninstall
 test ! -e "$launcher"
 test -f "$profile/profile-version"
 test ! -d "$releases"
 `,
    ),
    run(
      'offline',
      `
 mkdir -p "$HOME/.config/conduit"
 echo '{"version":"999.0.0","linkMajor":1}' > "$HOME/.config/conduit/server-version"
 if install "$NEW" 2>failure; then exit 1; fi
 grep -i downgrade failure
 test ! -d "$HOME/.local/share/conduit-lite"
 `,
    ),

    run(
      'rollback',
      `
 if "$node" /kits/current/install.js "$HOME/.local" "$ORIGIN" "$OLD" "$DIGEST" 2>failure; then exit 1; fi
 grep -q 'Invalid release' failure
 test ! -e "$launcher"
 install "$OLD"
 check start
 cp "$launcher" before
 path=$(echo "$releases"/"$OLD"-*)
 : > "$path/THIRD_PARTY_NOTICES.txt"
 if install "$BAD" 2>failure; then exit 1; fi
 grep -q "no fresh C2 hello" failure || { cat failure >&2; exit 1; }
 cmp before "$launcher"
 check hello "$OLD"
 check check
 install "$NEW"
 check hello "$NEW"
 check check
 grep -F "$NEW-" "$launcher" >/dev/null
 test "$(find "$HOME/.local/share/conduit-lite" -mindepth 1 -maxdepth 1 -type d | wc -l)" -eq 2
 cp "$secret" first
 if install "$OLD" 2>failure; then exit 1; fi
 grep -i downgrade failure
 cmp first "$secret"
 check check
 `,
    ),
    run(
      'concurrent',
      `
 install "$NEW" 2>one & first=$!
 install "$NEW" 2>two & second=$!
 ok=0
 if wait "$first"; then ok=$((ok+1)); fi
 if wait "$second"; then ok=$((ok+1)); fi
 [ "$ok" -ge 1 ] || { cat one two >&2; exit 1; }
 if [ "$ok" -eq 1 ]; then grep -q 'in progress' one two; fi
 check hello "$NEW"
 "$launcher" status
 cp "$secret" first
 ORIGIN=http://127.0.0.1:1 install "$NEW"
 check hello "$NEW" lite http://127.0.0.1:1
 if cmp -s first "$secret";then exit 1;fi
 `,
    ),
    run(
      'desktop',
      `
 mkdir -p "$HOME/.config/conduit"
 "$node" /kits/"$OLD"/runtime/server/main.js --form full --user-data "$HOME/.config/conduit" --hc /kits/current/runtime/hc/conduit-hc &
 i=0; while [ ! -f "$secret" ] && [ "$i" -lt 60 ]; do sleep .2; i=$((i+1)); done
 check hello "$OLD" full
 if install "$NEW" 2>failure; then exit 1; fi
 grep -q 'Desktop' failure
 if install "$NEW" --use-lite 2>failure; then exit 1; fi
 grep -q Desktop failure
 check hello "$OLD" full
 test ! -f "$launcher"
 `,
    ).then(() =>
      run(
        'desktop',
        `
 rm -f "$HOME/.config/conduit/server-version"
 if install "$NEW" 2>failure; then exit 1;fi
 grep -q -- --use-lite failure
 test ! -d "$HOME/.local/share/conduit-lite"
 cp "$profile/profile-version" saved
 touch "$profile/keep"
 mkdir -p "$profile/runtime/0.0.1/server"
 touch "$profile/runtime/0.0.1/server/supervise.js"
 echo '{"version":"999.0.0","form":"full"}' > "$profile/profile-version"
 if install "$NEW" --use-lite 2>failure; then exit 1; fi
 grep -qi downgrade failure
 cp saved "$profile/profile-version"
 install "$NEW" --use-lite
 check hello "$NEW"
 test -f "$profile/keep"
 test -f "$profile/runtime/0.0.1/server/supervise.js"
 /bin/sh "$launcher" status
 `,
      ),
    ),
    run(
      'idle',
      `
 export TEST_LITE_IDLE=1
 install "$OLD"
 cp "$secret" first
 code=$(check join "$ORIGIN")
 sleep 5
 check state waiting
 echo "approve $code"
 sleep 7
 check state connected
 if ORIGIN=http://127.0.0.1:1 install "$NEW" 2>failure; then exit 1; fi
 grep -q 'another Cloud' failure
 cmp first "$secret"
 "$launcher" logout
 sleep 5
 if check hello "$OLD" 2>/dev/null; then exit 1; fi
 `,
    ),
  ]);
  const failed = [...recovery, ...results].filter((r) => r.status === 'rejected');
  if (failed.length)
    throw new AggregateError(
      failed.map((r) => r.reason),
      'Lite switch failures',
    );
}
