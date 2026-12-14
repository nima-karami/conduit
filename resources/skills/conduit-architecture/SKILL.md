---
name: Conduit Architecture
description: Read and update a project's architecture diagram — the .conduit/architecture.json Conduit renders as a drill-down canvas of components with named typed ports. Propose changes via .conduit/architecture.proposed.json so the human reviews a diff and accepts.
version: 1.3.0
---

# Conduit Architecture

This skill teaches you to read and evolve Conduit's **architecture diagram** for a project.
The diagram is a structured JSON document, `.conduit/architecture.json`, that Conduit renders as
a navigable canvas of components (nodes) and relationships (edges), with **drill-down**: any node
can own a nested graph. It is the shared, round-trippable answer to "what is this system?" that
both the human (in the app) and you (from the terminal) read and write.

## Propose changes

Read the canonical diagram from `.conduit/architecture.json`. If needed, check the legacy
`architecture.json` at the project root. Conduit can load it when the canonical file is absent
or invalid.

Write the complete proposed document to `.conduit/architecture.proposed.json`. The human can
choose **Review changes** to inspect and edit the proposal on the canvas, then **Apply changes**
to save the reviewed diagram or **Discard** to drop it. Leave the canonical file to the human.

## The envelope

Both files use the same versioned envelope. The diagram lives under `data`:

```jsonc
{
  "conduit": 1,
  "kind": "architecture",
  "updatedAt": 1750000000000,   // Date.now() at write time
  "data": { /* an ArchDoc — see below */ }
}
```

A full JSON Schema for this format ships beside this skill as
[`architecture.schema.json`](./architecture.schema.json) — validate your proposal against it
before writing.

## `data` — the ArchDoc (a tree of graphs)

An `ArchDoc` is **not** a flat node list. It's a map of graphs; one is the root, and any node can
drill into another graph via `childGraph`:

```jsonc
{
  "version": 1,
  "rootGraph": "graph-root",          // MUST be a key in `graphs`
  "graphs": {
    "graph-root": {
      "id": "graph-root",
      "title": "System",
      "nodes": [
        {
          "id": "n-ui",               // STABLE id — keep it across rewrites
          "title": "UI / Renderer",
          "subtitle": "React webview",  // optional
          "description": "Free prose goes here.", // optional — your narrative field
          "kind": "frontend",
          "childGraph": "graph-ui"    // optional: this node drills into another graph
        },
        { "id": "n-api", "title": "API", "kind": "gateway" },
        { "id": "n-db", "title": "Postgres", "kind": "database" }
      ],
      "edges": [
        { "id": "e1", "source": "n-ui", "target": "n-api", "label": "HTTP" },
        { "id": "e2", "source": "n-api", "target": "n-db" }
      ]
    },
    "graph-ui": {                       // the nested canvas behind n-ui
      "id": "graph-ui",
      "title": "UI / Renderer",
      "nodes": [ { "id": "n-router", "title": "Router", "kind": "library" } ],
      "edges": []
    }
  }
}
```

### Node `kind` — pick from this fixed set

Each kind has its own color and icon. Conduit migrates legacy values such as `ui` to
`frontend` and uses `service` for unknown values. Use a current kind.

`service`, `gateway`, `frontend`, `database`, `cache`, `queue`, `worker`, `storage`, `library`,
`external`, `group`.

(`group` is a boundary/container label; `external` is a third-party system you don't own.)

## Ports & typed interfaces — the contract you generate code from

A component declares **named ports**: `inputs` (what it consumes) and `outputs` (what it exposes).
Wire an output port to an input port so the graph reads as a dataflow an agent can implement.

```jsonc
{
  "id": "n-auth", "title": "Auth service", "kind": "service",
  "inputs":  [ { "id": "p-in-creds", "name": "credentials", "type": { "kind": "ref", "interfaceId": "i-login" } } ],
  "outputs": [ { "id": "p-out-user", "name": "user", "type": { "kind": "ref", "interfaceId": "i-user" } },
               { "id": "p-out-err",  "name": "error", "type": { "kind": "primitive", "name": "string" } } ]
}
```

A **port** is `{ id, name, type?, description? }`. Port `id`s are STABLE and unique within a node —
edges reference them. A **typed edge** carries `sourcePort`/`targetPort`:

```jsonc
{ "id": "e-login", "source": "n-form", "sourcePort": "p-out-submit",
  "target": "n-auth", "targetPort": "p-in-creds" }
```

Omit the ports for a legacy whole-node edge. Fan-in (many edges into one input) and fan-out are fine.

### Types can be structured interfaces

A port/field `type` is one of:
- `{ "kind": "primitive", "name": "string" }` — also `number`, `boolean`, `date`, `json`, `any`.
- `{ "kind": "list", "of": <typeRef> }` — a collection.
- `{ "kind": "ref", "interfaceId": "<id>" }` — a named interface in the document registry.

Define reusable interfaces at the doc level in `interfaces` (a map keyed by id). A field's type may
itself be a ref, so interfaces nest:

```jsonc
"interfaces": {
  "i-user": {
    "id": "i-user", "name": "User",
    "fields": [
      { "name": "id", "type": { "kind": "primitive", "name": "string" } },
      { "name": "name", "type": { "kind": "primitive", "name": "string" } },
      { "name": "birthYear", "type": { "kind": "primitive", "name": "number" }, "optional": true }
    ]
  }
}
```

This is the machine-readable contract: an output port typed `User` tells you the exact shape to
produce. Deleting an interface a port references clears that port to untyped; a field that
references it becomes `any` (fields are always typed).

### Complex components: the `boundary:in` / `boundary:out` convention

When a component has a `childGraph`, the parent's declared ports appear **inside** that child graph
as two reserved endpoints so you can wire the interior:
- `"boundary:in"` — a source exposing each parent **input** (wire *from* it into internal nodes).
- `"boundary:out"` — a sink consuming each parent **output** (wire internal results *into* it),
  matching by the parent port id.

```jsonc
// inside the child graph of n-auth:
{ "id": "e-b1", "source": "boundary:in", "sourcePort": "p-in-creds", "target": "n-verify", "targetPort": "..." }
{ "id": "e-b2", "source": "n-verify", "sourcePort": "...", "target": "boundary:out", "targetPort": "p-out-user" }
```

You don't redeclare the parent's ports inside the child — you only wire to these boundary
endpoints. The interface is edited on the component in its home graph, read-only inside.

## Rules the app enforces (get these wrong and content is dropped)

These are validated when Conduit loads your proposal. Violations don't error loudly — they're
silently sanitized, so the diagram won't look like what you wrote:

1. **`rootGraph` must be a key in `graphs`.** If it isn't, the **entire document is rejected** and
   Conduit ignores the invalid proposal.
2. **Node `id`s are STABLE and the contract.** Edges reference nodes by id, and the review diff
   anchors to ids. Reuse the same id when you rename or move a node; only assign a new id for a
   genuinely new node. Ids must be unique within a graph.
3. **Keep edges within one graph.** Use node ids from that graph or the child graph's boundary ids.
   Edges with missing endpoints or nonexistent ports on real nodes are dropped.
4. **`childGraph` must be a key in `graphs`.** A dangling reference is **cleared** (the drill-in
   affordance disappears), so add the target graph in the same proposal.
5. **Layout is NOT your job — omit `x`/`y`.** You can't see the canvas, so don't guess coordinates.
   Define the **relationships** (edges) and **interfaces**; Conduit arranges the nodes with a layered
   auto-layout and the human can re-tidy or hand-tune. Leave `x`/`y` off every node you add (they
   default to `0` and Conduit lays out any graph whose nodes are all unpositioned). Only set `x`/`y`
   if you are deliberately preserving an existing hand-tuned position (e.g. echoing back a node the
   human already placed) — never invent new coordinates.
6. Keep `version: 1` and the envelope's `conduit: 1`.

## Workflow

1. **Read** `.conduit/architecture.json` (unwrap `data`). Check the legacy path before starting a new graph.
2. **Build the next full `ArchDoc`** in memory: reuse existing ids, add/remove nodes and edges,
   write prose into `description`, keep `rootGraph` valid.
3. **Validate** against `architecture.schema.json` and check the rules above.
4. **Write** the whole envelope to `.conduit/architecture.proposed.json`.
5. Tell the human you've proposed a diagram change; they review it on the canvas.

## When to use

Use this whenever you're asked to map, document, or update a project's architecture, or when a
change you're making alters the system's shape (a new service, a new dependency, a split module).
Keep the diagram a faithful, high-level model — structure the human can navigate, with detail
pushed into nested graphs and `description` prose, not a sprawling single canvas.

The canvas shows a 500-node budget per graph and reduces card detail as the graph grows. Use nested
graphs to keep each view readable.
