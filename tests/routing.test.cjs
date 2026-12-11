const assert = require("node:assert/strict");
const test = require("node:test");
const { compute, prepare, snap } = require("../dist/routing.js");
const exactIds = new Set(["dijkstra", "astar", "bidirectional", "alt"]);

function network(coordinates, edges) {
  return {
    nodes: coordinates.map(([x, y], index) => [100 + index, x, y]),
    edges
  };
}

function query(data, start, end, mode = "walk", objective = "distance") {
  return compute(data, {
    start: typeof start === "number" ? { node: start } : start,
    end: typeof end === "number" ? { node: end } : end,
    mode,
    objective
  });
}

function close(actual, expected) {
  if (!Number.isFinite(expected)) assert.equal(actual, expected);
  else assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);
}

function costs(run, expected) {
  assert.deepEqual(run.results.map(result => result.id), ["dijkstra", "astar", "bidirectional", "bfs", "dfs", "alt"]);
  for (const result of run.results) {
    assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0);
    assert.equal(result.hops, result.path.length ? result.path.length - 1 : Infinity);
    if (exactIds.has(result.id) || !Number.isFinite(expected)) close(result.cost, expected);
    else assert.ok(result.cost >= expected - 1e-8);
  }
}

test("applies one-way permissions independently for walking, cycling and driving", () => {
  const data = network([[0, 0], [10, 0], [10, 5]], [
    [0, 1, 10, 7, 1, "residential"],
    [1, 2, 5, 3, 3, "path"]
  ]);
  costs(query(data, 0, 1, "car"), 10);
  costs(query(data, 1, 0, "car"), Infinity);
  costs(query(data, 1, 0, "bike"), Infinity);
  costs(query(data, 1, 0, "walk"), 10);
  costs(query(data, 0, 2, "bike"), 15);
  costs(query(data, 0, 2, "car"), Infinity);
});

test("snaps to the closest segment that permits the selected mode", () => {
  const data = network([[0, 0], [10, 0], [0, 4], [10, 4]], [
    [0, 1, 10, 1, 1, "footway"],
    [2, 3, 10, 4, 0, "service"]
  ]);
  assert.deepEqual(snap(data, 6, 1, "walk"), { edge: 0, t: .6, x: 6, y: 0, distance: 1 });
  assert.deepEqual(snap(data, 6, 1, "car"), { edge: 1, t: .6, x: 6, y: 4, distance: 3 });
  assert.equal(snap(data, 6, 1, "bike"), null);
});

test("splits two points on the same edge and keeps its direction", () => {
  const data = network([[0, 0], [100, 0]], [[0, 1, 100, 7, 1, "residential"]]);
  const start = { edge: 0, t: .2 };
  const end = { edge: 0, t: .7 };
  const run = query(data, start, end, "car");
  costs(run, 50);
  assert.deepEqual(run.nodes.slice(2).map(([, x, y]) => [x, y]), [[20, 0], [70, 0]]);
  for (const result of run.results) assert.deepEqual(result.path, [run.startNode, run.endNode]);
  costs(query(data, end, start, "car"), Infinity);
  costs(query(data, end, start, "walk"), 50);
  assert.equal(data.nodes.length, 2, "routing must leave the shared dataset untouched");
});

test("handles identical positions, endpoints and two separate split edges", () => {
  const data = network([[0, 0], [100, 0], [200, 0]], [
    [0, 1, 100, 1, 1, "footway"],
    [1, 2, 100, 1, 1, "footway"]
  ]);
  const same = query(data, { edge: 0, t: .5 }, { edge: 0, t: .5 });
  costs(same, 0);
  assert.equal(same.nodes.length, 4);
  assert.equal(same.startNode, same.endNode);
  for (const route of same.results) assert.deepEqual(route.path, [same.startNode]);
  costs(query(data, { edge: 0, t: .75 }, { edge: 1, t: .2 }), 45);
  const exactNode = query(data, { edge: 0, t: 1 }, 1);
  costs(exactNode, 0);
  assert.equal(exactNode.nodes.length, data.nodes.length);
});

test("returns an explicit unreachable result for disconnected or mode-blocked endpoints", () => {
  const data = network([[0, 0], [10, 0], [30, 0]], [[0, 1, 10, 1, 1, "footway"]]);
  for (const run of [query(data, 0, 2), query(data, { edge: 0, t: .5 }, 1, "car")]) {
    costs(run, Infinity);
    for (const { distance, seconds, path, edgePath } of run.results) {
      assert.equal(distance, Infinity);
      assert.equal(seconds, Infinity);
      assert.deepEqual(path, []);
      assert.deepEqual(edgePath, []);
    }
  }
});

test("chooses the shortest or fastest path for the selected objective", () => {
  const data = network([[0, 0], [20, 0], [10, 10]], [
    [0, 1, 20, 1, 1, "steps"],
    [0, 2, 15, 1, 1, "footway"],
    [2, 1, 15, 1, 1, "footway"]
  ]);
  const shortest = query(data, 0, 1);
  costs(shortest, 20);
  const fastest = query(data, 0, 1, "walk", "time");
  costs(fastest, 30 / 1.36);
  for (const result of shortest.results) {
    assert.deepEqual(result.path, [0, 1]);
    close(result.seconds, 20 / .72);
  }
  for (const result of fastest.results.filter(route => exactIds.has(route.id))) {
    assert.deepEqual(result.path, [0, 2, 1]);
    close(result.distance, 30);
  }
});

test("BFS minimizes hops and DFS finds a feasible depth-first route without a weighted optimum claim", () => {
  const data = network([[0, 0], [40, 0], [20, 10], [20, -10], [28, -10]], [
    [0, 3, 20, 1, 0, "footway"],
    [3, 4, 25, 1, 0, "footway"],
    [4, 1, 15, 1, 0, "footway"],
    [0, 1, 50, 1, 0, "footway"],
    [0, 2, 10, 1, 0, "footway"],
    [2, 1, 25, 1, 0, "footway"]
  ]);
  const run = query(data, 0, 1);
  costs(run, 35);
  const bfs = run.results.find(result => result.id === "bfs");
  const dfs = run.results.find(result => result.id === "dfs");
  assert.deepEqual([bfs.path, bfs.hops, bfs.cost], [[0, 1], 1, 50]);
  assert.deepEqual([dfs.path, dfs.hops, dfs.cost], [[0, 3, 4, 1], 3, 60]);
  isLegal(data, bfs, 1, 0, 1);
  isLegal(data, dfs, 1, 0, 1);
});

test("caches ALT by input identity, travel mode and objective", () => {
  const data = network([[0, 0], [10, 0], [20, 0]], [
    [0, 1, 11, 3, 1, "steps"],
    [1, 2, 11, 3, 3, "footway"]
  ]);
  const walkDistance = { mode: "walk", objective: "distance" };
  assert.deepEqual(prepare(data, walkDistance), { landmarkCount: 3, cached: false });
  assert.deepEqual(prepare(data, walkDistance), { landmarkCount: 3, cached: true });
  assert.equal(prepare(data, { mode: "bike", objective: "distance" }).cached, false);
  assert.equal(prepare(data, { mode: "walk", objective: "time" }).cached, false);
  assert.equal(prepare({ ...data }, walkDistance).cached, false);
  const start = { edge: 0, t: .25 };
  const end = { edge: 1, t: .75 };
  const split = query(data, start, end, "bike", "time");
  costs(split, 8.25 / 1.1 + 8.25 / 2.7);
  costs(query(data, end, start, "bike", "time"), Infinity);
  costs(query(data, end, start, "walk", "time"), 8.25 / .72 + 8.25 / 1.36);
  const onlyAlt = compute(data, { start, end, mode: "bike", algorithms: ["alt"] });
  assert.deepEqual(onlyAlt.results.map(route => route.id), ["alt"]);
  close(onlyAlt.results[0].cost, 16.5);
});

test("bidirectional search does not stop at its first available complete path", () => {
  const data = network([[0, 0], [3, 0], [1, 0], [2, 0]], [
    [0, 1, 10, 1, 0, "footway"],
    [0, 2, 2, 1, 0, "footway"],
    [2, 3, 2, 1, 0, "footway"],
    [3, 1, 2, 1, 0, "footway"]
  ]);
  const run = query(data, 0, 1);
  costs(run, 6);
  const route = run.results[2];
  assert.deepEqual(route.path, [0, 2, 3, 1]);
  assert.ok(route.trace.some(([, , side]) => side === 1));
});

test("preserves optimal costs and valid routes when optima and zero costs tie", () => {
  const data = network([[0, 0], [1, 1], [1, -1], [2, 0]], [
    [0, 1, 2, 1, 1, "footway"],
    [0, 2, 2, 1, 1, "footway"],
    [1, 2, 0, 1, 1, "footway"],
    [1, 3, 2, 1, 1, "footway"],
    [2, 3, 2, 1, 1, "footway"]
  ]);
  const run = query(data, 0, 3);
  costs(run, 4);
  for (const result of run.results) isLegal(data, result, 1, 0, 3);
});

function isLegal(data, result, bit, source, target) {
  assert.equal(result.path[0], source);
  assert.equal(result.path.at(-1), target);
  assert.equal(result.edgePath.length, result.path.length - 1);
  let meters = 0;
  for (let i = 0; i < result.edgePath.length; i += 1) {
    const [a, b, length, maskAB, maskBA] = data.edges[result.edgePath[i]];
    const from = result.path[i];
    const to = result.path[i + 1];
    assert.ok((a === from && b === to && (maskAB & bit)) || (b === from && a === to && (maskBA & bit)));
    meters += length;
  }
  close(result.distance, meters);
}

// This reference scans every node for the next distance, without sharing the
// heap, prepared graph, heuristic, path reconstruction, or stopping condition.
function fullScanDistance(data, bit, source, target) {
  const distance = data.nodes.map(() => Infinity);
  const visited = new Set();
  distance[source] = 0;
  for (;;) {
    let next = -1;
    let best = Infinity;
    distance.forEach((value, node) => {
      if (!visited.has(node) && value < best) {
        next = node;
        best = value;
      }
    });
    if (next === -1) return distance[target];
    visited.add(next);
    for (const [a, b, meters, maskAB, maskBA] of data.edges) {
      if (a === next && (maskAB & bit)) distance[b] = Math.min(distance[b], best + meters);
      if (b === next && (maskBA & bit)) distance[a] = Math.min(distance[a], best + meters);
    }
  }
}

test("matches independent full-scan Dijkstra on fixed-seed directed networks", () => {
  let state = 17421;
  function sample(limit) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 9) % limit;
  }

  for (let trial = 0; trial < 32; trial += 1) {
    const count = 5 + sample(11);
    const coordinates = Array.from({ length: count }, () => [sample(600) - 300, sample(600) - 300]);
    const edges = [];
    for (let a = 0; a < count; a += 1) {
      for (let b = a + 1; b < count; b += 1) {
        if (sample(5) >= 2) continue;
        const adjacency = [a, b, 1 + sample(80), sample(8), sample(8), "residential"];
        edges.push(adjacency);
        if (sample(6) === 0) edges.push([a, b, 1 + sample(80), sample(8), sample(8), "residential"]);
      }
    }
    const graph = network(coordinates, edges);
    for (const [mode, bit, fixedSpeed] of [["walk", 1, 1.36], ["bike", 2, 4.1], ["car", 4, 5.56]]) {
      for (let run = 0; run < 6; run += 1) {
        const source = sample(count);
        const target = sample(count);
        const expected = fullScanDistance(graph, bit, source, target);
        const observed = query(graph, source, target, mode);
        costs(observed, expected);
        for (const result of observed.results) {
          if (Number.isFinite(expected)) isLegal(graph, result, bit, source, target);
          else assert.deepEqual(result.path, []);
        }
        costs(query(graph, source, target, mode, "time"), expected / fixedSpeed);
      }
    }
  }
});
