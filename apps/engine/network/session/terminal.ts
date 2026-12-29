import { randomUUID } from 'node:crypto';
import type { Principal } from '@conduit/protocol/network/access';
import { CHANNEL_WINDOW, type Channel } from '@conduit/protocol/network/channel';
import type {
  TerminalSubmitStatus,
  terminalDown,
} from '@conduit/protocol/network/channel-messages';
import { reconnectDelay } from '@conduit/protocol/reconnect';
import type { ControlCommand, ControlEvent } from '@conduit/workspace/contracts/terminal-control';
import type { CloudSizeViewer } from '@conduit/workspace/contracts/terminal-size';
import type { TermGeometry } from '@conduit/workspace/protocol';
import type { SizeArbiter } from '../../runtime/size-owner';
import type { SessionStream } from './accept';
import { createControl, type Viewer } from './control';
import type { Desk } from './desk';
import { snapshot } from './paint';
import { redrawn } from './redraw';
import type { AuditedRefusal } from './refused-audit';

type Output = ReturnType<typeof terminalDown.parse>;
interface Events {
  data(output: string): void;
  size(size: TermGeometry): void;
  end(reason: 'exited' | 'closed', exitCode: number | null): void;
  gap(): void;
}
interface TerminalPort {
  owner: string;
  machine: string;
  sizeOwner: SizeArbiter;
  canType(who: Principal, session: string): boolean;
  input(session: string, data: string, viewer: CloudSizeViewer, generation: number): boolean;
  submit?(
    session: string,
    data: string,
    viewer: CloudSizeViewer,
    grant: number,
    stillControls: () => boolean,
  ): Promise<TerminalSubmitStatus>;
  observe(
    session: string,
    events: Events,
    signal: AbortSignal,
  ): Promise<{
    firstPaint: string;
    history?: readonly string[];
    size: TermGeometry;
    close(): void;
  } | null>;
  /** The size of its terminal, or null when no program runs in it. */
  running(session: string): TermGeometry | null;
  /** Tells of each output, and of the end of the program. */
  onOutput(session: string, listener: () => void): () => void;
  /** What a session with no running program printed; null when the session is gone. */
  ended(
    session: string,
  ): Promise<{ screen: string; size: TermGeometry; code: number | null } | null>;
  activity(session: string, person: string, action: 'control-given' | 'control-ended'): void;
  desk: Desk;
  /** For the windows of this computer. */
  here(session: string, event: ControlEvent): void;
}
type Client = {
  who: Principal;
  viewer: CloudSizeViewer;
  send(event: Output): void;
  size: TermGeometry;
  close(): void;
};
type Control = ReturnType<typeof createControl>;
interface Room {
  control: Control;
  clients: Set<Client>;
  attaching: Set<Client>;
  /** The terminal has its size already, before it has its picture and control. `before`: what it had until then. */
  opening?: { client: Client; before: TermGeometry };
}
const MAX_QUEUED_BYTES = 1024 * 1024;

export function createTerminalService(port: TerminalPort) {
  const rooms = new Map<string, Room>();
  const here: Viewer = { person: port.owner, device: port.machine };
  function room(name: string) {
    const existing = rooms.get(name);
    if (existing) return existing;
    const clients = new Set<Client>(),
      attaching = new Set<Client>();
    const control = createControl({
      owner: port.owner,
      here,
      canType: (viewer) => [...clients].some((c) => c.who === viewer && port.canType(c.who, name)),
      asked: (who, until) => tellAsked({ t: 'asked', person: who.person, until }),
      over(who, refused) {
        // A time that has passed takes the question away.
        tellAsked({ t: 'asked', person: who.person, until: 0 });
        if (!refused) return;
        for (const c of clients)
          if (c.who === who) c.send({ t: 'refused', error: 'controlled_by_other' });
      },
      changed(previous, next) {
        if (previous && previous.person !== next?.person)
          port.activity(name, previous.person, 'control-ended');
        if (next && previous?.person !== next.person)
          port.activity(name, next.person, 'control-given');
        if (next === here)
          port.sizeOwner.claim(name, { kind: 'app' }, port.sizeOwner.grantOf(name).generation);
        for (const c of clients) {
          if (c.who === next) {
            const { generation } = port.sizeOwner.grantOf(name);
            if (port.sizeOwner.claim(name, c.viewer, generation)) resize(name, c);
          }
          publish(c, control);
        }
        publishHere(name, control);
        if (!next && !clients.size && !attaching.size && rooms.get(name) === result)
          rooms.delete(name);
      },
    });
    function tellAsked(event: ControlEvent) {
      for (const c of clients)
        if (control.owns(c.who) || c.who.person === port.owner) c.send(event);
      if ((event.t === 'asked' && event.until === 0) || port.desk.shows(name))
        port.here(name, event);
    }
    const result: Room = { control, clients, attaching };
    rooms.set(name, result);
    const ago = port.desk.lastKey(name);
    if (ago !== null) control.typedHere(ago);
    return result;
  }
  function resize(name: string, c: Client) {
    const { generation } = port.sizeOwner.grantOf(name);
    return port.sizeOwner.report(name, c.viewer, { claim: false, size: c.size }, generation);
  }
  function publishHere(name: string, control: Control) {
    port.here(name, { t: 'control', person: control.current(), you: control.owns(here) });
  }
  function publish(c: Client, control: Control) {
    c.send({ t: 'control', person: control.current(), you: control.owns(c.who) });
  }
  function open(channel: Pick<Channel, 'name' | 'send' | 'close'>, who: Principal): SessionStream {
    const { name } = channel;
    const current = room(name);
    const { control, clients, attaching } = current;
    const viewer: CloudSizeViewer = { kind: 'cloud', deviceId: who.device, attach: randomUUID() };
    const abort = new AbortController();
    let stop: (() => void) | undefined;
    let ready = false;
    let flight = 0,
      queued = 0;
    let scheduled = false,
      repaint = false,
      painting = false;
    let observer: AbortController | undefined;
    const pending: { event: Output; bytes: number }[] = [];
    let lastControl: string | undefined;
    function schedule() {
      if (scheduled || abort.signal.aborted) return;
      scheduled = true;
      queueMicrotask(drain);
    }
    function drain() {
      scheduled = false;
      if (!ready || painting || abort.signal.aborted) return;
      if (repaint) {
        if (!flight) void paint().catch(() => channel.close('machine_offline'));
        return;
      }
      while (flight < CHANNEL_WINDOW && pending.length && !abort.signal.aborted) {
        const item = pending.shift();
        if (!item) break;
        queued -= item.bytes;
        flight++;
        channel.send(JSON.stringify(item.event)).then(
          () => {
            flight--;
            schedule();
          },
          () => channel.close('machine_offline'),
        );
      }
    }
    function overflow() {
      repaint = true;
      pending.length = queued = 0;
      lastControl = undefined;
      schedule();
    }
    function send(event: Output) {
      if (abort.signal.aborted || repaint) return;
      if (event.t === 'control') {
        const state = JSON.stringify(event);
        if (state === lastControl) return;
        lastControl = state;
        const index = pending.findIndex((item) => item.event.t === 'control');
        if (index >= 0) queued -= pending.splice(index, 1)[0].bytes;
      }
      const bytes =
        event.t === 'output'
          ? Buffer.byteLength(event.data)
          : Buffer.byteLength(JSON.stringify(event));
      if (queued + bytes > MAX_QUEUED_BYTES) return overflow();
      queued += bytes;
      const tail = pending.at(-1);
      if (event.t === 'output' && tail?.event.t === 'output' && tail.bytes + bytes <= 65536) {
        tail.event.data += event.data;
        tail.bytes += bytes;
      } else {
        if (pending.length >= 1024) return overflow();
        pending.push({ event, bytes });
      }
      schedule();
    }
    const eventsOf = (signal: AbortSignal): Events => ({
      data(data) {
        if (!signal.aborted) send({ t: 'output', data });
      },
      size(size) {
        if (!signal.aborted) send({ t: 'size', ...size });
      },
      end(_, code) {
        if (!signal.aborted) send({ t: 'ended', code });
      },
      gap() {
        if (!signal.aborted) overflow();
      },
    });
    /** Shorter when the client leaves. */
    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        const leave = () => {
          clearTimeout(timer);
          resolve();
        };
        abort.signal.addEventListener('abort', leave, { once: true });
      });
    /** The next observer, or null once there is nothing more to see. */
    async function observe() {
      for (let gaps = 0; ; gaps++) {
        // A gap usually passes at once. A screen that is always too large must not keep the engine busy.
        if (gaps > 1) await pause(reconnectDelay(gaps - 2));
        if (abort.signal.aborted) return { stream: null, signal: abort.signal };
        const source = new AbortController();
        const { signal } = source;
        observer = source;
        repaint = false;
        const stream = await port.observe(name, eventsOf(signal), signal);
        if (stream || signal.aborted || !repaint) return { stream, signal };
      }
    }
    /**
     * The first picture then has the size of the window that is about to get control. Only the size goes ahead: until
     * control does, a key pressed at this computer still wins.
     */
    function sizeFirst() {
      const before = port.running(name);
      if (!before || (before.cols === client.size.cols && before.rows === client.size.rows)) return;
      if (current.opening || !control.given(who, port.canType(who, name))) return;
      current.opening = { client, before };
      const onOutput = (listener: () => void) => port.onOutput(name, listener);
      const resizeNow = () => {
        port.sizeOwner.viewing(name, viewer);
        const { generation } = port.sizeOwner.grantOf(name);
        if (port.sizeOwner.claim(name, viewer, generation)) resize(name, client);
      };
      return redrawn(onOutput, resizeNow, abort.signal);
    }
    /** Without control its size doesn't stay. Whoever took over meanwhile has the grant, and so keeps theirs. */
    function opened() {
      const { opening } = current;
      if (opening?.client !== client) return;
      current.opening = undefined;
      if (control.owns(who)) return;
      const { generation } = port.sizeOwner.grantOf(name);
      const report = { claim: false, size: opening.before };
      port.sizeOwner.report(name, viewer, report, generation);
    }
    async function paint() {
      painting = true;
      observer?.abort();
      stop?.();
      stop = undefined;
      const redraw = ready ? undefined : sizeFirst();
      if (redraw) await redraw;
      const { stream, signal } = await observe();
      if (signal.aborted) return stream?.close();
      if (!stream) {
        const over = await port.ended(name);
        if (abort.signal.aborted) return;
        // `session_ended` makes the client drop the agent, so it is only for one that is gone.
        if (!over) return channel.close('session_ended');
        await channel.send(JSON.stringify({ t: 'snapshot', data: over.screen, ...over.size }));
        await channel.send(JSON.stringify({ t: 'ended', code: over.code }));
        return;
      }
      stop = () => stream.close();
      await channel.send(
        JSON.stringify({
          t: 'snapshot',
          data: ready ? stream.firstPaint : snapshot(stream.history ?? [], stream.firstPaint),
          ...stream.size,
        }),
      );
      if (signal.aborted) return;
      if (!ready) {
        ready = true;
        attaching.delete(client);
        clients.add(client);
        port.sizeOwner.viewing(name, viewer);
        control.attach(who, port.canType(who, name));
        opened();
      }
      publish(client, control);
      for (const request of control.pending(who)) send({ t: 'asked', ...request });
      painting = false;
      schedule();
    }
    const client: Client = {
      who,
      viewer,
      send,
      size: { cols: 80, rows: 24 },
      close: () => dispose(null),
    };
    attaching.add(client);
    function dispose(reason: Parameters<SessionStream['dispose']>[0]) {
      if (abort.signal.aborted) return;
      abort.abort();
      observer?.abort();
      attaching.delete(client);
      opened();
      stop?.();
      pending.length = 0;
      clients.delete(client);
      if (reason !== 'machine_offline' || !port.canType(who, name)) control.release(who, false);
      control.disconnect(who);
      port.sizeOwner.left(name, viewer);
      const kept = control.current() !== null && !control.owns(here);
      if (!clients.size && !attaching.size && !kept && rooms.get(name) === current) {
        control.close();
        rooms.delete(name);
      }
    }
    const refused = () => send({ t: 'refused', error: 'controlled_by_other' });
    return {
      dispose,
      restrict() {
        if (!port.canType(who, name)) control.release(who, false);
      },
      async handle(frame): Promise<AuditedRefusal | undefined> {
        if (abort.signal.aborted || frame.kind !== 'terminal') return;
        const cmd = frame.body;
        if (cmd.t === 'attach') {
          client.size = { cols: cmd.cols, rows: cmd.rows };
          await paint();
          return;
        }
        if (!ready) {
          channel.close('invalid');
          return;
        }
        switch (cmd.t) {
          case 'input': {
            const { generation } = port.sizeOwner.grantOf(name);
            if (!control.owns(who) || !port.input(name, cmd.data, viewer, generation)) {
              // Ahead of this input's acknowledgement, so the client still knows which text it was.
              drain();
              await channel
                .send(JSON.stringify({ t: 'refused', error: 'controlled_by_other' }))
                // The channel is gone, and the viewer with it.
                .catch(() => {});
              return 'controlled_by_other' as const;
            }
            break;
          }
          case 'submit': {
            const keepsControl = () =>
              !abort.signal.aborted && control.owns(who) && port.canType(who, name);
            const { generation } = port.sizeOwner.grantOf(name);
            const status =
              keepsControl() && port.submit
                ? await port.submit(name, cmd.data, viewer, generation, keepsControl)
                : 'unavailable';
            send({ t: 'submitted', requestId: cmd.requestId, status });
            if (status === 'unavailable' && !control.owns(who))
              return 'controlled_by_other' as const;
            break;
          }
          case 'resize':
            client.size = { cols: cmd.cols, rows: cmd.rows };
            if (!control.owns(who) || !resize(name, client)) refused();
            break;
          case 'take':
          case 'ask':
            if (!control.ask(who)) refused();
            break;
          case 'answer':
            if (!control.answer(who, cmd.person, cmd.allow)) refused();
            break;
          case 'release':
            control.release(who);
            break;
        }
      },
    };
  }
  /** What a window that shows this agent has to know at once. */
  function tellHere(name: string) {
    const control = rooms.get(name)?.control;
    if (!control) return;
    publishHere(name, control);
    for (const request of control.pending(here)) port.here(name, { t: 'asked', ...request });
  }
  return {
    open,
    recheckAccess() {
      for (const [name, { control }] of rooms)
        control.recheckDisconnected((viewer) => port.canType({ ...viewer, via: 'client' }, name));
    },
    /** Its windows show other agents now, these among them for the first time. */
    deskChanged(added: readonly string[]) {
      for (const [name, { control }] of rooms) if (!port.desk.shows(name)) control.leaveHere();
      for (const name of added) tellHere(name);
    },
    /** A key pressed at this computer. False when somebody else has control. */
    typedHere(session: string) {
      return rooms.get(session)?.control.typedHere() ?? true;
    },
    /** Somebody else types to this agent now. */
    takenFromHere(session: string) {
      const current = rooms.get(session)?.control;
      return !!current && current.current() !== null && !current.owns(here);
    },
    commandHere(session: string, command: ControlCommand) {
      if (command.t === 'release') port.desk.left(session);
      const control = rooms.get(session)?.control;
      if (!control) return;
      if (command.t === 'take') control.ask(here);
      else if (command.t === 'release') control.release(here);
      else control.answer(here, command.person, command.allow);
    },
    mayPaste(session: string, who: Principal) {
      const room = rooms.get(session);
      return (
        !!room &&
        port.canType(who, session) &&
        [...room.clients].some(
          ({ who: viewer }) =>
            viewer.device === who.device &&
            viewer.person === who.person &&
            room.control.owns(viewer),
        )
      );
    },
    controller: (session: string) => rooms.get(session)?.control.current() ?? null,
    holder: (session: string) => rooms.get(session)?.control.holder() ?? null,
    close() {
      for (const { clients, control, attaching } of rooms.values()) {
        for (const c of attaching) c.close();
        for (const c of clients) c.close();
        control.close();
      }
      rooms.clear();
    },
  };
}
