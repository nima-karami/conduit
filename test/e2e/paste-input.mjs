const OPEN = '\x1b[200~';
const CLOSE = '\x1b[201~';

// onData and PTY reads can split the markers or deliver unrelated input between pastes.
export function bracketedPastes(input) {
  const pastes = [];
  let start = input.indexOf(OPEN);
  while (start !== -1) {
    const payloadStart = start + OPEN.length;
    const end = input.indexOf(CLOSE, payloadStart);
    if (end === -1) break;
    pastes.push({ text: input.slice(payloadStart, end), end: end + CLOSE.length });
    start = input.indexOf(OPEN, end + CLOSE.length);
  }
  return pastes;
}
