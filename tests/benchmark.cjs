const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");
const { compute, prepare, snap } = require("../dist/routing.js");
const { cases, run } = require("../dist/experiments.js");

const sandbox = { window: {} };
const file = path.join(__dirname, "../dist/data.js");
const bundledData = fs.readFileSync(file);
vm.runInNewContext(bundledData.toString("utf8"), sandbox, { filename: file, timeout: 2_000 });
const campus = sandbox.window.YANYUAN;
const routes = [
  ["dorm-35", "teaching-2"],
  ["gate-west", "library"],
  ["gate-east", "tower"],
  ["gate-south", "gate-east-small"],
  ["newsun", "science"],
  ["nongyuan", "hall"],
  ["guanghua-2", "jiayuan"],
  ["global-village", "teaching-2"],
  ["wict", "gate-southeast"],
  ["chengze", "gate-west"],
  ["changchun", "library"]
];
const modes = ["walk", "bike", "car"];
const objectives = ["distance", "time"];
const algorithms = ["dijkstra", "astar", "bidirectional", "alt"];
const repetitions = 24;
const coldRepetitions = 8;
const warmupRepetitions = 3;
const costTolerance = 1e-6;

function bestAnchor(id, mode) {
  const place = campus.places.find(item => item.id === id);
  assert.ok(place, id);
  const anchors = place.anchors.length ? place.anchors : [place.position];
  return anchors.map(([x, y]) => snap(campus, x, y, mode))
    .filter(Boolean)
    .sort((a, b) => a.distance - b.distance)[0];
}

const workload = [];
let snapBlocked = 0;
for (const mode of modes) {
  const limit = mode === "car" ? 62 : 42;
  for (const [origin, destination] of routes) {
    const a = bestAnchor(origin, mode);
    const b = bestAnchor(destination, mode);
    if (!a || !b || a.distance > limit || b.distance > limit) {
      snapBlocked += 4;
      continue;
    }
    for (const objective of objectives) {
      workload.push({ origin, destination, start: a, end: b, mode, objective });
      workload.push({ origin: destination, destination: origin, start: b, end: a, mode, objective });
    }
  }
}

function quantile(values, fraction) {
  if (values.length === 0) return NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

const fmt = (value, digits = 4) => value.toFixed(digits);
const median = values => quantile(values, .5);

function verify(query, results) {
  const baseline = results.find(result => result.id === "dijkstra");
  const label = query.origin + " → " + query.destination + ", " + query.mode + "/" + query.objective;
  for (const result of results) {
    const message = label + ", " + result.id + ": " + result.cost + " vs " + baseline.cost;
    if (!Number.isFinite(baseline.cost)) assert.equal(result.cost, Infinity, message);
    else assert.ok(Math.abs(result.cost - baseline.cost) < costTolerance, message);
  }
}

// Prime the JavaScript implementation but use new dataset identities for
// every cold measurement. Geometry data itself is loaded once from disk.
for (const mode of modes) {
  for (const objective of objectives) prepare(campus, { mode, objective });
}
for (let round = 0; round < warmupRepetitions; round += 1) {
  for (const query of workload) compute(campus, { ...query, algorithms });
}

const cold = [];
for (const mode of modes) {
  for (const objective of objectives) {
    const query = workload.find(item => item.mode === mode && item.objective === objective);
    if (!query) continue;
    const graphTimes = [];
    const landmarkTimes = [];
    let count = 0;
    for (let sample = 0; sample < coldRepetitions; sample += 1) {
      const fresh = { ...campus };
      const started = performance.now();
      compute(fresh, { ...query, algorithms: [] });
      const graphReady = performance.now();
      const setup = prepare(fresh, { mode, objective });
      landmarkTimes.push(performance.now() - graphReady);
      graphTimes.push(graphReady - started);
      assert.ok(!setup.cached);
      count = setup.landmarkCount;
    }
    cold.push({
      mode,
      objective,
      landmarks: count,
      graphAndEndpointP50Ms: median(graphTimes),
      landmarkPreparationP50Ms: median(landmarkTimes)
    });
  }
}

const observations = workload.map(query => ({
  query,
  metrics: Object.fromEntries(algorithms.map(id => [id, { expanded: 0, elapsed: [] }]))
}));
for (let round = 0; round < repetitions; round += 1) {
  // Rotate execution order to reduce systematic first/last timing effects.
  const offset = round % algorithms.length;
  const order = [...algorithms.slice(offset), ...algorithms.slice(0, offset)];
  for (const { query, metrics } of observations) {
    const { results } = compute(campus, { ...query, algorithms: order });
    verify(query, results);
    for (const result of results) {
      const sample = metrics[result.id];
      if (round === 0) {
        sample.cost = result.cost;
        sample.distance = result.distance;
        sample.seconds = result.seconds;
        sample.expanded = result.trace.length;
      }
      if (Number.isFinite(result.cost)) sample.elapsed.push(result.elapsedMs);
    }
  }
}

function wasReachable(row) {
  return Number.isFinite(row.metrics.dijkstra.cost);
}

function summarize(rows) {
  return algorithms.map(id => {
    const values = rows.map(row => row.metrics[id]);
    const expanded = values.map(value => value.expanded);
    const elapsed = values.flatMap(value => value.elapsed);
    return {
      algorithm: id,
      expandedMedian: median(expanded),
      expandedTotal: expanded.reduce((sum, value) => sum + value, 0),
      elapsedP50Ms: median(elapsed),
      elapsedP90Ms: quantile(elapsed, .9),
      timedSamples: elapsed.length
    };
  });
}

const reachable = observations.filter(wasReachable);
const byModeAndObjective = modes.flatMap(mode => objectives.map(objective => {
  const accepted = observations.filter(row => row.query.mode === mode && row.query.objective === objective);
  const solved = accepted.filter(wasReachable);
  return { mode, objective, accepted: accepted.length, reachable: solved.length, algorithms: summarize(solved) };
}));
const teaching = cases.map(({ id, title, objective }) => ({
  id,
  title,
  objective,
  algorithms: run(campus, { compute, snap }, id).results.map(({ id, distance, seconds, cost, hops, trace }) => ({
    id, distance, seconds, cost, hops, expanded: trace.length
  }))
}));
const report = {
  dataset: {
    snapshot: campus.snapshot,
    sha256: createHash("sha256").update(bundledData).digest("hex"),
    nodes: campus.nodes.length,
    segments: campus.edges.length
  },
  environment: { node: process.version, platform: os.platform(), arch: os.arch(), cpu: os.cpus()[0]?.model || os.arch() },
  method: {
    presets: routes, modes, objectives, algorithms, warmupRepetitions, repetitions, coldRepetitions, costTolerance,
    warmTiming: "Search, trace creation and route reconstruction; excludes file load, snapping, graph and ALT preprocessing, and UI animation",
    expansion: "One valid state removed from the frontier; bidirectional search can expand a vertex from each endpoint"
  },
  accepted: observations.length,
  reachable: reachable.length,
  unreachable: observations.length - reachable.length,
  snapBlocked,
  cold,
  warm: summarize(reachable),
  byModeAndObjective,
  teaching
};
if (process.argv.includes("--json")) {
  report.queries = observations.map(({ query, metrics }) => ({
    origin: query.origin,
    destination: query.destination,
    mode: query.mode,
    objective: query.objective,
    startSnapMeters: query.start.distance,
    endSnapMeters: query.end.distance,
    reachable: Number.isFinite(metrics.dijkstra.cost),
    algorithms: algorithms.map(id => {
      const { elapsed, ...values } = metrics[id];
      return { id, ...values, elapsedP50Ms: median(elapsed) };
    })
  }));
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Dataset ${report.dataset.snapshot}, SHA256 ${report.dataset.sha256}`);
  console.log(`Node ${report.environment.node}, ${report.environment.platform}/${report.environment.arch}, ${report.environment.cpu}`);
  console.log(`${report.accepted} accepted campus queries, ${report.reachable} reachable, ${report.unreachable} unreachable, ${snapBlocked} blocked by snap thresholds.`);
  console.log("Cold in-memory setup after dataset load, " + coldRepetitions + " samples per configuration.");
  console.table(cold.map(({ mode, objective, landmarks, graphAndEndpointP50Ms, landmarkPreparationP50Ms }) => ({
    mode, objective, landmarks, "graph + endpoint setup p50 ms": fmt(graphAndEndpointP50Ms),
    "landmark preprocessing p50 ms": fmt(landmarkPreparationP50Ms)
  })));
  console.log("Warm point-to-point search on reachable cases, " + repetitions + " repetitions per case.");
  console.log(report.method.expansion + ".");
  console.log(report.method.warmTiming + ".");
  console.table(report.warm.map(value => ({
    algorithm: value.algorithm, "expanded median": value.expandedMedian, "expanded total": value.expandedTotal,
    "elapsed p50 ms": fmt(value.elapsedP50Ms), "elapsed p90 ms": fmt(value.elapsedP90Ms)
  })));
  console.log("Teaching scenarios computed by the same routing engine.");
  for (const scenario of teaching) {
    console.log(scenario.title + " (" + scenario.objective + ")");
    console.table(scenario.algorithms.map(({ id, distance, seconds, cost, hops, expanded }) => ({
      id, distance: fmt(distance, 2), seconds: fmt(seconds, 2), cost: fmt(cost, 2), hops, expanded
    })));
  }
  console.log("These measures apply to this graph and workload. Use --json for per-configuration and per-query results.");
}
