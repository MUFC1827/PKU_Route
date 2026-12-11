const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../dist/atlas.js"), "utf8"), sandbox);
const atlas = sandbox.window.YanyuanAtlas;
const bounds = [-900, -680, 1100, 850];
const center = [100, 85];

function at(camera, width = 1360, height = 880) {
  return atlas.projection({ clientWidth: width, clientHeight: height }, { bounds, center, camera });
}

function assertSamePoint(actual, expected) {
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-7,
    `${actual} differs from ${expected}`);
}

test("continuous zoom keeps an on-screen ground point anchored across the 2D-to-3D transition", () => {
  for (const [width, height] of [[390, 420], [768, 540], [1360, 880]]) {
    const target = [width * .61, height * .54];
    const camera = { x: 100, y: 85, zoom: 1, tilt: 0 };
    const reference = at(camera, width, height).world(target);
    for (const zoom of [1.3, 1.7, 2.4, 3.2, 4.6, 6.8, 9.4, 12, 6.1, 3.3, 1]) {
      camera.zoom = zoom;
      camera.tilt = atlas.tiltForZoom(zoom);
      const moved = at(camera, width, height).world(target);
      camera.x += reference[0] - moved[0];
      camera.y += reference[1] - moved[1];
      assertSamePoint(at(camera, width, height).pixel(reference), target);
    }
  }
});

test("a 3D road crossing the near plane is clipped without bending its projected line", () => {
  const view = at({ x: 0, y: 0, zoom: 12, tilt: 1 });
  const behind = [-650, -1500];
  const front = [120, 90];
  assert.ok(view.isBehind(behind));
  assert.ok(!view.isBehind(front));
  const segment = view.projectSegment(behind, front);
  assertSamePoint(segment[1], view.pixel(front));
  const across = [front[0] * .95 + behind[0] * .05, front[1] * .95 + behind[1] * .05];
  assert.ok(!view.isBehind(across));
  const [ax, ay] = segment[0];
  const [bx, by] = segment[1];
  const [cx, cy] = view.pixel(across);
  const error = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) / Math.hypot(bx - ax, by - ay);
  assert.ok(error < 1e-7, `projected road deviates by ${error}px`);
  assert.equal(view.projectSegment(behind, [-650, -1600]), null);
});
