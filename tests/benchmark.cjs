const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");
const { compute, prepare, snap } = require("../dist/routing.js");

const sandbox = { window: {} };
const file = path.join(__dirname, "../dist/data.js");
vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file, timeout: 2_000 });
const campus = sandbox.window.YANYUAN;
const routes = [
  ["dorm-35", "teaching-2"],
  ["gate-west", "library"],
  ["gate-east", "tower"],
  ["gate-south", "gate-east-small"],
  ["newsun", "science"],
  ["nongyuan", "hall"],
  ["guanghua-2", "jiayuan"]
];
const modes = ["walk", "bike", "car"];
const objectives = ["distance", "time"];
const algorithms = ["dijkstra", "astar", "bidirectional", "alt"];
const repetitions = 24;
const coldRepetitions = 8;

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
      workload.push({ start: a, end: b, mode, objective });
      workload.push({ start: b, end: a, mode, objective });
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

function verify(results) {
  const baseline = results.find(result => result.id === "dijkstra");
  for (const result of results) {
    if (!Number.isFinite(baseline.cost)) assert.equal(result.cost, Infinity);
    else assert.ok(Math.abs(result.cost - baseline.cost) < 1e-6, result.id);
  }
  return Number.isFinite(baseline.cost);
}

// Prime the JavaScript implementation but use new dataset identities for
// every cold measurement. Geometry data itself is loaded once from disk.
for (const mode of modes) {
  for (const objective of objectives) prepare(campus, { mode, objective });
}
for (let round = 0; round < 3; round += 1) {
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
      "graph + endpoint setup p50 ms": fmt(median(graphTimes)),
      "landmark preprocessing p50 ms": fmt(median(landmarkTimes))
    });
  }
}

const samples = new Map(algorithms.map(id => [id, { expanded: [], elapsed: [] }]));
let reachable = 0;
for (let round = 0; round < repetitions; round += 1) {
  // Rotate execution order to reduce systematic first/last timing effects.
  const offset = round % algorithms.length;
  const order = [...algorithms.slice(offset), ...algorithms.slice(0, offset)];
  for (const query of workload) {
    const { results } = compute(campus, { ...query, algorithms: order });
    if (!verify(results)) continue;
    if (round === 0) reachable += 1;
    for (const result of results) {
      const sample = samples.get(result.id);
      if (round === 0) sample.expanded.push(result.trace.length);
      sample.elapsed.push(result.elapsedMs);
    }
  }
}

console.log(`Dataset ${campus.snapshot}, Node ${process.version}, ${os.cpus()[0]?.model || os.arch()}`);
console.log(`${workload.length} accepted campus queries, ${reachable} reachable, ${workload.length - reachable} unreachable, ${snapBlocked} blocked by snap thresholds.`);
console.log("Cold in-memory setup after loading the dataset, " + coldRepetitions + " samples per configuration.");
console.table(cold);
console.log("Warm point-to-point search on the reachable cases, " + repetitions + " repetitions per case.");
console.log("Timing includes route reconstruction and trace creation. It excludes graph setup and landmark preprocessing.");
console.table(algorithms.map(id => {
  const { expanded, elapsed } = samples.get(id);
  return {
    algorithm: id,
    "expanded median": fmt(median(expanded), 0),
    "expanded total": expanded.reduce((sum, value) => sum + value, 0),
    "elapsed p50 ms": fmt(median(elapsed)),
    "elapsed p90 ms": fmt(quantile(elapsed, .9))
  };
}));
console.log("The results describe this campus dataset and workload. No global runtime ranking is implied.");
