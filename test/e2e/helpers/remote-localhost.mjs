/** What the two remote-localhost scenarios, browser and Desktop, share. */
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { echo, listen } from './localhost-pages.mjs';
import { htmlPage } from './middle-click-fixture.mjs';

export const title = 'Remote localhost';
/** An agent with Conduit's tools, on the machine that has no window of its own. */
export const TOOLS_AGENT = 'Agent tools';

export const tabNamed = (page, text) => page.locator('.tabbar .tab').filter({ hasText: text });
/** A tab has the end of its address until its page has loaded and named it. */
export const openedTab = (page, path) => tabNamed(page, new RegExp(`Agent page|${path}`));
const SHOTS = process.env.CONDUIT_E2E_SHOTS;

export async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

const block = 'position:absolute;left:0;width:200px;height:50px;';

/** Everything a phase reads is text on the page, so one look at it says what the page got. */
function home({ port, second, load }) {
  return htmlPage(
    'Agent page',
    `<form method="post" action="/login">
       <input type="hidden" name="user" value="sam"><button id="form" style="${block}top:0">Sign in</button>
     </form>
     <form method="post" action="http://forms.invalid/take">
       <button id="outside" style="${block}top:60px">Send elsewhere</button>
     </form>
     <a id="old" href="/old" style="${block}top:120px;display:block">old address</a>
     <button id="reload" style="${block}top:180px" onclick="location.reload()">Reload page</button>
     <div style="position:absolute;top:240px">
       <h1>Agent page</h1>
       <p id="load">${load}</p><p id="echo"></p><p id="who"></p><p id="private">closed</p>
       <p id="stream"></p><p id="second"></p><p id="refused"></p>
     </div>
     <script>
       const show = (id, text) => { document.getElementById(id).textContent = text; };
       const refused = [];
       document.addEventListener('securitypolicyviolation', (e) => {
         refused.push(new URL(e.blockedURI).host);
         show('refused', refused.sort().join(' '));
       });
       const socket = new WebSocket('ws://localhost:${port}/echo');
       socket.onopen = () => socket.send('over the channel');
       socket.onmessage = (e) => show('echo', e.data);
       fetch('/whoami').then((r) => r.text()).then((text) => {
         show('who', text);
         if (text !== 'sam') return;
         const behind = new WebSocket('ws://localhost:${port}/private');
         behind.onopen = () => behind.send('behind the login');
         behind.onmessage = (e) => show('private', e.data);
       });
       new EventSource('/events').onmessage = (e) => show('stream', e.data);
     </script>
     <script src="http://localhost:${second}/lib.js" onload="show('second', window.lib)"></script>
     <script src="http://public.invalid/lib.js"></script>`,
  );
}

/** The agent's two servers, and the viewer's own on the same port. */
export async function servers() {
  const sockets = new Set();
  const streams = new Set();
  const seen = { viewer: 0, second: 0, loads: 0, logins: [] };
  const signedIn = (req) => /(^|; )sid=secret(;|$)/.test(req.headers.cookie ?? '');
  let port;
  let second;
  const agent = createServer((req, res) => {
    const send = (status, headers, body) => res.writeHead(status, headers).end(body);
    const html = (body) => send(200, { 'content-type': 'text/html' }, body);
    if (req.url === '/') return html(home({ port, second, load: ++seen.loads }));
    if (req.url === '/whoami') return send(200, {}, signedIn(req) ? 'sam' : 'nobody');
    if (req.url === '/login') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      return req.on('end', () => {
        seen.logins.push(`${req.method} ${body}`);
        send(303, { location: '/', 'set-cookie': 'sid=secret; Path=/; HttpOnly; SameSite=Lax' });
      });
    }
    if (req.url === '/old') return send(302, { location: '/landed' });
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: stream ${seen.loads}\n\n`);
      streams.add(res);
      return res.on('close', () => streams.delete(res));
    }
    const name = req.url.slice(1);
    html(htmlPage(name, `<h1>${name}</h1>`));
  });
  agent.on('upgrade', (req, socket) => {
    if (req.url === '/private' && !signedIn(req))
      return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    echo(req, socket, sockets);
  });
  port = await listen(agent, 0, '127.0.0.1');
  const other = createServer((_req, res) =>
    res
      .writeHead(200, { 'content-type': 'application/javascript' })
      .end("window.lib='second port'"),
  );
  other.on('connection', () => {
    seen.second += 1;
  });
  second = await listen(other, 0, '127.0.0.1');
  const viewer = createServer((_req, res) => res.end(htmlPage('Viewer', '<h1>Viewer</h1>')));
  viewer.on('connection', () => {
    seen.viewer += 1;
  });
  await listen(viewer, port, '::1');
  return {
    port,
    second,
    url: (path = '') => `http://localhost:${port}/${path}`,
    seen,
    sockets,
    streams,
    close() {
      for (const socket of sockets) socket.destroy();
      for (const server of [agent, other, viewer]) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}
