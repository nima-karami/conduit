/**
 * What keeps the largest strings starting with `prefix` alive in a page: the shortest chain of
 * names from a root, one line per distinct chain. For the message of a failed memory check, which
 * otherwise says only that something is held.
 */
export async function holdersOf(cdp, prefix, minBytes) {
  const chunks = [];
  const take = ({ chunk }) => chunks.push(chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', take);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', take);
  const { snapshot, nodes, edges, strings } = JSON.parse(chunks.join(''));
  const { node_fields, edge_fields, edge_types } = snapshot.meta;
  const N = node_fields.length;
  const E = edge_fields.length;
  const [name, size, count] = ['name', 'self_size', 'edge_count'].map((f) =>
    node_fields.indexOf(f),
  );
  const [type, label, to] = ['type', 'name_or_index', 'to_node'].map((f) => edge_fields.indexOf(f));
  const total = nodes.length / N;
  const firstEdge = new Uint32Array(total + 1);
  for (let n = 0; n < total; n++) firstEdge[n + 1] = firstEdge[n] + nodes[n * N + count];

  const parent = new Int32Array(total).fill(-1);
  const via = new Int32Array(total);
  const queue = [0];
  parent[0] = 0;
  for (let i = 0; i < queue.length; i++) {
    const n = queue[i];
    for (let e = firstEdge[n]; e < firstEdge[n + 1]; e++) {
      if (edge_types[0][edges[e * E + type]] === 'weak') continue;
      const child = edges[e * E + to] / N;
      if (parent[child] !== -1) continue;
      parent[child] = n;
      via[child] = e;
      queue.push(child);
    }
  }
  const chains = new Map();
  for (const n of queue) {
    if (nodes[n * N + size] < minBytes || !strings[nodes[n * N + name]].startsWith(prefix))
      continue;
    const steps = [];
    for (let at = n; at !== 0; at = parent[at]) {
      const kind = edge_types[0][edges[via[at] * E + type]];
      const raw = edges[via[at] * E + label];
      const key = kind === 'element' || kind === 'hidden' ? '[]' : strings[raw];
      steps.unshift(`${strings[nodes[parent[at] * N + name]].slice(0, 40)}.${key}`);
    }
    // The ends name the holder and what it holds; a chain of renders fills the middle.
    const chain = (
      steps.length > 16 ? [...steps.slice(0, 9), '…', ...steps.slice(-6)] : steps
    ).join(' > ');
    chains.set(chain, (chains.get(chain) ?? 0) + 1);
  }
  return [...chains].slice(0, 6).map(([chain, times]) => `${times}× ${chain}`);
}
