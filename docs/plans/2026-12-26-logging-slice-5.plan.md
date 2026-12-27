# Google Cloud Logging: preparation only

Tier: FULL. Slice 5 of [Logging and observability](../specs/2026-12-26-observability.md) (CON-193). Builds on slice 4.

**State:** steps and cost only. Nothing is installed, and no setting has changed. **Switching it on is the owner's decision.**

**Result, if switched on:** Conduit Cloud's own records can be searched away from the server, its errors are grouped, and an alert goes out before a
person reports a problem. Logs from people's computers are not part of this.

## In short

| Question | Answer |
|---|---|
| Cost a month | **$0 expected** for logs. Alert rules cost about $1.40 for four, from September 2027 at the earliest |
| What leaves the server | Only the records that Conduit Cloud declares, plus the name, number, zone and project of the server |
| The open risk | Memory. The server has 1 GB, and Google publishes no figure for its agent on the pages read. Step 2 measures it |
| Turning it off | Two commands on the server. What was stored disappears after 30 days, or at once if deleted |

## A change to the spec: a file, not the journal

The spec has Google's agent read the system journal. That journal holds every service's lines, such as sign-ins to the server with their addresses. The
documentation read shows no way to limit the agent to one service, and doesn't say which journal fields it sends. A filter of our own could let
everything through if it named the wrong field.

**Proposed instead:** systemd appends Conduit Cloud's standard output to a file of its own, and the agent reads that file only.

- Standard output holds nothing but declared records. Node's and systemd's own lines stay in the journal and never leave.
- `logrotate` keeps the file within 200 MB: 50 MB each, three old ones, `copytruncate`.
- The README's commands then read the file. The journal limit stays.

## Cost

Prices from [Google Cloud Observability pricing][price], read on 2026-12-27.

| Item | Price | Ours |
|---|---|---|
| Log storage | First 50 GiB a month for each project free, then $0.50 per GiB, 30 days included | 6 to 56 MB of summaries. Refusals under a constant flood, held at 60 lines a minute: about 0.8 GB. **$0** |
| Longer than 30 days | $0.01 per GiB a month | Not used |
| Error Reporting | No charge | $0 |
| The agent's metrics | First 150 MiB a month free, then $0.258 per MiB | Switched off |
| Alert rules | $0.35 a month for each metric in a rule, plus $0.50 per million points read, no sooner than 2027-09-01 | Four rules: about **$1.40** |

ASSUMED: nothing else in the project writes many logs, as the free amount is for the whole project. The page doesn't say clearly whether a rule on log
text pays the $0.35, so all four are counted.

## What leaves the server

| Leaves | Never leaves |
|---|---|
| The events in `apps/cloud/log.ts` with their declared fields: route pattern, result, status, time taken, trace id | Names, email and IP addresses, ids of people and devices |
| Error type, known code, and stack frames with file names of our own bundle | Error text, folders, headers, queries, bodies |
| Counts: requests, relay bytes, memory, disk | Message, terminal and file content |
| Added by Google: the server's name, its number, zone and project ([configuration][config]) | The system journal and `/var/log`, both of which the agent would read by default |

## Steps, once the owner says yes

Each step is done by the lead or the owner. Stop at the first one that fails.

1. **Try it away from the real server.** Make a temporary server of the same size and system, with Conduit Cloud and made-up data.
2. **Install and measure.**
   ```sh
   curl -sSO https://dl.google.com/cloudagents/add-google-cloud-ops-agent-repo.sh
   sudo bash add-google-cloud-ops-agent-repo.sh --also-install --version=2.*.*
   ```
   Put the configuration below in `/etc/google-cloud-ops-agent/config.yaml` and restart `google-cloud-ops-agent`. Measure for 24 hours.
   **Go on only if** all its processes together stay under 150 MB and at least 200 MB stays free. If not, the logs stay on the server and the owner
   decides again.
3. **Look at real entries.** Write a marker to the journal from another service and to `/var/log/syslog`: it must not arrive. Compare every field that
   does arrive with the table above. Check that `severity`, `time` and the trace id are recognised, and that one repeated fault becomes one group in
   Error Reporting. Our `stack_trace` starts with the fixed message, not with `Error: …` as Node's does; if it isn't grouped, change that first.
4. **Rights.** The server's service account gets `roles/logging.logWriter` and nothing else. The server needs the scope `logging.write`; changing
   scopes means stopping it, so check first and plan a short stop. ASSUMED: with metrics off it needs no right to write them.
5. **Do the same on the real server:** the unit's `StandardOutput=append:`, `logrotate`, the agent, the configuration. Watch memory for a day.
6. **Alerts, to the owner's email:** a record at `FATAL`; more than 5 `ERROR` records in 5 minutes; no `health.summary` for 15 minutes; `freeDiskMb` under
   2,000 or `rssMb` over 500 (both thresholds ASSUMED, set them from a week of summaries).
7. **Test one of each:** a planted fault, a stopped service, and Google made unreachable. Conduit Cloud must answer as fast as before.
8. Remove the temporary server.

```yaml
# A draft: step 3 proves it. Everything the agent collects by itself is switched off.
logging:
  receivers:
    conduit:
      type: files
      include_paths: [/var/log/conduit/cloud.log]
  processors:
    record:
      type: parse_json
      time_key: time
      time_format: "%Y-%m-%dT%H:%M:%S.%L%Z"
    severity:
      type: modify_fields
      fields:
        severity:
          move_from: jsonPayload.severity
        trace:
          copy_from: jsonPayload.trace_id
  service:
    pipelines:
      default_pipeline:
        receivers: []
      conduit:
        receivers: [conduit]
        processors: [record, severity]
metrics:
  service:
    pipelines:
      default_pipeline:
        receivers: []
global:
  default_self_log_file_collection: false
```

## Turning it off

| How far | What to do |
|---|---|
| Stop sending, at once | `sudo systemctl disable --now google-cloud-ops-agent`. Conduit Cloud goes on, and its file stays |
| Remove the agent and its configuration | `sudo bash add-google-cloud-ops-agent-repo.sh --uninstall --remove-repo` |
| Take the right away | Remove `roles/logging.logWriter` from the service account |
| Delete what was stored | `gcloud logging logs delete LOG_NAME`. The whole log goes, not single records |
| Do nothing more | Stored records expire after 30 days and cost nothing in that time |

Delete the alert rules too: the one that waits for `health.summary` would otherwise fire.

## Not known, and where it is settled

- Memory of the agent: step 2.
- `parse_json` and `modify_fields` with our records, and the exact fields that arrive: step 3.
- Whether our `stack_trace` is grouped: step 3.
- Whether deleting stored records refunds anything: the pages read don't say. At this volume there is nothing to refund.

## Sources

Read on 2026-12-27: [prices][price], [agent installation][install], [agent configuration][config], [agent rights][rights],
[Error Reporting format][errors], [deleting a log][delete].

[price]: https://cloud.google.com/products/observability/pricing
[install]: https://docs.cloud.google.com/stackdriver/docs/solutions/agents/ops-agent/installation
[config]: https://docs.cloud.google.com/stackdriver/docs/solutions/agents/ops-agent/configuration
[rights]: https://docs.cloud.google.com/stackdriver/docs/solutions/agents/ops-agent/authorization
[errors]: https://docs.cloud.google.com/error-reporting/docs/formatting-error-messages
[delete]: https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/projects.logs/delete
