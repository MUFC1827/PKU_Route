(function () {
  "use strict";

  const streetZoom = 10;
  const maxTilt = 0.98;
  const nearPlane = 0.055;
  const depthSortedBuildings = new WeakMap();
  const buildingGeometry = new WeakMap();
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const mix = (from, to, weight) => from + (to - from) * weight;
  const smoothstep = (amount) => amount * amount * (3 - 2 * amount);
  const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const tiltForZoom = (zoom) => smoothstep(clamp((zoom - 1.65) / 5.1, 0, 1));

  function projection(surface, {bounds, center, camera, fit = false}) {
    const width = surface.clientWidth;
    const height = surface.clientHeight;
    const leftInset = !fit && width >= 821 ? Math.min(348, width * 0.39) : 0;
    const padding = fit ? 18 : 36;
    const drawable = Math.max(120, width - leftInset - 2 * padding);
    const usableHeight = Math.max(120, height - 2 * padding);
    const scale = Math.min(drawable / (bounds[2] - bounds[0]), usableHeight / (bounds[3] - bounds[1]))
      * (fit ? 1 : camera.zoom);
    const ox = leftInset + (width - leftInset) / 2;
    const oy = height / 2;
    const x0 = fit ? center[0] : camera.x;
    const y0 = fit ? center[1] : camera.y;
    const amount = fit ? 0 : clamp(camera.tilt || 0, 0, 1);
    const tilt = maxTilt * amount;

    if (!tilt) {
      const pixel = ([x, y]) => [ox + (x - x0) * scale, oy - (y - y0) * scale];
      return {
        width, height, scale, tilt, amount, eye: null,
        pixel, isBehind: () => false,
        projectRing: (ring) => ring.map(pixel),
        projectSegment: (a, b) => [pixel(a), pixel(b)],
        world: ([x, y]) => [x0 + (x - ox) / scale, y0 - (y - oy) / scale]
      };
    }

    const sine = Math.sin(tilt);
    const cosine = Math.cos(tilt);
    const focal = Math.max(160, height * 1.12);
    const cameraDistance = focal / scale;
    const normalY = sine / cameraDistance;
    const normalZ = cosine / cameraDistance;
    const eye = [x0, y0 - cameraDistance * sine];

    function depth([, y, z], elevation = 0) {
      return 1 + (y - y0) * normalY - (z ?? elevation) * normalZ;
    }

    // Camera space keeps the map center fixed as the viewing angle changes.
    function pixelAt([x, y, z], elevation, distance) {
      const offsetY = y - y0;
      return [
        ox + (x - x0) * scale / distance,
        oy - (offsetY * cosine + (z ?? elevation) * sine) * scale / distance
      ];
    }

    function pixel(point, elevation = 0) {
      return pixelAt(point, elevation, Math.max(nearPlane, depth(point, elevation)));
    }

    function intersectNear(a, b, from, to, elevation) {
      const t = (nearPlane - from) / (to - from);
      const crossing = [
        mix(a[0], b[0], t),
        mix(a[1], b[1], t),
        mix(a[2] ?? elevation, b[2] ?? elevation, t)
      ];
      return pixelAt(crossing, elevation, nearPlane);
    }

    // Clip the real segment in camera space before projecting it. Clamping
    // each endpoint separately would bend the projected line at high zoom.
    function projectSegment(a, b, elevation = 0) {
      const from = depth(a, elevation);
      const to = depth(b, elevation);
      if (from < nearPlane && to < nearPlane) return null;
      if (from >= nearPlane && to >= nearPlane) {
        return [pixelAt(a, elevation, from), pixelAt(b, elevation, to)];
      }
      const crossing = intersectNear(a, b, from, to, elevation);
      return from < nearPlane ? [crossing, pixelAt(b, elevation, to)] : [pixelAt(a, elevation, from), crossing];
    }

    function projectRing(ring, elevation = 0) {
      if (!ring.length) return [];
      const projected = [];
      let previous = ring[ring.length - 1];
      let previousDepth = depth(previous, elevation);
      for (const point of ring) {
        const currentDepth = depth(point, elevation);
        if ((previousDepth < nearPlane) !== (currentDepth < nearPlane)) {
          projected.push(intersectNear(previous, point, previousDepth, currentDepth, elevation));
        }
        if (currentDepth >= nearPlane) projected.push(pixelAt(point, elevation, currentDepth));
        previous = point;
        previousDepth = currentDepth;
      }
      return projected;
    }

    function world([x, y]) {
      // Invert the same perspective transform on the ground plane, so clicking
      // and anchoring a pinch identify a stable ground point at any tilt.
      const projectedNorth = (oy - y) / scale;
      const offsetY = projectedNorth / (cosine - projectedNorth * normalY);
      const depth = 1 + offsetY * normalY;
      return [x0 + (x - ox) * depth / scale, y0 + offsetY];
    }

    return {width, height, scale, tilt, amount, eye, eyeHeight: cameraDistance * cosine, pixel, world,
      projectRing, projectSegment, isBehind: (point, elevation) => depth(point, elevation) < nearPlane};
  }

  function area(ring) {
    return ring.reduce((sum, point, i) => {
      const next = ring[(i + 1) % ring.length];
      return sum + point[0] * next[1] - next[0] * point[1];
    }, 0);
  }

  function describeBuilding(building) {
    if (buildingGeometry.has(building)) return buildingGeometry.get(building);
    const ring = building.ring;
    const centerNorth = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
    const height = clamp(Number(building.height) || 0, 0, 100);
    const order = area(ring) >= 0 ? 1 : -1;
    const sides = ring.map((a, side) => {
      const next = (side + 1) % ring.length;
      const b = ring[next];
      return {next, middle: midpoint(a, b), nx: (b[1] - a[1]) * order, ny: (a[0] - b[0]) * order};
    });
    const pagoda = building.shape === "pagoda" ? pagodaProfile(building) : null;
    const geometry = {ring, centerNorth, height, order, sides, pagoda};
    buildingGeometry.set(building, geometry);
    return geometry;
  }

  function pagodaProfile({ring: footprint, height: rawHeight, tiers: rawTiers}) {
    const ring = footprint.slice();
    if (distance(ring[0], ring[ring.length - 1]) < 0.015) ring.pop();
    const center = ring.reduce(([x, y], [a, b]) => [x + a / ring.length, y + b / ring.length], [0, 0]);
    const height = clamp(Number(rawHeight) || 37, 12, 65);
    const tiers = clamp(Math.round(Number(rawTiers) || 13), 5, 16);
    const levels = [];
    function add(fraction, width, tone) {
      levels.push({height: height * fraction, tone, ring: ring.map(([x, y]) => [
        mix(center[0], x, width), mix(center[1], y, width)
      ])});
    }
    add(0, 1, "stone");
    add(0.046, 1, "stone");
    add(0.076, 0.80, "stone");
    add(0.176, 0.80, "stone");
    const step = 0.765 / tiers;
    for (let tier = 0; tier < tiers; tier++) {
      const fraction = 0.176 + tier * step;
      const width = mix(1, 0.49, tier / (tiers - 1));
      add(fraction + step * 0.48, width * 0.78, "stone");
      add(fraction + step * 0.52, width, "eave");
      add(fraction + step * 0.69, width, "rim");
      add(fraction + step, width * 0.74, "eave");
    }
    add(0.968, 0.14, "cap");
    add(1, 0.015, "cap");
    return levels;
  }

  function drawPagoda(ctx, geometry, p) {
    const heightScale = Math.min(1, p.amount * 1.6);
    const {ring, pagoda: levels, height, order} = geometry;
    const roofHeight = height * heightScale;
    const floor = ring.map((point) => p.pixel(point));
    const upperBound = ring.map((point) => p.pixel(point, roofHeight));
    if (offscreen(floor.concat(upperBound), p.width, p.height)) return;
    const clipsNear = ring.some((point) => p.isBehind(point, roofHeight));
    const shape = levels.map((level) => level.ring.map((point) => p.pixel(point, level.height * heightScale)));
    if (!clipsNear && offscreen(shape.flat(), p.width, p.height)) return;
    const colors = {
      stone: ["#8e7766", "#a38c76"], eave: ["#796450", "#927959"],
      rim: ["#665345", "#806651"], cap: ["#665345", "#8e775d"]
    };
    for (let level = 1; level < levels.length; level++) {
      const base = levels[level - 1], top = levels[level];
      const height = (top.height - base.height) * heightScale;
      for (let side = 0; side < base.ring.length; side++) {
        const next = (side + 1) % base.ring.length;
        const a = base.ring[side], b = base.ring[next];
        const [tx, ty] = top.ring[side];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const nx = dy * height * order, ny = -dx * height * order;
        const nz = (dx * (ty - a[1]) - dy * (tx - a[0])) * order;
        const dot = (p.eye[0] - a[0]) * nx + (p.eye[1] - a[1]) * ny
          + (p.eyeHeight - base.height * heightScale) * nz;
        if (dot <= 0) continue;
        const face = clipsNear ? p.projectRing([
          [...a, base.height * heightScale], [...b, base.height * heightScale],
          [...top.ring[next], top.height * heightScale], [...top.ring[side], top.height * heightScale]
        ]) : [shape[level - 1][side], shape[level - 1][next], shape[level][next], shape[level][side]];
        if (face.length < 3) continue;
        ctx.fillStyle = colors[top.tone][nx > 0 ? 1 : 0];
        path(ctx, face);
        ctx.fill();
      }
    }
  }

  function path(ctx, points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.closePath();
  }

  function offscreen(points, width, height) {
    return points.every(([x]) => x < -3) || points.every(([x]) => x > width + 3)
      || points.every(([, y]) => y < -3) || points.every(([, y]) => y > height + 3);
  }

  function drawBuildings(ctx, buildings, p, colors) {
    if (!p.tilt) {
      ctx.fillStyle = colors.building;
      ctx.strokeStyle = colors.buildingLine;
      ctx.lineWidth = 0.55;
      for (const {ring} of buildings) {
        if (ring.length < 3) continue;
        const floor = ring.map((point) => p.pixel(point));
        if (offscreen(floor, p.width, p.height)) continue;
        path(ctx, floor);
        ctx.fill();
        ctx.stroke();
      }
      return;
    }

    // Painter order lets nearby façades and roofs cover the ones behind them.
    if (!depthSortedBuildings.has(buildings)) {
      const ordered = buildings.filter(({ring}) => ring.length >= 3).map(describeBuilding)
        .sort((a, b) => b.centerNorth - a.centerNorth);
      depthSortedBuildings.set(buildings, ordered);
    }
    const backToFront = depthSortedBuildings.get(buildings);
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.65;
    ctx.strokeStyle = colors.buildingLine;
    const heightScale = Math.min(1, p.amount * 1.6);
    for (const geometry of backToFront) {
      if (geometry.pagoda) {
        drawPagoda(ctx, geometry, p);
        continue;
      }
      const {ring, sides} = geometry;
      const height = geometry.height * heightScale;
      const clipsNear = ring.some((point) => p.isBehind(point, height));
      const floor = ring.map((point) => p.pixel(point));
      const roof = clipsNear ? p.projectRing(ring, height) : ring.map((point) => p.pixel(point, height));
      const visibleFloor = clipsNear ? p.projectRing(ring) : floor;
      if (offscreen(visibleFloor.concat(roof), p.width, p.height)) continue;
      for (let i = 0; i < sides.length; i++) {
        const {next, middle, nx, ny} = sides[i];
        if ((p.eye[0] - middle[0]) * nx + (p.eye[1] - middle[1]) * ny <= 0) continue;
        const face = clipsNear
          ? p.projectRing([ring[i], ring[next], [...ring[next], height], [...ring[i], height]])
          : [floor[i], floor[next], roof[next], roof[i]];
        if (face.length < 3) continue;
        ctx.fillStyle = nx > 0 ? "#a5b2a9" : "#929f98";
        path(ctx, face);
        ctx.fill();
        ctx.stroke();
      }
      if (roof.length < 3) continue;
      path(ctx, roof);
      ctx.fillStyle = colors.buildingRoof || colors.building;
      ctx.fill();
      ctx.stroke();
    }
  }

  function attach(canvas, {pan, zoom, tap}) {
    const pointers = new Map();
    const doubleTapTime = 280;
    let pendingTap = null;
    let tapTimer = 0;

    function point(event) {
      const rect = canvas.getBoundingClientRect();
      return [event.clientX - rect.left, event.clientY - rect.top];
    }

    function clearTap() {
      clearTimeout(tapTimer);
      tapTimer = 0;
      pendingTap = null;
    }

    function queueTouchTap(pixel) {
      if (pendingTap && distance(pendingTap, pixel) < 30) {
        clearTap();
        zoom(1.65, pixel, "double-tap");
        return;
      }
      const earlier = pendingTap;
      clearTap();
      if (earlier) tap(earlier);
      pendingTap = pixel;
      tapTimer = setTimeout(() => {
        const selected = pendingTap;
        clearTap();
        if (selected) tap(selected);
      }, doubleTapTime);
    }

    function pinch() {
      const [a, b] = Array.from(pointers.values()).filter(({type}) => type === "touch");
      if (!b) return null;
      return {point: midpoint(a.pixel, b.pixel), spread: distance(a.pixel, b.pixel)};
    }

    function down(event) {
      if (event.button !== 0) return;
      const pixel = point(event);
      pointers.set(event.pointerId, {
        pixel, initial: pixel, type: event.pointerType, moved: false, shared: false
      });
      canvas.setPointerCapture(event.pointerId);
      if (pinch()) {
        clearTap();
        for (const pointer of pointers.values()) pointer.shared = true;
      }
    }

    function move(event) {
      const pointer = pointers.get(event.pointerId);
      if (!pointer) return;
      const beforePinch = pinch();
      const previous = pointer.pixel;
      pointer.pixel = point(event);
      const afterPinch = pinch();
      if (beforePinch && afterPinch) {
        if (distance(beforePinch.point, afterPinch.point) > 0.05) {
          pan(beforePinch.point, afterPinch.point);
        }
        if (beforePinch.spread > 3 && afterPinch.spread > 3) {
          const factor = afterPinch.spread / beforePinch.spread;
          if (Math.abs(factor - 1) > 0.0005) zoom(factor, afterPinch.point, "pinch");
        }
        return;
      }
      if (!pointer.moved && distance(pointer.initial, pointer.pixel) < 5) return;
      const origin = pointer.moved ? previous : pointer.initial;
      pointer.moved = true;
      clearTap();
      pan(origin, pointer.pixel);
    }

    function up(event) {
      const pointer = pointers.get(event.pointerId);
      if (!pointer) return;
      pointers.delete(event.pointerId);
      if (pointer.moved || pointer.shared) return;
      const pixel = point(event);
      if (pointer.type === "touch") queueTouchTap(pixel);
      else tap(pixel);
    }

    function cancel(event) {
      if (pointers.delete(event.pointerId)) clearTap();
    }

    function wheel(event) {
      event.preventDefault();
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      zoom(Math.exp(clamp(-event.deltaY * units * 0.0015, -0.5, 0.5)), point(event), "wheel");
    }

    const handlers = {pointerdown: down, pointermove: move, pointerup: up,
      pointercancel: cancel, lostpointercapture: cancel, wheel};
    for (const [type, handler] of Object.entries(handlers)) {
      canvas.addEventListener(type, handler, type === "wheel" ? {passive: false} : false);
    }
    return function destroy() {
      clearTap();
      pointers.clear();
      for (const [type, handler] of Object.entries(handlers)) canvas.removeEventListener(type, handler);
    };
  }

  function fly(camera, {point, onFrame, onDone}) {
    const initial = {x: camera.x, y: camera.y, zoom: camera.zoom, tilt: camera.tilt || 0};
    const target = {
      x: point[0], y: point[1], zoom: Math.max(streetZoom * 1.15, camera.zoom * 1.3), tilt: 1
    };
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      // Keep completion asynchronous so the caller can store the cancel function first.
      const frame = requestAnimationFrame(() => {
        Object.assign(camera, target);
        onFrame();
        onDone(point);
      });
      return () => cancelAnimationFrame(frame);
    }
    let start;
    let frame = requestAnimationFrame(animate);
    function animate(now) {
      start ??= now;
      const progress = clamp((now - start) / 570, 0, 1);
      const ease = smoothstep(progress);
      camera.x = mix(initial.x, target.x, ease);
      camera.y = mix(initial.y, target.y, ease);
      camera.zoom = initial.zoom * (target.zoom / initial.zoom) ** ease;
      camera.tilt = mix(initial.tilt, target.tilt, ease);
      onFrame();
      if (progress < 1) frame = requestAnimationFrame(animate);
      else onDone(point);
    }
    return () => cancelAnimationFrame(frame);
  }

  window.YanyuanAtlas = {projection, drawBuildings, pagodaProfile, attach, fly, tiltForZoom, streetZoom};
})();
