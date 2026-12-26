// A stand-in for gopls: it answers a hover with the text it holds, and writes down what it is told beside itself.
const { appendFileSync } = require('node:fs');
const { join } = require('node:path');

const note = (what) =>
  appendFileSync(
    join(__dirname, 'gopls.jsonl'),
    `${JSON.stringify({ pid: process.pid, ...what })}\n`,
  );
const texts = new Map();
let pending = Buffer.alloc(0);

function send(message) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function receive({ id, method, params }) {
  const uri = params?.textDocument?.uri;
  switch (method) {
    case 'initialize': {
      const capabilities = { textDocumentSync: 1, hoverProvider: true };
      return send({ id, result: { capabilities } });
    }
    case 'textDocument/didOpen':
      texts.set(uri, params.textDocument.text);
      return note({ did: 'open', uri, text: params.textDocument.text });
    case 'textDocument/didChange':
      texts.set(uri, params.contentChanges.at(-1).text);
      return note({ did: 'change', uri, text: texts.get(uri) });
    case 'textDocument/didClose':
      texts.delete(uri);
      return note({ did: 'close', uri });
    case 'textDocument/hover':
      return send({
        id,
        result: { contents: { kind: 'plaintext', value: `stub: ${texts.get(uri)}` } },
      });
    case 'exit':
      return process.exit(0);
    default:
      if (id !== undefined) send({ id, result: null });
  }
}

note({ did: 'start' });
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  for (;;) {
    const head = pending.indexOf('\r\n\r\n');
    if (head < 0) return;
    const length = Number(/Content-Length: (\d+)/i.exec(pending.subarray(0, head).toString())[1]);
    const end = head + 4 + length;
    if (pending.length < end) return;
    const body = pending.subarray(head + 4, end).toString();
    pending = pending.subarray(end);
    receive(JSON.parse(body));
  }
});
