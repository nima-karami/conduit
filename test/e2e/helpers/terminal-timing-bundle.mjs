// Run on a private copy of the Desktop build for a terminal-on-open timing trial.
// Only the probe timestamps are added. The input bundle stays available for normal runs.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const [, , input, output, steps] = process.argv;
assert(input && output && input !== output, 'Pass the original bundle and a separate output path.');
const lines = readFileSync(input, 'utf8').split('\n');
function locate(pattern, start = -1) {
  const index = lines.findIndex((line, i) => i > start && pattern.test(line));
  assert(index >= 0, `The renderer bundle has no terminal timing anchor for ${pattern}`);
  return index;
}

const pane = locate(/function TerminalPane\(\{/);
const paneParameter = lines[locate(/sessionId: \w+,/, pane)].match(/sessionId: (\w+)/)[1];
const paneBody = locate(/const ref\w* = .*\.useRef\b/, pane);
const requested = locate(/peer\.open\(machine, "terminal", \w+\)/);
const channelParameter = lines[requested].match(/peer\.open\(machine, "terminal", (\w+)\)/)[1];
const sent = locate(/await invoke\(\{ op: "open", .*kind.*name.* \}\)/);
const [, ipcKind = 'kind', ipcName = 'name'] = lines[sent].match(
  /kind(?:: (\w+))?, name(?:: (\w+))?/,
);
const opened = locate(/attached\.set\(/, requested);
const parsed = locate(/const \w+ = terminalDown\.parse\(/, opened);
const terminalEvent = lines[parsed].match(/const (\w+) = terminalDown/)[1];
const received = locate(/sink\w*\.terminal\(/, parsed);
const module = locate(/"packages\/client\/terminal\/terminal-pane\.tsx"\(\) \{/);
const loaded = locate(/init_xterm2?\(\);/, module);

const timing = 'globalThis.__conduitTerminalTiming';
const matching = `${timing}?.session === ${channelParameter}`;
const moments = new Map([
  [loaded + 1, `${timing} = { rendererBundleLoaded: Date.now() };`],
  [
    paneBody,
    `if (${timing}?.qualifiedId === ${paneParameter}) ${timing}.terminalPaneEntered ??= Date.now();`,
  ],
  [requested, `if (${matching}) ${timing}.openRequested ??= Date.now();`],
  [
    sent,
    `if (${ipcKind} === 'terminal' && ${timing}?.session === ${ipcName}) ${timing}.channelOpenSent ??= Date.now();`,
  ],
  [opened, `if (${matching}) ${timing}.channelOpenReturned ??= Date.now();`],
  [
    received,
    `if (${matching}) {
    ${timing}.firstTerminalReply ??= Date.now();
    if ((${terminalEvent}.t === 'snapshot' || ${terminalEvent}.t === 'output') && ${terminalEvent}.data.length)
      ${timing}.firstByte ??= Date.now();
  }`,
  ],
]);

if (steps === '--steps') {
  // Label application requests at their endpoint. The relay observer only records directions.
  const workbenchRequested = locate(/peer\.open\(machine, "rpc", "workbench"\)/);
  const workbenchReturned = locate(/workbench = \w+;/, workbenchRequested);
  const workbenchParsed = locate(/const \w+ = workbenchDown\.parse\(/);
  const reply = lines[workbenchParsed].match(/const (\w+) =/)[1];
  const workbenchSent = locate(/const sending = \w+\.send\(body\)/, workbenchReturned);
  const workbenchPost = lines[
    locate(/function send\w*\(payload, \w+, \w+\)/, workbenchReturned)
  ].match(/function send\w*\(payload, \w+, (\w+)\)/)[1];
  const sizeSync = locate(/function createPtySizeSync\(/);
  const fitted = locate(/afterFit: \(\) => \{/, sizeSync);
  const fontHeld = locate(/if \(!fallbackOk && !opts\.faceLoaded\(\)\) return;/, sizeSync);
  const startSized = locate(/opts\.report\(\w+, "start"\)/, sizeSync);
  const attach = locate(/\.send\(JSON\.stringify\(terminalUp\.parse\(\{ t: "attach",/, requested);
  const step = (name, condition = `${timing}?.session`) =>
    `if (${condition}) ${timing}.steps?.push([Date.now(), ${name}]);`;
  const rightMachine = `${timing}?.machine === machine`;
  moments.set(workbenchRequested, step('"workbench open requested"', rightMachine));
  moments.set(workbenchReturned, step('"workbench channel returned"', rightMachine));
  moments.set(
    workbenchParsed + 1,
    step(`"workbench received " + ${reply}.message?.type`, `${rightMachine} && ${reply}.message`),
  );
  moments.set(
    workbenchSent,
    step(`"workbench sent " + (${workbenchPost}?.type ?? "call")`, rightMachine),
  );
  moments.set(fitted + 1, step('"terminal fit completed"'));
  lines[fontHeld] = lines[fontHeld].replace(
    'return;',
    `{ ${step('"terminal waiting for font"')} return; }`,
  );
  moments.set(startSized, step('"terminal start size reported"'));
  moments.set(attach, step('"terminal attach sent"', matching));
  moments.set(
    received,
    [moments.get(received), step(`"terminal received " + ${terminalEvent}.t`, matching)].join('\n'),
  );
}
writeFileSync(
  output,
  lines
    .flatMap((line, index) => (moments.has(index) ? [moments.get(index), line] : [line]))
    .join('\n'),
);
