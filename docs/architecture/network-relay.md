# Relay protocol

What a device and Conduit Cloud's relay say to each other. Schemas are in `packages/protocol/network/`; decisions are in ADR 0008.

**Connect.** WebSocket at `/v2/relay`, MQTT 3.1.1, clean session. Engines use the device UUID as their client id. Clients use `<device>:<page>` with a fresh page UUID on each load.
The password is `Admission.token`. The username begins with a signed connection record, a colon and a new UUID for this socket (its epoch).
The record is an ES256 JWS of type `conduit-connection-v1+jws` containing `origin`, `device`, `epoch`, `expiresAt` and a temporary P-256 public key `encrypt`. A reconnecting page appends the last acknowledged epoch and each attempt since, separated by colons. It keeps up to 32 entries, retaining the first and the most recent attempts.
The relay replaces a socket with the same client id. It refuses a displaced page whose history omits the live epoch, or an eleventh connection for a device,
with CONNACK code 2. Retry starts a fresh page id in place. The relay pings every 7.5 seconds and drops a silent socket at the next check.
Each socket subscribes at QoS 1 to `v2/to/<client id>` and `v2/notices/<device>`. Notices carry `NetworkEvent` to all pages.

**Renew.** The device gets a new admission over HTTP and publishes `{ token, proof }` (the renewed record for the same key) at QoS 1, not retained, to `v2/admission/<device>`. The relay checks that the token is live and belongs
to the same device and person, then replaces the socket's token and expiry and keeps the epoch. The PUBACK means accepted. The device starts at half the admission's life and
retries. The relay closes the socket at the current admission's own expiry if none was accepted. A new admission doesn't cancel the previous one. Nobody may subscribe to this topic,
and its payload is never logged.

**Frames.** Published to `v2/to/<target>` as `{ from, epoch, ciphertext }`. The relay checks that `from` is the sender, that `canRoute(from, to)` holds, and that `epoch` belongs to a live socket of the target device.
The relay routes to that socket's client id and stamps frames from pages with `senderEpoch`. The receiver checks it against the sealed header.
`GET peers/:id` returns `connections` containing one `{ epoch, proof }` per live socket alongside the default `epoch`. A peer verifies the selected proof against the certified device signing key and checks the origin, device, epoch and expiry before using its public key. It looks up a fresh proof when that record expires. A live channel never uses the offline mail key. A device may publish only frames and renewals.

**Refusals.** A frame that can't be delivered never closes the sender's socket. The relay drops it and publishes `{ refused, to, epoch }` to `v2/to/<sender client id>`, where `refused` is `stale`,
`machine_offline` or `no_access`. Without a path the answer is always `no_access`, whether the target is online, offline or doesn't exist. When a target disconnects or loses access,
the relay sends the refusal unasked to devices that exchanged frames with it on this connection. Only the relay publishes refusals.

**Limits.** A frame is at most 960 KiB. A receiver has 60 seconds to drain before its socket is closed.

**MQTT over WebSocket.** One MQTT packet may span several WebSocket messages, and one message may hold several packets. Both ends read a byte stream.

## Between two devices

Each recipient compares signed timestamps against the fastest authenticated arrival on that link.
It rejects a frame delayed by ten seconds or more and ends the affected channels.
A restart can carry a random probe. The other side echoes it in a sealed pong.
Only a matching reply in under ten seconds can move the clock estimate back after a clock adjustment.
Until the first frame arrives, the receiver allows two minutes of clock difference.

The following messages are sealed inside `ciphertext`. A link is one connection of each of two devices. It carries the frames of its channels and four messages of its own.
Those four go ahead of waiting channel frames and are sent even when the window below is full.

| Message | Sent | Effect |
|---|---|---|
| `ping` | Every 15 seconds while a channel is open | The other side answers `pong`. The link is lost if nothing at all arrives for 30 seconds after the ping, or no `pong` within 120 |
| `pong` | For each `ping` or restart probe | Echoes the probe if present |
| `opened {sequence}` | After each 2 MiB opened, and after a gap | Every frame up to `sequence` leaves the sender's window |
| `restart {highest}` | First, after this side dropped its channels | The other side ends the channels this one ended. `highest` is the last channel number this side had heard of, so channels opened since then stay |

**Nothing is sent twice.** Frames are numbered. After a gap nobody knows whether a keystroke, an answer or a `close` was lost, so every channel on the link ends with `machine_offline`.
A `restart` may follow a gap. Whoever needs a channel opens a new one.

**Window.** A sender keeps at most 8 MiB sent to one device and not yet reported as opened. The rest waits on its side.

**Limits for each sender.** A device counts what each other device makes it hold, so one sender can't use up another's room.

| Limit | Beyond it |
|---|---|
| 8 unacknowledged frames on a channel | All channels close with `limit` |
| 64 Mi characters in one message | That channel closes with `limit` |
| 128 Mi characters received on all channels and not yet taken | All channels close with `limit` |
| 256 channels | Opening one more fails with `limit`. A device that opens more than 256 itself loses all its channels |
| 16 MiB waiting to be opened | What waits is dropped and the channels close with `limit` |

After "all channels close", the link takes no channels until one side reconnects. After the last one it recovers by itself, once the waiting frames are gone.
