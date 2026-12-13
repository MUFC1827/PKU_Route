const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const router = require("../dist/routing.js");
const experiments = require("../dist/experiments.js");

const exactIds = new Set(["dijkstra", "astar", "bidirectional", "alt"]);
const sandbox = { window: {} };
const dataFile = path.join(__dirname, "../dist/data.js");
vm.runInNewContext(fs.readFileSync(dataFile, "utf8"), sandbox, { filename: dataFile });
const campus = sandbox.window.YANYUAN;

function equalCost(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} differs from ${expected}`);
}

// Independently enumerate the simple routes on the five-node teaching
// graph, without reusing any priority queue, search trace, or engine costs.
function enumerateRoutes(graph, start, end) {
  function visit(route, distance, seconds) {
    const node = route.at(-1);
    if (node === end) return [{ route, distance, seconds, hops: route.length - 1 }];
    const possible = [];
    for (const [a, b, meters, ab, ba, type] of graph.edges) {
      const next = node === a && (ab & 1) ? b : node === b && (ba & 1) ? a : undefined;
      if (next === undefined || route.includes(next)) continue;
      const walkingSpeed = type === "steps" ? .72 : 1.36;
      possible.push(...visit([...route, next], distance + meters, seconds + meters / walkingSpeed));
    }
    return possible;
  }
  return visit([start], 0, 0);
}

test("the two teaching objectives share one graph and switch the exact optimum", () => {
  const distance = experiments.run(campus, router, "hops");
  const time = experiments.run(campus, router, "time");
  assert.equal(distance.graph, time.graph);
  assert.equal(distance.graph, experiments.smallGraph);
  assert.deepEqual(distance.start, time.start);
  assert.deepEqual(distance.end, time.end);
  const possible = enumerateRoutes(distance.graph, distance.startNode, distance.endNode);
  assert.equal(possible.length, 3);
  for (const experiment of [distance, time]) {
    const weight = experiment.objective === "distance" ? "distance" : "seconds";
    const best = possible.reduce((winner, candidate) => candidate[weight] < winner[weight] ? candidate : winner);
    for (const result of experiment.results.filter(item => exactIds.has(item.id))) {
      equalCost(result.cost, best[weight]);
      assert.deepEqual(result.path, best.route);
    }
  }
  assert.deepEqual(distance.results[0].path, [0, 3, 4]);
  assert.deepEqual(time.results[0].path, [0, 4]);
  const browser = {};
  const browserFile = path.join(__dirname, "../dist/experiments.js");
  vm.runInNewContext(fs.readFileSync(browserFile, "utf8"), browser, { filename: browserFile });
  const browserCases = browser.YanyuanExperiments;
  assert.deepEqual(Array.from(browserCases.cases, scenario => scenario.id), ["campus", "hops", "time"]);
  equalCost(browserCases.run(campus, router, "time").results[0].cost, time.results[0].cost);
});

test("the teaching graph separates fewest edges, first feasible, and shortest distance", () => {
  const example = experiments.run(campus, router, "hops");
  const possible = enumerateRoutes(example.graph, example.startNode, example.endNode);
  const bfs = example.results.find(result => result.id === "bfs");
  const dfs = example.results.find(result => result.id === "dfs");
  assert.equal(bfs.hops, Math.min(...possible.map(item => item.hops)));
  assert.deepEqual([bfs.path, bfs.distance], [[0, 4], 105]);
  assert.deepEqual([dfs.path, dfs.distance], [[0, 1, 2, 4], 124]);
  assert.equal(example.results[0].distance, 80);
  assert.ok(bfs.distance > example.results[0].distance && dfs.distance > bfs.distance);
});

test("the campus comparison uses one snapped request and records distinct expansion counts", () => {
  const example = experiments.run(campus, router, "campus");
  assert.equal(example.graph, campus);
  assert.deepEqual([example.scenario.startPlace, example.scenario.endPlace], ["dorm-35", "teaching-2"]);
  assert.ok(example.start.distance <= 42 && example.end.distance <= 42);
  const exact = example.results.filter(item => exactIds.has(item.id));
  assert.equal(exact.length, 4);
  assert.ok(exact[0].distance > 0);
  for (const result of exact) {
    equalCost(result.cost, exact[0].cost);
    assert.equal(result.path[0], example.startNode);
    assert.equal(result.path.at(-1), example.endNode);
    assert.ok(result.trace.length > 0);
  }
  const final = new Map(exact.map(result => [result.id, result.trace.length]));
  assert.ok(final.get("alt") < final.get("dijkstra"), "the chosen example visibly distinguishes expansions");
});
