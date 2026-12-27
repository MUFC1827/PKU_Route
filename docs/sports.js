(function (root) {
  "use strict";

  const surfaces = {
    stadium: ["#c6c4b6", "#aaa998"],
    track: ["#b9887e", "#a2746a"],
    soccer: ["#a9be8f", "#8ca475"],
    basketball: ["#a9bdb0", "#8eaa98"],
    volleyball: ["#c6af92", "#ac9578"],
    tennis: ["#98afa7", "#819b91"],
    badminton: ["#b2c1a4", "#95a589"],
    multi: ["#b7c3a8", "#9ca98f"],
    fitness: ["#ccc2a6", "#b5aa91"]
  };
  const priority = { stadium: 0, track: 1, multi: 2, soccer: 3 };
  const cached = new WeakMap();

  function frame(points, ux, uy) {
    const origin = points[0];
    const u = [ux, uy];
    const v = [-uy, ux];
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const [x, y] of points) {
      const dx = x - origin[0];
      const dy = y - origin[1];
      const along = dx * u[0] + dy * u[1];
      const across = dx * v[0] + dy * v[1];
      minU = Math.min(minU, along);
      minV = Math.min(minV, across);
      maxU = Math.max(maxU, along);
      maxV = Math.max(maxV, across);
    }
    return { origin, u, v, minU, minV, length: maxU - minU, width: maxV - minV };
  }

  function geometry(venue) {
    if (cached.has(venue)) return cached.get(venue);
    if (!Array.isArray(venue.ring) || venue.ring.length < 3) return null;
    const ring = venue.ring;
    let dx = 0;
    let dy = 0;
    let longest = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const [ax, ay] = ring[i];
      const [bx, by] = ring[(i + 1) % ring.length];
      const size = (bx - ax) ** 2 + (by - ay) ** 2;
      if (size > longest) {
        dx = bx - ax;
        dy = by - ay;
        longest = size;
      }
    }
    if (!longest) return null;
    const length = Math.sqrt(longest);
    let box = frame(ring, dx / length, dy / length);
    if (box.width > box.length) box = frame(ring, box.v[0], box.v[1]);
    if (box.width < .1 || box.length < .1) return null;
    const positioned = { ring, box };
    cached.set(venue, positioned);
    return positioned;
  }

  function addRing(ctx, ring) {
    ctx.moveTo(...ring[0]);
    for (let i = 1; i < ring.length; i += 1) ctx.lineTo(...ring[i]);
    ctx.closePath();
  }

  function worldPoint(box, x, y) {
    const a = box.minU + x * box.length;
    const b = box.minV + y * box.width;
    return [
      box.origin[0] + box.u[0] * a + box.v[0] * b,
      box.origin[1] + box.u[1] * a + box.v[1] * b
    ];
  }

  function drawing(ctx, p, box) {
    const project = (x, y) => p.pixel(worldPoint(box, x, y));
    function line(x, y, endX, endY) {
      ctx.moveTo(...project(x, y));
      ctx.lineTo(...project(endX, endY));
    }
    function rectangle(x, y, right, bottom) {
      addRing(ctx, [project(x, y), project(right, y), project(right, bottom), project(x, bottom)]);
    }
    function arc(x, y, radius, start = 0, end = Math.PI * 2) {
      const rx = radius * box.width / box.length;
      for (let i = 0; i <= 24; i += 1) {
        const angle = start + (end - start) * i / 24;
        const point = project(x + Math.cos(angle) * rx, y + Math.sin(angle) * radius);
        if (i === 0) ctx.moveTo(...point);
        else ctx.lineTo(...point);
      }
    }
    return { line, rectangle, arc };
  }

  function courtLines(ctx, p, box, kind) {
    const { line, rectangle, arc } = drawing(ctx, p, box);
    ctx.beginPath();
    rectangle(.05, .08, .95, .92);
    switch (kind) {
      case "basketball": {
        line(.5, .08, .5, .92);
        arc(.5, .5, .117);
        rectangle(.05, .356, .225, .644);
        rectangle(.775, .356, .95, .644);
        arc(.225, .5, .117, -Math.PI / 2, Math.PI / 2);
        arc(.775, .5, .117, Math.PI / 2, Math.PI * 1.5);
        if (box.length > box.width * 1.4) {
          arc(.10, .5, .365, -Math.PI / 2, Math.PI / 2);
          arc(.90, .5, .365, Math.PI / 2, Math.PI * 1.5);
        }
        break;
      }
      case "volleyball":
        line(.5, .08, .5, .92);
        line(.35, .08, .35, .92);
        line(.65, .08, .65, .92);
        break;
      case "tennis":
        line(.5, .08, .5, .92);
        line(.05, .196, .95, .196);
        line(.05, .804, .95, .804);
        line(.258, .196, .258, .804);
        line(.742, .196, .742, .804);
        line(.258, .5, .742, .5);
        break;
      case "badminton":
        line(.5, .08, .5, .92);
        line(.373, .08, .373, .92);
        line(.627, .08, .627, .92);
        line(.101, .08, .101, .92);
        line(.899, .08, .899, .92);
        line(.05, .143, .95, .143);
        line(.05, .857, .95, .857);
        line(.05, .5, .373, .5);
        line(.627, .5, .95, .5);
        break;
      case "soccer":
        line(.5, .08, .5, .92);
        arc(.5, .5, .133);
        rectangle(.05, .225, .188, .775);
        rectangle(.812, .225, .95, .775);
        rectangle(.05, .365, .10, .635);
        rectangle(.90, .365, .95, .635);
        break;
    }
    ctx.stroke();
  }

  function trackLines(ctx, p, ring, box, detailed) {
    const center = worldPoint(box, .5, .5);
    const laneBand = Math.min(box.width * .19, 12);
    function inset(amount) {
      const scaleU = 1 - 2 * amount / box.length;
      const scaleV = 1 - 2 * amount / box.width;
      return ring.map(([x, y]) => {
        const dx = x - center[0];
        const dy = y - center[1];
        const u = (dx * box.u[0] + dy * box.u[1]) * scaleU;
        const v = (dx * box.v[0] + dy * box.v[1]) * scaleV;
        return p.pixel([center[0] + box.u[0] * u + box.v[0] * v, center[1] + box.u[1] * u + box.v[1] * v]);
      });
    }
    ctx.beginPath();
    addRing(ctx, inset(laneBand));
    ctx.fillStyle = surfaces.soccer[0];
    ctx.fill();
    if (!detailed) return;
    ctx.beginPath();
    for (let i = 1; i <= 5; i += 1) addRing(ctx, inset(i / 5 * laneBand));
    ctx.stroke();
  }

  function draw(ctx, venues, p, { detailed = true } = {}) {
    if (!Array.isArray(venues) || !venues.length) return;
    const ordered = venues.slice().sort((a, b) => (priority[a.kind] ?? 3) - (priority[b.kind] ?? 3));
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    for (const venue of ordered) {
      const position = geometry(venue);
      if (!position) continue;
      const { ring, box } = position;
      const projected = p.projectRing ? p.projectRing(ring) : ring.map(point => p.pixel(point));
      if (projected.length < 3) continue;
      const [paint, edge] = surfaces[venue.kind] ?? surfaces.multi;
      const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => worldPoint(box, x, y));
      const clipped = p.isBehind && (ring.some(point => p.isBehind(point)) || corners.some(point => p.isBehind(point)));
      ctx.beginPath();
      addRing(ctx, projected);
      ctx.fillStyle = paint;
      ctx.fill();
      if (clipped) continue;
      const a = p.pixel(corners[0]);
      const b = p.pixel(corners[3]);
      const showLines = detailed && Math.hypot(a[0] - b[0], a[1] - b[1]) >= 14;
      ctx.strokeStyle = edge;
      ctx.lineWidth = showLines ? 1 : .65;
      ctx.stroke();
      if (venue.kind !== "track" && (!showLines || venue.kind === "stadium" || venue.kind === "fitness")) continue;
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = "#f6f2e6";
      ctx.lineWidth = .8;
      if (venue.kind === "track") trackLines(ctx, p, ring, box, showLines);
      else courtLines(ctx, p, box, venue.kind);
      ctx.restore();
    }
    ctx.restore();
  }

  root.YanyuanSports = { draw };
})(window);
