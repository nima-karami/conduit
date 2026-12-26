// Left-to-right dataflow layout that tolerates cycles, computed from the edges alone.

export interface XY {
  x: number;
  y: number;
}

/**
 * Layered layout (Sugiyama-lite): assign each node a layer = the longest chain of predecessors from a
 * source (so sources sit left, sinks right), break cycles by ignoring back-edges, then order nodes
 * within each layer by the barycenter of their neighbours to reduce crossings. Returns the top-left
 * corner per node id. Deterministic for a given node/edge order.
 *
 * Layers are spaced by the extents of their members, so variably-sized boxes (flowchart nodes,
 * nested subgraph regions) never overlap.
 */
export function computeLayout(
  nodes: { id: string }[],
  edges: { source: string; target: string }[],
  opts: { xGap: number; yGap: number; size: (id: string) => { w: number; h: number } },
): Record<string, XY> {
  const { xGap, yGap, size } = opts;
  const order = nodes.map((n) => n.id);
  const index = new Map(order.map((id, i) => [id, i]));
  const ids = new Set(order);

  // De-duplicated real adjacency (ignore unknown endpoints, self-loops, parallel edges).
  const succ = new Map<string, string[]>();
  const pred = new Map<string, string[]>();
  for (const id of order) {
    succ.set(id, []);
    pred.set(id, []);
  }
  const seen = new Set<string>();
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
    const key = `${e.source}\u0000${e.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    succ.get(e.source)?.push(e.target);
    pred.get(e.target)?.push(e.source);
  }

  // Layer = longest predecessor chain, with back-edges (to a node already on the stack) ignored.
  const layer = new Map<string, number>();
  const onStack = new Set<string>();
  const depth = (u: string): number => {
    const memo = layer.get(u);
    if (memo !== undefined) return memo;
    onStack.add(u);
    let best = 0;
    for (const p of pred.get(u) ?? []) {
      if (onStack.has(p)) continue; // back-edge in a cycle — don't let it push the layer
      best = Math.max(best, 1 + depth(p));
    }
    onStack.delete(u);
    layer.set(u, best);
    return best;
  };
  for (const id of order) depth(id);

  // Bucket by layer, seeded in the original node order (stable, deterministic).
  const layers: string[][] = [];
  for (const id of order) {
    const l = layer.get(id) ?? 0;
    if (!layers[l]) layers[l] = [];
    layers[l].push(id);
  }

  // A few barycenter sweeps to reduce edge crossings: order each layer by the mean position of its
  // neighbours in the adjacent layer (down uses predecessors, up uses successors).
  const posInLayer = new Map<string, number>();
  const reindex = () => {
    for (const bucket of layers) bucket.forEach((id, i) => void posInLayer.set(id, i));
  };
  reindex();
  const barycenter = (id: string, neighbours: Map<string, string[]>): number => {
    const ns = neighbours.get(id) ?? [];
    if (ns.length === 0) return posInLayer.get(id) ?? 0;
    return ns.reduce((s, n) => s + (posInLayer.get(n) ?? 0), 0) / ns.length;
  };
  const tie = (id: string) => index.get(id) ?? 0;
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const range = down ? [...layers.keys()].slice(1) : [...layers.keys()].slice(0, -1).reverse();
    for (const l of range) {
      const bucket = layers[l];
      if (!bucket) continue;
      const neighbours = down ? pred : succ;
      bucket.sort(
        (a, b) => barycenter(a, neighbours) - barycenter(b, neighbours) || tie(a) - tie(b),
      );
      reindex();
    }
  }

  // Assign coordinates: x by layer, y centred within each layer so columns share a middle line.
  const out: Record<string, XY> = {};
  let x = 0;
  let prevWidest = 0;
  layers.forEach((bucket, l) => {
    if (!bucket) return;
    const boxes = bucket.map(size);
    if (l > 0) x += prevWidest + xGap;
    prevWidest = boxes.reduce((w, b) => Math.max(w, b.w), 0);
    const extent = boxes.reduce((h, b) => h + b.h, 0) + (bucket.length - 1) * yGap;
    let y = -extent / 2;
    bucket.forEach((id, i) => {
      out[id] = { x, y: Math.round(y) };
      y += boxes[i].h + yGap;
    });
  });
  return out;
}
