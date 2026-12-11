(function (root) {
  "use strict";

  const MODE_BITS = { walk: 1, bike: 2, car: 4 };
  const SPEEDS = {
    walk: { default: 1.36, steps: 0.72, path: 1.18, track: 1.25 },
    bike: { default: 4.1, cycleway: 5, living_street: 3.3, path: 2.8, footway: 2.7, steps: 1.1 },
    car: { default: 5.56, service: 3.7, living_street: 3.3, tertiary: 6.9, secondary: 8.3, primary: 8.3 }
  };
  const ALGORITHMS = ["dijkstra", "astar", "bidirectional", "bfs", "dfs", "alt"];
  const CACHE = new WeakMap();
  const now = root.performance ? () => root.performance.now() : () => Date.now();

  function modeBit(mode) {
    if (!Object.hasOwn(MODE_BITS, mode)) throw new RangeError("Unknown travel mode: " + mode);
    return MODE_BITS[mode];
  }

  function speed(mode, highway) {
    const table = SPEEDS[mode];
    return Object.hasOwn(table, highway) ? table[highway] : table.default;
  }

  function snap(data, x, y, mode) {
    const bit = modeBit(mode);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("Expected finite coordinates");
    let best = null;
    let bestSquaredDistance = Infinity;
    for (let edge = 0; edge < data.edges.length; edge += 1) {
      const [a, b, , maskAB, maskBA] = data.edges[edge];
      if (!((maskAB | maskBA) & bit)) continue;
      const [, ax, ay] = data.nodes[a];
      const [, bx, by] = data.nodes[b];
      const dx = bx - ax;
      const dy = by - ay;
      const lengthSquared = dx * dx + dy * dy;
      const fraction = lengthSquared ? ((x - ax) * dx + (y - ay) * dy) / lengthSquared : 0;
      const t = Math.max(0, Math.min(1, fraction));
      const px = ax + t * dx;
      const py = ay + t * dy;
      const distanceSquared = (x - px) ** 2 + (y - py) ** 2;
      if (distanceSquared < bestSquaredDistance) {
        bestSquaredDistance = distanceSquared;
        best = { edge, t, x: px, y: py, distance: Math.sqrt(distanceSquared) };
      }
    }
    return best;
  }

  function makeArc(from, to, meters, seconds, edge, objective) {
    return { from, to, meters, seconds, edge, cost: objective === "time" ? seconds : meters };
  }

  function baseGraph(data, mode, objective) {
    const bit = modeBit(mode);
    if (objective !== "distance" && objective !== "time") throw new RangeError("Unknown objective: " + objective);
    if (!CACHE.has(data)) CACHE.set(data, new Map());
    const cache = CACHE.get(data);
    const key = mode + "/" + objective;
    if (cache.has(key)) return cache.get(key);

    const forward = data.nodes.map(() => []);
    const reverse = data.nodes.map(() => []);
    let heuristicScale = Infinity;
    const weights = data.edges.map(([a, b, meters, maskAB, maskBA, highway], edge) => {
      if (!((maskAB | maskBA) & bit)) return undefined;
      if (!Number.isFinite(meters) || meters < 0) throw new RangeError("Invalid nonnegative edge length");
      const seconds = meters / speed(mode, highway);
      const cost = objective === "time" ? seconds : meters;
      const [, ax, ay] = data.nodes[a];
      const [, bx, by] = data.nodes[b];
      const chord = Math.hypot(bx - ax, by - ay);
      if (chord > 0) heuristicScale = Math.min(heuristicScale, cost / chord);
      if (maskAB & bit) {
        const arc = makeArc(a, b, meters, seconds, edge, objective);
        forward[a].push(arc);
        reverse[b].push(arc);
      }
      if (maskBA & bit) {
        const arc = makeArc(b, a, meters, seconds, edge, objective);
        forward[b].push(arc);
        reverse[a].push(arc);
      }
      return { meters, seconds, cost, ab: Boolean(maskAB & bit), ba: Boolean(maskBA & bit) };
    });
    // The minimum cost-to-chord ratio is a valid geometric lower bound,
    // including when the input weights are rounded or differ from geometry.
    const lowerBound = Number.isFinite(heuristicScale) ? heuristicScale * (1 - 1e-12) : 0;
    const base = { forward, reverse, weights, lowerBound, landmarks: null };
    cache.set(key, base);
    return base;
  }

  function buildGraph(data, start, end, base, objective) {
    const nodes = data.nodes.slice();
    const splits = new Map();
    const virtual = new Map();

    function resolve(endpoint) {
      if (endpoint && Object.hasOwn(endpoint, "node")) {
        const node = endpoint.node;
        if (!Number.isInteger(node) || !data.nodes[node]) throw new RangeError("Invalid endpoint node");
        return node;
      }
      const edge = endpoint?.edge;
      const t = endpoint?.t;
      if (!Number.isInteger(edge) || !data.edges[edge] || !Number.isFinite(t) || t < 0 || t > 1) {
        throw new RangeError("Invalid endpoint segment");
      }
      const [a, b] = data.edges[edge];
      if (t === 0 || a === b) return a;
      if (t === 1) return b;
      if (!splits.has(edge)) splits.set(edge, []);
      const list = splits.get(edge);
      const existing = list.find(point => point.t === t);
      if (existing) return existing.node;
      const [, ax, ay] = nodes[a];
      const [, bx, by] = nodes[b];
      const node = nodes.length;
      nodes.push([-(node + 1), ax + t * (bx - ax), ay + t * (by - ay)]);
      list.push({ t, node });
      virtual.set(node, { edge, t });
      return node;
    }

    const startNode = resolve(start);
    const endNode = resolve(end);
    const forward = splits.size ? base.forward.slice() : base.forward;
    const reverse = splits.size ? base.reverse.slice() : base.reverse;
    for (let index = data.nodes.length; index < nodes.length; index += 1) {
      forward.push([]);
      reverse.push([]);
    }

    // Preserve the cached adjacency. Copy only the lists touching split edges.
    for (const [edge, points] of splits) {
      const weights = base.weights[edge];
      if (!weights) continue;
      const [a, b] = data.edges[edge];
      for (const node of [a, b]) {
        forward[node] = forward[node].filter(arc => arc.edge !== edge);
        reverse[node] = reverse[node].filter(arc => arc.edge !== edge);
      }
      const marks = [{ t: 0, node: a }, ...points, { t: 1, node: b }];
      marks.sort((first, second) => first.t - second.t);
      for (let i = 1; i < marks.length; i += 1) {
        const from = marks[i - 1];
        const to = marks[i];
        const share = to.t - from.t;
        const meters = weights.meters * share;
        const seconds = weights.seconds * share;
        if (weights.ab) {
          const arc = makeArc(from.node, to.node, meters, seconds, edge, objective);
          forward[from.node].push(arc);
          reverse[to.node].push(arc);
        }
        if (weights.ba) {
          const arc = makeArc(to.node, from.node, meters, seconds, edge, objective);
          forward[to.node].push(arc);
          reverse[from.node].push(arc);
        }
      }
    }

    const [, targetX, targetY] = nodes[endNode];
    const heuristic = node => {
      const [, x, y] = nodes[node];
      return Math.hypot(targetX - x, targetY - y) * base.lowerBound;
    };
    return { nodes, forward, reverse, startNode, endNode, heuristic, virtual };
  }

  function before(a, b) {
    return a.priority < b.priority || (a.priority === b.priority && a.node < b.node);
  }

  class MinHeap {
    constructor() {
      this.items = [];
    }

    peek() {
      return this.items[0];
    }

    push(item) {
      let index = this.items.length;
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2);
        if (!before(item, this.items[parent])) break;
        this.items[index] = this.items[parent];
        index = parent;
      }
      this.items[index] = item;
    }

    pop() {
      const top = this.items[0];
      const last = this.items.pop();
      if (this.items.length === 0) return top;
      let index = 0;
      while (index * 2 + 1 < this.items.length) {
        let next = index * 2 + 1;
        const right = next + 1;
        if (right < this.items.length && before(this.items[right], this.items[next])) next = right;
        if (!before(this.items[next], last)) break;
        this.items[index] = this.items[next];
        index = next;
      }
      this.items[index] = last;
      return top;
    }
  }

  function makeSearch(count, source, firstPriority) {
    const best = new Float64Array(count).fill(Infinity);
    const settled = new Uint8Array(count);
    const via = new Array(count);
    const queue = new MinHeap();
    best[source] = 0;
    queue.push({ node: source, cost: 0, priority: firstPriority });
    return { best, settled, via, queue };
  }

  function nextLabel(search) {
    let label = search.queue.peek();
    while (label && (search.settled[label.node] || search.best[label.node] !== label.cost)) {
      search.queue.pop();
      label = search.queue.peek();
    }
    return label;
  }

  function allDistances(adjacency, source, backward) {
    const best = new Float64Array(adjacency.length).fill(Infinity);
    const queue = new MinHeap();
    best[source] = 0;
    queue.push({ node: source, cost: 0, priority: 0 });
    while (queue.peek()) {
      const { node, cost } = queue.pop();
      if (cost !== best[node]) continue;
      for (const arc of adjacency[node]) {
        const next = backward ? arc.from : arc.to;
        const candidate = cost + arc.cost;
        if (candidate >= best[next]) continue;
        best[next] = candidate;
        queue.push({ node: next, cost: candidate, priority: candidate });
      }
    }
    return best;
  }

  function largestWeakComponent(base) {
    const { forward, reverse } = base;
    const seen = new Uint8Array(forward.length);
    let largest = [];
    for (let node = 0; node < forward.length; node += 1) {
      if (seen[node] || (!forward[node].length && !reverse[node].length)) continue;
      const component = [node];
      seen[node] = 1;
      for (let i = 0; i < component.length; i += 1) {
        for (const arc of forward[component[i]]) {
          if (seen[arc.to]) continue;
          seen[arc.to] = 1;
          component.push(arc.to);
        }
        for (const arc of reverse[component[i]]) {
          if (seen[arc.from]) continue;
          seen[arc.from] = 1;
          component.push(arc.from);
        }
      }
      if (component.length > largest.length) largest = component;
    }
    return largest;
  }

  function landmarkTables(data, base) {
    if (base.landmarks !== null) return base.landmarks;
    const component = largestWeakComponent(base);
    const candidates = component.filter(node => base.forward[node].length && base.reverse[node].length);
    const pool = candidates.length ? candidates : component;
    const tables = [];
    const gaps = new Float64Array(pool.length).fill(Infinity);
    let pick = 0;
    for (let i = 1; i < pool.length; i += 1) {
      if (data.nodes[pool[i]][1] < data.nodes[pool[pick]][1]) pick = i;
    }
    while (pick >= 0 && tables.length < 8 && tables.length < pool.length) {
      const node = pool[pick];
      tables.push({
        from: allDistances(base.forward, node, false),
        to: allDistances(base.reverse, node, true)
      });
      const [, x, y] = data.nodes[node];
      gaps[pick] = -1;
      pick = -1;
      for (let i = 0; i < pool.length; i += 1) {
        if (gaps[i] < 0) continue;
        const [, candidateX, candidateY] = data.nodes[pool[i]];
        const separation = (candidateX - x) ** 2 + (candidateY - y) ** 2;
        gaps[i] = Math.min(gaps[i], separation);
        if (pick < 0 || gaps[i] > gaps[pick]) pick = i;
      }
    }
    base.landmarks = tables;
    return tables;
  }

  function prepare(data, { mode, objective = "distance" }) {
    const base = baseGraph(data, mode, objective);
    const cached = base.landmarks !== null;
    const landmarks = landmarkTables(data, base);
    return { landmarkCount: landmarks.length, cached };
  }

  function altEstimate(data, graph, base, tables) {
    const count = data.nodes.length;
    function distancesAt(node, from, to) {
      const split = graph.virtual.get(node);
      if (!split) return [from[node], to[node]];
      const weights = base.weights[split.edge];
      if (!weights) return [Infinity, Infinity];
      const [a, b] = data.edges[split.edge];
      const first = split.t * weights.cost;
      const last = (1 - split.t) * weights.cost;
      // Apply the arc's own direction when reaching or leaving a snap point.
      return [
        Math.min(weights.ab ? from[a] + first : Infinity, weights.ba ? from[b] + last : Infinity),
        Math.min(weights.ab ? last + to[b] : Infinity, weights.ba ? first + to[a] : Infinity)
      ];
    }

    function rowBound(fromNode, toNode, fromTarget, toTarget) {
      // Either case proves that this node cannot reach the destination.
      if ((fromNode !== Infinity && fromTarget === Infinity) ||
          (toTarget !== Infinity && toNode === Infinity)) return Infinity;
      // Directed triangle inequalities, evaluated only when both terms exist.
      const fromBound = fromNode === Infinity ? 0 : fromTarget - fromNode;
      const toBound = toTarget === Infinity ? 0 : toNode - toTarget;
      return Math.max(fromBound, toBound);
    }

    const rows = tables.map(({ from, to }) => {
      const [fromTarget, toTarget] = distancesAt(graph.endNode, from, to);
      const [fromSource, toSource] = distancesAt(graph.startNode, from, to);
      const splitDistances = Array.from(graph.virtual.keys(), node => distancesAt(node, from, to));
      return { from, to, fromTarget, toTarget, splitDistances, strength: rowBound(fromSource, toSource, fromTarget, toTarget) };
    });
    // The most informative landmarks for this pair keep lookup work low.
    rows.sort((a, b) => b.strength - a.strength);
    const active = rows.slice(0, 3);
    const cached = new Float64Array(graph.nodes.length).fill(-1);
    return node => {
      if (node === graph.endNode) return 0;
      if (cached[node] >= 0) return cached[node];
      let lower = 0;
      for (const row of active) {
        let fromNode = row.from[node];
        let toNode = row.to[node];
        if (node >= count) [fromNode, toNode] = row.splitDistances[node - count];
        lower = Math.max(lower, rowBound(fromNode, toNode, row.fromTarget, row.toTarget));
      }
      cached[node] = Math.max(graph.heuristic(node), lower * (1 - 1e-12));
      return cached[node];
    };
  }

  function forwardPath(via, node) {
    const arcs = [];
    while (via[node]) {
      const arc = via[node];
      arcs.push(arc);
      node = arc.from;
    }
    return arcs.reverse();
  }

  function makeResult(id, trace, origin, arcs) {
    if (!arcs) return { id, distance: Infinity, seconds: Infinity, cost: Infinity, hops: Infinity, path: [], edgePath: [], trace };
    let distance = 0;
    let seconds = 0;
    let cost = 0;
    const path = [origin];
    const edgePath = [];
    for (const arc of arcs) {
      distance += arc.meters;
      seconds += arc.seconds;
      cost += arc.cost;
      path.push(arc.to);
      edgePath.push(arc.edge);
    }
    return { id, distance, seconds, cost, hops: edgePath.length, path, edgePath, trace };
  }

  function oneDirection(graph, id, estimate) {
    const { nodes, forward, startNode, endNode } = graph;
    const first = estimate(startNode);
    if (!Number.isFinite(first)) return makeResult(id, [], startNode, null);
    const search = makeSearch(nodes.length, startNode, first);
    const trace = [];
    for (let label = nextLabel(search); label; label = nextLabel(search)) {
      search.queue.pop();
      const { node, cost } = label;
      search.settled[node] = 1;
      trace.push([node, search.via[node]?.from ?? -1, 0]);
      if (node === endNode) return makeResult(id, trace, startNode, forwardPath(search.via, node));
      for (const arc of forward[node]) {
        const next = arc.to;
        const candidate = cost + arc.cost;
        if (search.settled[next] || candidate >= search.best[next]) continue;
        const heuristic = estimate(next);
        if (!Number.isFinite(heuristic)) continue;
        search.via[next] = arc;
        search.best[next] = candidate;
        search.queue.push({ node: next, cost: candidate, priority: candidate + heuristic });
      }
    }
    return makeResult(id, trace, startNode, null);
  }

  function teachingSearch(graph, breadthFirst) {
    const { nodes, forward, startNode, endNode } = graph;
    const id = breadthFirst ? "bfs" : "dfs";
    const via = new Array(nodes.length);
    const discovered = new Uint8Array(nodes.length);
    const frontier = [{ node: startNode, arc: null }];
    const trace = [];
    let head = 0;
    while (breadthFirst ? head < frontier.length : frontier.length > 0) {
      const { node, arc: previous } = breadthFirst ? frontier[head++] : frontier.pop();
      if (discovered[node]) continue;
      discovered[node] = 1;
      via[node] = previous;
      trace.push([node, previous?.from ?? -1, 0]);
      if (node === endNode) return makeResult(id, trace, startNode, forwardPath(via, node));
      const arcs = forward[node];
      for (let i = 0; i < arcs.length; i += 1) {
        const arc = arcs[breadthFirst ? i : arcs.length - i - 1];
        if (discovered[arc.to]) continue;
        frontier.push({ node: arc.to, arc });
      }
    }
    return makeResult(id, trace, startNode, null);
  }

  function twoDirections(graph) {
    const { nodes, forward, reverse, startNode, endNode } = graph;
    const id = "bidirectional";
    if (startNode === endNode) return makeResult(id, [[startNode, -1, 0]], startNode, []);
    const searches = [makeSearch(nodes.length, startNode, 0), makeSearch(nodes.length, endNode, 0)];
    const trace = [];
    let upperBound = Infinity;
    let meeting = -1;

    function consider(node) {
      const cost = searches[0].best[node] + searches[1].best[node];
      if (cost < upperBound) {
        upperBound = cost;
        meeting = node;
      }
    }

    for (;;) {
      const front = nextLabel(searches[0]);
      const back = nextLabel(searches[1]);
      // Meeting once only gives an upper bound on the optimum.
      if (!front || !back || front.cost + back.cost >= upperBound) break;
      const side = front.cost <= back.cost ? 0 : 1;
      const search = searches[side];
      const { node, cost } = search.queue.pop();
      const previous = search.via[node];
      search.settled[node] = 1;
      trace.push([node, previous ? (side === 0 ? previous.from : previous.to) : -1, side]);
      consider(node);
      for (const arc of (side === 0 ? forward[node] : reverse[node])) {
        const next = side === 0 ? arc.to : arc.from;
        const candidate = cost + arc.cost;
        if (search.settled[next] || candidate >= search.best[next]) continue;
        search.best[next] = candidate;
        search.via[next] = arc;
        search.queue.push({ node: next, cost: candidate, priority: candidate });
        consider(next);
      }
    }

    if (meeting < 0) return makeResult(id, trace, startNode, null);
    const arcs = forwardPath(searches[0].via, meeting);
    for (let node = meeting; searches[1].via[node];) {
      const arc = searches[1].via[node];
      arcs.push(arc);
      node = arc.to;
    }
    return makeResult(id, trace, startNode, arcs);
  }

  function compute(data, { start, end, mode, objective = "distance", algorithms = ALGORITHMS }) {
    if (!Array.isArray(algorithms) || algorithms.some(id => !ALGORITHMS.includes(id))) {
      throw new RangeError("Unknown search algorithm");
    }
    const base = baseGraph(data, mode, objective);
    const graph = buildGraph(data, start, end, base, objective);
    const tables = algorithms.includes("alt") ? landmarkTables(data, base) : [];
    const { nodes, startNode, endNode } = graph;
    const runners = {
      dijkstra: () => oneDirection(graph, "dijkstra", () => 0),
      astar: () => oneDirection(graph, "astar", graph.heuristic),
      bidirectional: () => twoDirections(graph),
      bfs: () => teachingSearch(graph, true),
      dfs: () => teachingSearch(graph, false),
      alt: () => oneDirection(graph, "alt", altEstimate(data, graph, base, tables))
    };
    return {
      nodes, startNode, endNode, mode, objective,
      results: algorithms.map(id => {
        const before = now();
        const result = runners[id]();
        return { ...result, elapsedMs: now() - before };
      })
    };
  }

  const api = { snap, compute, prepare };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.YanyuanRouting = api;
})(globalThis);
