import * as z from '@conduit/protocol/zod-mini';
import { parseStrictJson } from '../strict-json';
import { ChannelClosed } from './channel';
import { type CloudAnswer, type CloudBody, type CloudRoute, cloudRoutes } from './cloud-api';
import { type Admission, type challengeProof, type DeviceKeys, PROOF_TYPE } from './identity';
import { libraryRoutes } from './library';
import { type NetworkResult, networkFailure } from './result';
import { signJws } from './verify';

const ANSWER_WAIT_MS = 30_000;
const ANSWER_STALL_MS = 15_000;
/** A full mailbox of ciphertext, and 2 MiB for its routing records. */
const ANSWER_BYTES = 66 * 1024 * 1024;

type Names<Path extends string> = Path extends `${string}:${infer Name}/${infer Rest}`
  ? Name | Names<Rest>
  : Path extends `${string}:${infer Name}`
    ? Name
    : never;
type Params<Route extends string> = [Names<Route>] extends [never]
  ? { params?: undefined }
  : { params: Record<Names<Route>, string> };
type Body<Input> = Record<string, never> extends Input ? { body?: Input } : { body: Input };
type Options = { signal?: AbortSignal };
/** The last argument may be left out when the route needs nothing. */
type Argument<Request> = Record<string, never> extends Request ? [Request?] : [Request];

export type LibraryRoute = keyof typeof libraryRoutes;
type LibraryTable = typeof libraryRoutes;
type Query<Route extends LibraryRoute> = LibraryTable[Route] extends {
  query: infer Q extends z.ZodMiniType;
}
  ? { query: z.input<Q> }
  : { query?: undefined };
export type CloudRequest<Route extends CloudRoute> = Params<Route> &
  Body<CloudBody<Route>> &
  Options;
export type LibraryRequest<Route extends LibraryRoute> = Params<Route> &
  Query<Route> &
  Body<z.input<LibraryTable[Route]['body']>> &
  Options;

export interface CloudCaller {
  call<Route extends CloudRoute>(
    route: Route,
    ...request: Argument<CloudRequest<Route>>
  ): Promise<NetworkResult<CloudAnswer<Route>>>;
  library<Route extends LibraryRoute>(
    network: string,
    route: Route,
    ...request: Argument<LibraryRequest<Route>>
  ): Promise<NetworkResult<z.output<LibraryTable[Route]['result']>>>;
}
/** How a Node program follows its calls. This package runs in the browser too, so it can't itself. */
export interface CloudCallerHooks {
  headers?: () => Record<string, string>;
  /** `route` is the pattern, never the address. `signal` is the caller's own, if it gave one. */
  around?: <T extends NetworkResult<unknown>>(
    route: string,
    call: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
}
type Outgoing = {
  params?: Record<string, string>;
  query?: unknown;
  body?: unknown;
  signal?: AbortSignal;
};
type Table = { body: z.ZodMiniType; query?: z.ZodMiniType; result: z.ZodMiniType };

export function isCloudOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    return (
      url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && local))
    );
  } catch {
    return false;
  }
}

async function readAnswer(response: Response, progress: () => void): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Empty answer');
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    let bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      progress();
      bytes += part.value.length;
      if (bytes > ANSWER_BYTES) throw new Error('Answer exceeds limit');
      text += decoder.decode(part.value, { stream: true });
    }
    return parseStrictJson(text + decoder.decode(), ANSWER_BYTES);
  } finally {
    // The answer is complete, or its error is on its way.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/**
 * `token` gives an admission token for engines and Desktop. A browser returns null: its cookie goes along
 * instead, and only to the page's own origin. It is asked again with the token the Cloud refused: that is a
 * sign-out only if the Cloud admits the device no more. An admission also ends while a computer sleeps.
 */
export function createCloudCaller(
  options: {
    origin: string;
    token: (refused?: string) => Promise<string | null>;
  } & CloudCallerHooks,
): CloudCaller {
  if (!isCloudOrigin(options.origin)) throw new Error('Not a Conduit Cloud origin');

  async function send(
    route: string,
    prefix: string,
    table: Table,
    open: boolean,
    { params = {}, query, body = {}, signal }: Outgoing = {},
  ): Promise<NetworkResult<unknown>> {
    const input = table.body.safeParse(body);
    const search = table.query?.safeParse(query);
    // A URL drops dot segments even when they are escaped, which would call a different route.
    const shortens = Object.values(params).some((value) => /^\.{0,2}$/.test(value));
    if (!input.success || search?.success === false || shortens)
      return { ok: false, error: 'invalid' };
    const [method, pattern] = route.split(' ');
    const path = pattern.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name]));
    const url = new URL(`/v2/${prefix}${path}`, options.origin);
    for (const [name, value] of Object.entries((search?.data as object | undefined) ?? {}))
      if (value !== undefined) url.searchParams.set(name, String(value));

    async function exchange(token: string | null): Promise<NetworkResult<unknown>> {
      const deadline = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const allow = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => deadline.abort(), ms);
      };
      try {
        allow(ANSWER_WAIT_MS);
        const response = await fetch(url, {
          method,
          credentials: token ? 'omit' : 'same-origin',
          redirect: 'error',
          cache: 'no-store',
          signal: signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal,
          headers: {
            ...options.headers?.(),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
          },
          body: method === 'GET' ? undefined : JSON.stringify(input.data),
        });
        allow(ANSWER_STALL_MS);
        const answer = await readAnswer(response, () => allow(ANSWER_STALL_MS));
        const failure = networkFailure.safeParse(answer);
        if (failure.success) return failure.data;
        const success = z
          .strictObject({ ok: z.literal(true), value: table.result })
          .safeParse(answer);
        return success.success ? success.data : { ok: false, error: 'invalid' };
      } catch {
        return { ok: false, error: deadline.signal.aborted ? 'timeout' : 'cloud_unreachable' };
      } finally {
        clearTimeout(timer);
      }
    }
    const token = async (refused?: string) => (open ? null : await options.token(refused));
    async function renewed(refused: string) {
      try {
        const next = await token(refused);
        return next === refused ? null : next;
      } catch (error) {
        if (error instanceof ChannelClosed && error.code === 'no_access') return null;
        throw error;
      }
    }
    try {
      const first = await token();
      const answer = await exchange(first);
      if (!first || answer.ok || answer.error !== 'signed_out' || signal?.aborted) return answer;
      const next = await renewed(first);
      return next ? await exchange(next) : answer;
    } catch (error) {
      if (error instanceof ChannelClosed && error.code) return { ok: false, error: error.code };
      return { ok: false, error: 'cloud_unreachable' };
    }
  }

  const followed = (
    route: string,
    call: () => Promise<NetworkResult<unknown>>,
    signal?: AbortSignal,
  ) => (options.around ? options.around(route, call, signal) : call());

  return {
    call: (route, ...[request]) =>
      followed(
        route,
        () => send(route, '', cloudRoutes[route], cloudRoutes[route].by === 'anyone', request),
        request?.signal,
      ) as never,
    library: (network, route, ...[request]) =>
      followed(
        route,
        () =>
          send(
            route,
            `library/${encodeURIComponent(network)}/`,
            libraryRoutes[route],
            false,
            request,
          ),
        request?.signal,
      ) as never,
  };
}

/** Proves the device's key and gets five minutes of access. `use: 'certificate'` proofs are made the same way. */
export async function signChallenge(
  cloud: CloudCaller,
  origin: string,
  keys: DeviceKeys,
  use: z.infer<typeof challengeProof>['use'],
  signal?: AbortSignal,
): Promise<NetworkResult<string>> {
  const challenge = await cloud.call('POST challenges', { body: { device: keys.id }, signal });
  if (!challenge.ok) return challenge;
  const { id, nonce } = challenge.value;
  return {
    ok: true,
    value: await signJws(
      { challenge: id, nonce, device: keys.id, origin, use },
      PROOF_TYPE,
      keys.signKey,
    ),
  };
}
export async function requestAdmission(
  cloud: CloudCaller,
  origin: string,
  keys: DeviceKeys,
  signal?: AbortSignal,
): Promise<NetworkResult<Admission>> {
  async function attempt() {
    const proof = await signChallenge(cloud, origin, keys, 'admission', signal);
    if (!proof.ok) return proof;
    return cloud.call('POST admissions', { body: { proof: proof.value }, signal });
  }
  let admission = await attempt();
  if (!admission.ok && admission.error === 'expired' && !signal?.aborted)
    admission = await attempt();
  if (admission.ok && admission.value.device !== keys.id) return { ok: false, error: 'signed_out' };
  return admission;
}
