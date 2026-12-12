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
  ["光华2 → 家园", "guanghua-2", "jiayuan"],
  ["中关新园 → 二教", "global-village", "teaching-2"],
  ["王选所 → 东南门", "wict", "gate-southeast"],
  ["承泽园 → 西门", "chengze", "gate-west"],
  ["畅春园 → 图书馆", "changchun", "library"]
];
const exactAlgorithms = new Set(["dijkstra", "astar", "bidirectional", "alt"]);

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

test("bundled regional map has unique points of interest and preserves dorm aliases", () => {
  assert.ok(campus.places.length >= 61);
  assert.equal(new Set(campus.places.map(item => item.id)).size, campus.places.length);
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
  assert.ok(placeById("wict").aliases.includes("王选所"));
  assert.equal(placeById("wict").knownEntrance, false);
  assert.ok(campus.areas.some(area => area.id === "chengze" && area.ring.length > 3));
  assert.ok(campus.areas.some(area => area.id === "changchun" && area.ring.length > 3));
  assert.ok(campus.areas.some(area => area.id === "global-village" && area.ring.length > 3));
  const dorms45 = [placeById("dorm-45"), placeById("dorm-45a"), placeById("dorm-45b")];
  assert.deepEqual(dorms45.map(place => place.source), ["way/272303341", "way/272303337", "way/272303338"]);
  assert.equal(new Set(dorms45.map(place => place.position.join(","))).size, 3);
  for (const [suffix, character] of [["a", "甲"], ["b", "乙"]]) {
    const place = placeById(`dorm-45${suffix}`);
    assert.equal(place.name, `燕园45${character}楼`);
    assert.ok(place.aliases.includes(`45${suffix.toUpperCase()}`));
    assert.equal(place.campusScope, "main");
    assert.ok(closestAnchor(place, "walk").distance <= 42);
  }
});

test("regional signals and building calibration remain grounded in sourced coordinates", () => {
  const west = Math.min(...campus.coverage.map(p => p[0]));
  const east = Math.max(...campus.coverage.map(p => p[0]));
  const south = Math.min(...campus.coverage.map(p => p[1]));
  const north = Math.max(...campus.coverage.map(p => p[1]));
  assert.ok(campus.signals.length > 100);
  assert.equal(new Set(campus.signals.map(signal => signal.id)).size, campus.signals.length);
  assert.ok(campus.signals.every(({x, y}) => x >= west && x <= east && y >= south && y <= north));
  assert.ok(campus.signals.every(signal => typeof signal.withinCampus === "boolean"));
  assert.ok(campus.waterHoles.some(ring => ring.length >= 4));
  const pagoda = campus.buildings.find(building => building.name === "博雅塔");
  assert.equal(pagoda.height, 37);
  assert.equal(pagoda.tiers, 13);
  assert.equal(pagoda.heightBasis, "pku-heritage");
});

test("detached PKU teaching parcels remain campus areas and cross-campus routing keeps public edges", () => {
  const nsd = campus.areas.find(area => area.id === "nsd");
  assert.equal(nsd?.scope, "pku-site");
  assert.equal(nsd.geometrySource, "relation/17308239");
  assert.equal(placeById("nsd").campusScope, "pku-site");
  assert.equal(placeById("langrun").campusScope, "main");
  for (const id of ["chengze", "physics", "chemistry", "engineering-east"]) {
    assert.ok(campus.areas.some(area => area.id === id && area.scope === "pku-site"), `${id} must be marked as a PKU parcel`);
  }
  const display = new Set(campus.mapEdges);
  assert.equal(display.size, campus.mapEdges.length);
  assert.ok(display.size > 1000 && display.size < campus.edges.length);
  assert.equal(campus.contextEdges, undefined);
  const start = closestAnchor(placeById("nsd"), "walk");
  const end = closestAnchor(placeById("teaching-2"), "walk");
  const { results: [route] } = compute(campus, { start, end, mode: "walk", algorithms: ["astar"] });
  assert.ok(Number.isFinite(route.distance));
  assert.ok(route.edgePath.some(edge => display.has(edge)), "route must use roads inside the campus");
  assert.ok(route.edgePath.some(edge => !display.has(edge)), "route may use public connector streets");
});

test("the single overview outline includes all display parcels and their illustrated gaps", () => {
  const outline = campus.overviewBoundary;
  assert.ok(outline.length >= 20);
  assert.equal(outline[0].join(), outline.at(-1).join());
  assert.equal(new Set(outline.slice(0, -1).map(point => point.join())).size, outline.length - 1);

  function covers(ring, [x, y]) {
    let inside = false;
    for (let i = 1; i < ring.length; i += 1) {
      const [ax, ay] = ring[i - 1];
      const [bx, by] = ring[i];
      if (Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) < 1e-7
        && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)
        && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
      if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) inside = !inside;
    }
    return inside;
  }

  for (const area of campus.areas) {
    assert.ok(area.ring.every(point => covers(outline, point)), `overview should preserve all of ${area.name}`);
  }
  for (const gap of [[580, -180], [-399, 370]]) {
    assert.ok(covers(outline, gap));
    assert.ok(campus.areas.every(area => !covers(area.ring, gap)), "an illustrated gap must remain distinct from mapped parcels");
  }
  assert.ok(!covers(outline, [-530, -430]), "the overview should keep the southwest indentation in the sketch");

  const campusRoads = new Set(campus.mapEdges);
  const overviewRoads = new Set(campus.overviewMapEdges);
  assert.equal(overviewRoads.size, campus.overviewMapEdges.length);
  assert.ok(campus.mapEdges.every(index => overviewRoads.has(index)));
  assert.ok(overviewRoads.size > campusRoads.size && overviewRoads.size < campus.edges.length);
  const additionalStreets = new Set(campus.overviewMapEdges.filter(index => !campusRoads.has(index))
    .map(index => campus.edges[index][6]));
  for (const street of ["颐和园路", "中关村北大街", "成府路"]) {
    assert.ok(additionalStreets.has(street), `show ${street} between the parcels in the overview`);
  }
});

test("campus sports layers preserve sourced pitch, track, basketball and volleyball footprints", () => {
  assert.ok(campus.sports.length >= 14);
  assert.equal(new Set(campus.sports.map(venue => venue.id)).size, campus.sports.length);
  assert.ok(campus.sports.every(venue => venue.ring.length >= 4
    && venue.ring[0].join(',') === venue.ring.at(-1).join(',') && venue.area >= 12));
  assert.ok(campus.sports.some(venue => venue.kind === "track" && venue.name === "五四体育场"));
  assert.ok(campus.sports.some(venue => venue.kind === "basketball" && venue.name === "二体篮球场"));
  assert.ok(campus.sports.some(venue => venue.kind === "volleyball" && venue.id === "way/531129100"));
  assert.ok(campus.places.some(place => place.name === "排球场" && place.source === "way/531129100"));
});

test("campus footpaths are selectable for pedestrians and excluded from cycling and driving", () => {
  const smallPaths = campus.edges.filter(edge => ["path", "footway", "steps", "pedestrian", "track"].includes(edge[5]));
  assert.ok(smallPaths.length > 1000);
  assert.ok(smallPaths.every(([, , , forward, reverse]) => (forward | reverse) === 1));
  const candidate = smallPaths.find(edge => edge[5] === "path" && edge[2] > 12);
  assert.ok(candidate);
  const [from, to] = candidate;
  const [, x1, y1] = campus.nodes[from];
  const [, x2, y2] = campus.nodes[to];
  const midpoint = [(x1 + x2) / 2, (y1 + y2) / 2];
  const walked = snap(campus, ...midpoint, "walk");
  assert.ok(walked.distance < 0.001);
  assert.equal(campus.edges[walked.edge][5], "path");
  for (const mode of ["bike", "car"]) {
    assert.notEqual(snap(campus, ...midpoint, mode).edge, walked.edge);
  }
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
        assert.equal(run.results.length, 6);
        assert.ok(reference.cost > 0, `${mode} ${objective} requires a nonempty trip`);
        const bfs = run.results.find(result => result.id === "bfs");
        for (const result of run.results) {
          checkRoute(result, run, start, end, bit);
          if (exactAlgorithms.has(result.id)) close(result.cost, reference.cost, `${mode} ${objective} agreement for ${result.id}`);
          assert.ok(bfs.path.length <= result.path.length, `BFS must minimize hops against ${result.id}`);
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
  const detached = osmNode("1295880136");
  const pedestrianConnection = osmNode("1293134717");
  for (const { mode, bit } of modes) {
    for (const [source, expected] of [[detached, false], [pedestrianConnection, mode === "walk"]]) {
      assert.equal(reachability(source, bit).has(eastGate), expected);
      for (const objective of ["distance", "time"]) {
        const { results } = compute(campus, { start: { node: source }, end: { node: eastGate }, mode, objective });
        for (const result of results) {
          if (expected) {
            if (exactAlgorithms.has(result.id)) close(result.cost, results[0].cost, "exact algorithms agree on optimal cost");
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
