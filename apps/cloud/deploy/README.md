# Deploy Conduit Cloud

Use one Linux host per state directory. The client, API and WebSocket relay share
one HTTPS origin. Each preview gets its own host on a separate wildcard domain.
The examples use `conduit.example.com` and `*.preview.example.net`. Replace both
throughout the configuration. Keep the preview domain free of shared cookies.

## Build and rehearse locally

Use Linux amd64 or arm64, the Node version in `.tool-versions`, Git with SHA-256
support at `/usr/bin/git`, GNU tar, ldd and Bubblewrap. Build on a trusted release
host. The image includes that host's Node, Git and their shared libraries. Rebuild
when those packages receive updates.

```sh
npm ci --no-audit --no-fund
npm run verify:network:deployment
mkdir -p out
node apps/cloud/deploy/build-image.mjs out/cloud.oci https://conduit.example.com preview.example.net
```

To enable Lite installation, append the path to the combined `conduit-lite.json`
release manifest as the last argument to `build-image.mjs`. The image includes
the manifest and both scripts. Changing a release requires a new image. Without
a manifest the shell exits with status 1 and PowerShell raises an error without
closing the window.

On Linux x64 or macOS arm64 run `curl -fsSL https://conduit.example.com/install | sh`.
On Windows x64 use `irm https://conduit.example.com/install.ps1 | iex` in PowerShell.
Use the same client origin in the build and server configuration.

Choose a new output directory for each build. The check builds a disposable OCI
image, verifies its descriptors and starts its entry point in Bubblewrap. It signs
in against a loopback provider, submits a Library change and stops the server.
It takes an online backup, deletes the original state, restores it and signs in again.
It checks the account, public signing key and pending file. Run the nginx and
browser checks below separately.

## Configure the server

Copy [server.example.json](server.example.json) to a protected
`/etc/conduit/server.json`. Set the exact HTTPS origin without a trailing slash.
Register `/v2/auth/github/callback` and `/v2/auth/google/callback` under that
origin with the providers you use. Remove unused providers. Supply credentials
and an SMTP URL and sender address through the protected file. Keep this file
outside the image. Leave the test issuer unset.

Use a local OCI runtime with the host network namespace so nginx can reach
`127.0.0.1:8787`. Mount the config read-only, give UID 10001 a persistent
private directory at `/var/lib/conduit`, and provide a writable temporary
filesystem at `/tmp`. Keep the rest of the image read-only. Run one writer.
For a systemd installation, extract the image's `/opt/conduit` on a compatible
host with Git and install [conduit-network.service](conduit-network.service).
Use the `conduit-server` user for state and grant its group read access to the
config. Keep the executable and web files owned by root.

## Configure ingress

Publish the image's `/opt/conduit/web` at the same path on the nginx host.
Copy the image's generated `/opt/conduit/conduit.nginx.conf` into
`/etc/nginx/conf.d`. The [source template](conduit.nginx.conf) contains policy
placeholders that the image build fills in. Supply the certificates and private keys. Load nginx's MIME types.
The client HTML fallback requires an `Accept` header containing `text/html`.
A missing header or `*/*` alone gives 404 for client pages. The installer
endpoints and static files work without this header.
Keep the proxy on loopback and overwrite `X-Forwarded-For` with the incoming
address. The API trusts this header from loopback. A missing address disables
network matching on Connect and groups those requests under one limit.

Before the first deployment, run `nginx -t` on the nginx host with the generated
configuration from the actual release image and its certificates. The image
rehearsal checks the policies without starting nginx. Repeat the check before
each reload. Check `/v2/health` over HTTPS and verify a
WebSocket upgrade at `/v2/relay`. Sign in from the client. Open a preview and
check that its bootstrap and service worker load, that its responses set no
cookies and that `/v2/account` and `/index.html` on the preview host return 404.
The wildcard host serves only three files under `/__conduit/`. Never forward
preview requests to the API. Keep access logs off because URLs can carry codes.
Monitor health, service restarts, the log's fault records, disk and memory use.

## Read the log

Conduit Cloud writes one JSON line for each event to standard output, so under
systemd the journal holds it. It writes no log file. Install
[journald.conf](journald.conf) to keep the journal within 200 MB. That limit
covers the whole computer's journal, so use the host for Conduit Cloud only.

```sh
journalctl -u conduit-network -o cat | jq -cR 'fromjson? | select(.severity=="ERROR" or .severity=="FATAL")'
journalctl -u conduit-network -o cat | jq -cR 'fromjson? | select(.trace_id=="<32 hex digits>")'
```

`fromjson?` skips the lines that systemd and Node write themselves.

| Event | When |
|---|---|
| `cloud.ready`, `cloud.start_failed`, `process.uncaught_error` | Start, and an error that ends the process. After `cloud.start_failed`, check the configuration, the data directory and the port |
| `request.refused`, `request.failed`, `request.slow` | A request that was refused, failed, or took over 2 seconds. A slow one whose caller left has the result `aborted`. Other requests are only counted. Writes refused during a backup, and requests during a stop, are refusals |
| `<place>.fault` | A fault, such as `handler.fault` or `library.fault`, with its type, code and stack frames |
| `invites.key_replaced` | A damaged invitation key was replaced |
| `health.summary` | Every 5 minutes and at a normal stop: memory, request counts and times, relay connections and how many were refused, errors, disk |
| `traffic.summary` | Every hour and at a normal stop: the seconds covered and `relayBytes`, the bytes the relay sent |

Ten records a minute are written for one route and result, and for one fault.
The rest become one record with a `repeats` count. Each `request` event also
stops at 40 records and 20 counts a minute in all; `limitedRequests` counts the
requests left out. A record holds no name,
address, id of a person or device, path, query, header, body or error text. Its
`trace_id` is the one the caller sent. An unknown address is `unmatched`.

`relayBytes` leaves out API answers, the web files (nginx sends those) and what
encryption and WebSocket framing add. Google's network graph for the host shows
the server's total.

## Back up and restore

Mount a second private volume at `/var/lib/conduit-recovery` for the removal
log. Keep it outside the backup and preserve it across restores. Mount a writable
backup volume, for example at `/var/backups/conduit`. Run the image command
as the service user with the same mounts as the running server.

```sh
conduit-cloud backup /var/backups/conduit/snapshot-001
```

Use a new destination. The command reaches the server over its private socket.
Health checks, reads and heartbeats continue. Other writes can receive HTTP 503
while SQLite and Library references are captured. Retry those writes after the
snapshot starts copying. The backup includes the signing key, pending file keys
and Git objects. Encrypt it before moving it off the host. Keep credentials,
TLS material and the latest removal log separately protected.

For recovery, stop the server, hold public traffic and keep the old state
directory intact. Point the configuration at a fresh, absent data directory
inside a writable parent volume. Mount the current removal log and the snapshot.
Run the same image with the command as its entry point.

```sh
conduit-cloud restore /var/backups/conduit/snapshot-001
```

Restore invalidates all sessions and pending sign-ins. It replays access changes,
Library erasures and mail acknowledgements since the backup. If a crash left an
unresolved transaction, restart the original server with its journal if possible.
Otherwise restore applies unresolved removals and skips unresolved additions.
Check the counts printed by the command and review affected memberships and shares.

Without a matching log marker, restore revokes all devices, clears grants,
pending mail and passkeys, and suspends every non-owner membership. Owners must
sign in through a provider and confirm members within five minutes. Reconnect
machines and share resources again. Later ownership changes and erasures cannot
be recovered without the journal. Check them before allowing anyone to sign in. Compare
`/v2/keys` with your saved keys and verify approved and pending Library files
before reopening ingress.

When retiring a backup, run `conduit-cloud forget /var/backups/conduit/snapshot-001`
through the running server before deleting the snapshot. The server must have
access to both the snapshot and the current recovery volume. This
retires all copies of that snapshot and prunes journal entries older than the
oldest retained backup. A forgotten snapshot loses its access and erasure history.

A handover records the new owner's name, email address, picture and sign-in
provider identifiers in the removal log. Restoring an older backup may need
them even after that account is deleted. Forgetting the last backup that needs
the handover removes that information from the log. Retire any separate copies
of the log on the same schedule.
