(function (root) {
  "use strict";

  const MODE_BITS = { walk: 1, bike: 2, car: 4 };
  const SPEEDS = {
    walk: { default: 1.36, steps: 0.72, path: 1.18, track: 1.25 },
    bike: { default: 4.1, cycleway: 5, living_street: 3.3, path: 2.8, footway: 2.7, steps: 1.1 },
    car: { default: 5.56, service: 3.7, living_street: 3.3, tertiary: 6.9, secondary: 8.3, primary: 8.3 }
  };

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

  function buildGraph(data, start, end, mode, objective) {
    const bit = modeBit(mode);
    const nodes = data.nodes.slice();
    const splits = new Map();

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
      return node;
    }

    const startNode = resolve(start);
    const endNode = resolve(end);
    const forward = nodes.map(() => []);
    const reverse = nodes.map(() => []);
    let heuristicScale = Infinity;

    function addArc(from, to, meters, seconds, edge) {
      const arc = { from, to, meters, seconds, edge, cost: objective === "time" ? seconds : meters };
      forward[from].push(arc);
      reverse[to].push(arc);
    }

    data.edges.forEach(([a, b, meters, maskAB, maskBA, highway], edge) => {
      if (!((maskAB | maskBA) & bit)) return;
      if (!Number.isFinite(meters) || meters < 0) throw new RangeError("Invalid nonnegative edge length");
      const seconds = meters / speed(mode, highway);
      const [, ax, ay] = nodes[a];
      const [, bx, by] = nodes[b];
      const chord = Math.hypot(bx - ax, by - ay);
      if (chord > 0) {
        const cost = objective === "time" ? seconds : meters;
        heuristicScale = Math.min(heuristicScale, cost / chord);
      }

      const marks = [{ t: 0, node: a }, ...(splits.get(edge) || []), { t: 1, node: b }];
      marks.sort((first, second) => first.t - second.t);
      for (let i = 1; i < marks.length; i += 1) {
        const from = marks[i - 1];
        const to = marks[i];
        const share = to.t - from.t;
        if (maskAB & bit) addArc(from.node, to.node, meters * share, seconds * share, edge);
        if (maskBA & bit) addArc(to.node, from.node, meters * share, seconds * share, edge);
      }
    });

    // The smallest allowed cost-to-chord ratio keeps the heuristic admissible,
    // including projected coordinates and virtual nodes inside an edge.
    const lowerBound = Number.isFinite(heuristicScale) ? heuristicScale * (1 - 1e-12) : 0;
    const [, targetX, targetY] = nodes[endNode];
    const heuristic = node => {
      const [, x, y] = nodes[node];
      return Math.hypot(targetX - x, targetY - y) * lowerBound;
    };
    return { nodes, forward, reverse, startNode, endNode, heuristic };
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
    if (!arcs) return { id, distance: Infinity, seconds: Infinity, cost: Infinity, path: [], edgePath: [], trace };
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
    return { id, distance, seconds, cost, path, edgePath, trace };
  }

  function oneDirection(graph, id, estimate) {
    const { nodes, forward, startNode, endNode } = graph;
    const search = makeSearch(nodes.length, startNode, estimate(startNode));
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
        search.via[next] = arc;
        search.best[next] = candidate;
        search.queue.push({ node: next, cost: candidate, priority: candidate + estimate(next) });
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

  function compute(data, { start, end, mode, objective = "distance" }) {
    if (objective !== "distance" && objective !== "time") throw new RangeError("Unknown objective: " + objective);
    const graph = buildGraph(data, start, end, mode, objective);
    const { nodes, startNode, endNode } = graph;
    return {
      nodes, startNode, endNode, mode, objective,
      results: [
        oneDirection(graph, "dijkstra", () => 0),
        oneDirection(graph, "astar", graph.heuristic),
        twoDirections(graph)
      ]
    };
  }

  const api = { snap, compute };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.YanyuanRouting = api;
})(globalThis);
