const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { compute, snap } = require("../dist/routing.js");

const sandbox = { window: {} };
const dataFile = path.join(__dirname, "../dist/data.js");
vm.runInNewContext(fs.readFileSync(dataFile, "utf8"), sandbox, { filename: dataFile, timeout: 2_000 });
const campus = sandbox.window.YANYUAN;
const modes = [
  { mode: "walk", bit: 1, limit: 42 },
  { mode: "bike", bit: 2, limit: 42 },
  { mode: "car", bit: 4, limit: 62 }
];
const presets = [
  ["35楼 → 二教", "dorm-35", "teaching-2"],
  ["西门 → 图书馆东侧", "gate-west", "library"],
  ["东门 → 博雅塔", "gate-east", "tower"],
  ["南门 → 小东门", "gate-south", "gate-east-small"],
  ["新太阳 → 理教", "newsun", "science"],
  ["农园 → 百讲", "nongyuan", "hall"],
  ["光华2 → 家园", "guanghua-2", "jiayuan"]
];

function placeById(id) {
  const place = campus.places.find(item => item.id === id);
  assert.ok(place, `Unknown place ${id}`);
  return place;
}

function closestAnchor(place, mode) {
  const anchors = place.anchors.length ? place.anchors : [place.position];
  const candidates = anchors.map(([x, y]) => snap(campus, x, y, mode)).filter(Boolean);
  return candidates.sort((a, b) => a.distance - b.distance)[0];
}

function close(actual, expected, message) {
  assert.ok(Number.isFinite(actual) && Number.isFinite(expected) && Math.abs(actual - expected) < 1e-6,
    `${message}: ${actual} versus ${expected}`);
}

function checkRoute(result, run, start, end, bit) {
  const { path: nodes, edgePath } = result;
  assert.equal(nodes[0], run.startNode);
  assert.equal(nodes.at(-1), run.endNode);
  assert.equal(edgePath.length, nodes.length - 1);

  function fraction(node, edgeIndex, first, last) {
    if (node === first) return 0;
    if (node === last) return 1;
    if (node === run.startNode && start.edge === edgeIndex) return start.t;
    if (node === run.endNode && end.edge === edgeIndex) return end.t;
    assert.fail(`Node ${node} is not on edge ${edgeIndex}`);
  }

  let measured = 0;
  for (const [i, edgeIndex] of edgePath.entries()) {
    const edge = campus.edges[edgeIndex];
    assert.ok(edge, `Invalid edge ${edgeIndex}`);
    const [first, last, meters, forward, reverse] = edge;
    const a = fraction(nodes[i], edgeIndex, first, last);
    const b = fraction(nodes[i + 1], edgeIndex, first, last);
    assert.notEqual(a, b, `Zero-length traversal of edge ${edgeIndex}`);
    assert.ok((a < b ? forward : reverse) & bit, `Mode cannot traverse edge ${edgeIndex} in this direction`);
    measured += meters * Math.abs(b - a);
  }
  close(result.distance, measured, "advertised distance matches walked segments");
  assert.ok(Number.isFinite(result.seconds) && result.seconds > 0);
}

test("bundled campus map has 41 unique points of interest and the expected dorm aliases", () => {
  assert.equal(campus.places.length, 41);
  assert.equal(new Set(campus.places.map(item => item.id)).size, 41);
  for (const place of campus.places) {
    assert.ok(place.name.length && place.position.every(Number.isFinite));
    assert.ok(place.anchors.length && place.anchors.every(anchor => anchor.every(Number.isFinite)));
  }
  for (const number of [28, 29, 30, 31, 32, 35, 43, 44, 45, 46, 47, 48]) {
    const dorm = placeById(`dorm-${number}`);
    assert.equal(dorm.name, `燕园${number}楼`);
    for (const alias of [String(number), `${number}楼`, `${number}号楼`, `宿舍${number}`, `燕园${number}号楼`]) {
      assert.ok(dorm.aliases.includes(alias), `Missing search phrase ${alias}`);
    }
  }
  assert.ok(placeById("teaching-2").aliases.includes("二教"));
  assert.ok(placeById("science").aliases.includes("理教"));
  assert.ok(placeById("hall").aliases.includes("百讲"));
});

for (const [label, originId, destinationId] of presets) {
  test(`${label} is selectable, legal, and agrees across algorithms for both objectives`, () => {
    const origin = placeById(originId);
    const destination = placeById(destinationId);
    for (const { mode, bit, limit } of modes) {
      const start = closestAnchor(origin, mode);
      const end = closestAnchor(destination, mode);
      assert.ok(start && start.distance <= limit, `${mode} start exceeds ${limit} m snap threshold`);
      assert.ok(end && end.distance <= limit, `${mode} end exceeds ${limit} m snap threshold`);
      for (const objective of ["distance", "time"]) {
        const run = compute(campus, { start, end, mode, objective });
        const [reference] = run.results;
        assert.equal(run.results.length, 3);
        assert.ok(reference.cost > 0, `${mode} ${objective} requires a nonempty trip`);
        for (const result of run.results) {
          checkRoute(result, run, start, end, bit);
          close(result.cost, reference.cost, `${mode} ${objective} agreement for ${result.id}`);
          close(result.cost, objective === "distance" ? result.distance : result.seconds, "reported objective");
        }
      }
    }
  });
}

function osmNode(id) {
  const node = campus.nodes.findIndex(([osmId]) => osmId === id);
  assert.notEqual(node, -1, `Missing OSM node ${id}`);
  return node;
}

function reachability(source, bit) {
  const next = campus.nodes.map(() => []);
  for (const [a, b, , forward, reverse] of campus.edges) {
    if (forward & bit) next[a].push(b);
    if (reverse & bit) next[b].push(a);
  }
  const queue = [source];
  const discovered = new Set(queue);
  for (let index = 0; index < queue.length; index += 1) {
    for (const node of next[queue[index]]) {
      if (discovered.has(node)) continue;
      discovered.add(node);
      queue.push(node);
    }
  }
  return discovered;
}

test("handles real disconnected components and mode-dependent reachability", () => {
  // These are graph-node fixtures. Landmark routing may instead snap to a
  // different nearby edge that permits travel in the selected mode.
  const eastGate = osmNode("2748949454");
  const detached = osmNode("1422005383");
  const pedestrianConnection = osmNode("4915767664");
  for (const { mode, bit } of modes) {
    for (const [source, expected] of [[detached, false], [pedestrianConnection, mode === "walk"]]) {
      assert.equal(reachability(source, bit).has(eastGate), expected);
      for (const objective of ["distance", "time"]) {
        const { results } = compute(campus, { start: { node: source }, end: { node: eastGate }, mode, objective });
        for (const result of results) {
          if (expected) {
            close(result.cost, results[0].cost, "reachable modes agree on optimal cost");
            assert.equal(result.path.at(-1), eastGate);
          } else {
            assert.equal(result.cost, Infinity);
            assert.deepEqual(result.path, []);
          }
        }
      }
    }
  }
});
