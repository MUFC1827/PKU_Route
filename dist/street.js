(function () {
  "use strict";

  const cameraHeight = 1.68;
  const defaultPitch = -0.09;
  const regionSize = 144;
  const visibleDistance = 680;
  const sky = [0.75, 0.85, 0.89];
  const colors = {
    outside: [0.70, 0.74, 0.70],
    town: [0.72, 0.73, 0.67],
    campus: [0.66, 0.74, 0.59],
    park: [0.60, 0.69, 0.53],
    water: [0.37, 0.59, 0.64],
    street: [0.40, 0.44, 0.43],
    streetEdge: [0.56, 0.60, 0.51],
    footway: [0.68, 0.65, 0.56],
    footwayEdge: [0.74, 0.72, 0.63],
    cycleway: [0.54, 0.58, 0.55],
    stairTread: [0.56, 0.52, 0.44],
    route: [0.06, 0.63, 0.40],
    routeEdge: [0.82, 0.99, 0.89],
    marker: [0.96, 0.77, 0.31]
  };

  const wallColors = [
    [0.67, 0.53, 0.43],
    [0.68, 0.52, 0.46],
    [0.75, 0.69, 0.58],
    [0.61, 0.64, 0.59],
    [0.76, 0.73, 0.64]
  ];

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const shade = (color, factor) => color.map((channel) => clamp(channel * factor, 0, 1));
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const mixPoint = (a, b, ratio) => [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio];
  const angle = (a, b) => Math.atan2(b[0] - a[0], b[1] - a[1]);

  function cleanedRing(points) {
    const ring = [];
    for (const point of points || []) {
      if (point && Number.isFinite(point[0]) && Number.isFinite(point[1])
        && (!ring.length || distance(ring[ring.length - 1], point) > 0.015)) {
        ring.push(point);
      }
    }
    if (ring.length > 1 && distance(ring[0], ring[ring.length - 1]) <= 0.015) ring.pop();
    return ring;
  }

  function signedArea(ring) {
    return ring.reduce((area, point, i) => {
      const next = ring[(i + 1) % ring.length];
      return area + point[0] * next[1] - next[0] * point[1];
    }, 0) / 2;
  }

  function triangulate(ring) {
    let indices = ring.map((_, index) => index);
    if (signedArea(ring) < 0) indices.reverse();
    const triangles = [];
    for (let cursor = 0; indices.length > 3;) {
      let foundEar = false;
      for (let offset = 0; offset < indices.length; offset++) {
        const i = (cursor + offset) % indices.length;
        const first = indices[(i + indices.length - 1) % indices.length];
        const last = indices[(i + 1) % indices.length];
        const a = ring[first];
        const b = ring[indices[i]];
        const c = ring[last];
        const area = cross(a, b, c);
        if (Math.abs(area) < 0.005) {
          indices.splice(i, 1);
          cursor = i;
          foundEar = true;
          break;
        }
        if (area < 0) continue;
        const containsPoint = indices.some((index) => {
          if (index === first || index === indices[i] || index === last) return false;
          const point = ring[index];
          return cross(a, b, point) >= -0.0001 && cross(b, c, point) >= -0.0001
            && cross(c, a, point) >= -0.0001;
        });
        if (containsPoint) continue;
        triangles.push([a, b, c]);
        indices.splice(i, 1);
        cursor = i;
        foundEar = true;
        break;
      }
      if (!foundEar) return triangles;
    }
    if (indices.length === 3) triangles.push(indices.map((index) => ring[index]));
    return triangles;
  }

  function vertex(mesh, point, elevation, color) {
    mesh.push(point[0], elevation, -point[1], color[0], color[1], color[2]);
  }

  function polygon(mesh, ring, elevation, color) {
    for (const triangle of triangulate(ring)) {
      for (const point of triangle) vertex(mesh, point, elevation, color);
    }
  }

  function wall(mesh, a, b, low, high, color) {
    vertex(mesh, a, low, color);
    vertex(mesh, b, low, color);
    vertex(mesh, b, high, color);
    vertex(mesh, a, low, color);
    vertex(mesh, b, high, color);
    vertex(mesh, a, high, color);
  }

  function ribbon(mesh, a, b, width, elevation, color) {
    const length = distance(a, b);
    if (length < 0.025) return;
    const dx = (b[1] - a[1]) / length * width / 2;
    const dy = (a[0] - b[0]) / length * width / 2;
    const leftA = [a[0] + dx, a[1] + dy];
    const rightA = [a[0] - dx, a[1] - dy];
    const leftB = [b[0] + dx, b[1] + dy];
    const rightB = [b[0] - dx, b[1] - dy];
    for (const point of [leftA, rightA, leftB, rightA, rightB, leftB]) {
      vertex(mesh, point, elevation, color);
    }
  }

  function circle(center, radius, sides = 10) {
    return Array.from({length: sides}, (_, i) => {
      const theta = i * 2 * Math.PI / sides;
      return [center[0] + radius * Math.cos(theta), center[1] + radius * Math.sin(theta)];
    });
  }

  function stairTreads(mesh, a, b, width) {
    const length = distance(a, b);
    if (length < 0.28) return;
    const dx = (b[1] - a[1]) / length * width * 0.46;
    const dy = (a[0] - b[0]) / length * width * 0.46;
    for (let offset = 0.33; offset < length - 0.15; offset += 0.47) {
      const [x, y] = mixPoint(a, b, offset / length);
      ribbon(mesh, [x - dx, y - dy], [x + dx, y + dy], 0.082, 0.016, colors.stairTread);
    }
  }

  function pagodaMesh(mesh, levels) {
    const palette = {
      stone: [0.60, 0.51, 0.43], rim: [0.41, 0.34, 0.29],
      eave: [0.51, 0.43, 0.34], cap: [0.48, 0.39, 0.31]
    };
    for (let level = 1; level < levels.length; level++) {
      const base = levels[level - 1], top = levels[level];
      for (let i = 0; i < base.ring.length; i++) {
        const next = (i + 1) % base.ring.length;
        const color = shade(palette[top.tone], 0.90 + 0.16 * Math.cos(i * 2 * Math.PI / base.ring.length));
        vertex(mesh, base.ring[i], base.height, color);
        vertex(mesh, base.ring[next], base.height, color);
        vertex(mesh, top.ring[i], top.height, color);
        vertex(mesh, base.ring[next], base.height, color);
        vertex(mesh, top.ring[next], top.height, color);
        vertex(mesh, top.ring[i], top.height, color);
      }
    }
    const top = levels[levels.length - 1];
    polygon(mesh, top.ring, top.height, palette.cap);
  }

  function buildingMesh(mesh, building, index, windowsOnly = false) {
    if (building.shape === "pagoda" && window.YanyuanAtlas?.pagodaProfile) {
      if (!windowsOnly) pagodaMesh(mesh, window.YanyuanAtlas.pagodaProfile(building));
      return;
    }
    const ring = cleanedRing(building.ring);
    if (ring.length < 3) return;
    const height = clamp(Number(building.height) || 9, 3, 90);
    const orientation = signedArea(ring) >= 0 ? 1 : -1;
    const brick = wallColors[index % wallColors.length];
    const roof = shade(brick, index % 4 ? 0.88 : 0.72);
    if (!windowsOnly) polygon(mesh, ring, height, roof);
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const length = distance(a, b);
      if (length < 0.025) continue;
      const nx = (b[1] - a[1]) * orientation / length;
      const ny = (a[0] - b[0]) * orientation / length;
      if (!windowsOnly) {
        const face = shade(brick, 0.91 + 0.15 * (nx * 0.53 + ny * 0.85));
        wall(mesh, a, b, 0.01, height, face);
        wall(mesh, a, b, height - 0.31, height + 0.08, roof);
        continue;
      }
      if (length < 5.1 || height < 4.8) continue;
      const rowCount = Math.min(10, Math.max(1, Math.floor((height - 1.2) / 3.05)));
      const columnCount = Math.min(34, Math.floor(length / 2.7));
      const bayWidth = length / columnCount;
      const glass = shade([0.38, 0.49, 0.50], 0.91 + 0.13 * ny);
      for (let column = 0; column < columnCount; column++) {
        const middle = (column + 0.5) * bayWidth;
        const half = Math.min(0.72, bayWidth * 0.25);
        const first = mixPoint(a, b, (middle - half) / length);
        const second = mixPoint(a, b, (middle + half) / length);
        for (const point of [first, second]) {
          point[0] += 0.035 * nx;
          point[1] += 0.035 * ny;
        }
        for (let row = 0; row < rowCount; row++) {
          const bottom = 1.16 + row * 2.95;
          wall(mesh, first, second, bottom, bottom + 1.34, glass);
        }
      }
    }
  }

  function nodeCoordinates(rows) {
    const coordinates = new Map();
    rows.forEach(([id, x, y], index) => {
      const point = [x, y];
      coordinates.set(index, point);
      coordinates.set(String(id), point);
    });
    return coordinates;
  }

  function treeMesh(mesh, point, scale, index) {
    const trunk = circle(point, 0.14 * scale, 6);
    for (let side = 0; side < trunk.length; side++) {
      wall(mesh, trunk[side], trunk[(side + 1) % trunk.length], 0, 3.05 * scale, [0.38, 0.34, 0.27]);
    }
    const skirt = circle(point, 1.6 * scale, 8);
    const crown = circle(point, 2.18 * scale, 8);
    const top = [point[0] + 0.19 * scale, point[1] - 0.15 * scale];
    const green = index % 3 === 0 ? [0.37, 0.53, 0.36] : [0.39, 0.55, 0.32];
    for (let side = 0; side < crown.length; side++) {
      const next = (side + 1) % crown.length;
      const color = shade(green, [1.04, 1.10, 1.04, 0.95, 0.84, 0.80, 0.85, 0.96][side]);
      vertex(mesh, skirt[side], 2.42 * scale, color);
      vertex(mesh, crown[side], 3.75 * scale, color);
      vertex(mesh, crown[next], 3.75 * scale, color);
      vertex(mesh, skirt[side], 2.42 * scale, color);
      vertex(mesh, crown[next], 3.75 * scale, color);
      vertex(mesh, skirt[next], 2.42 * scale, color);
      vertex(mesh, crown[side], 3.75 * scale, color);
      vertex(mesh, crown[next], 3.75 * scale, color);
      vertex(mesh, top, 6.3 * scale, shade(color, 1.09));
    }
  }

  function packScene(ground, regionMeshes) {
    const terrainCount = ground.length / 6;
    const floatCount = regionMeshes.reduce((sum, mesh) => sum + mesh.length, ground.length);
    const vertices = new Float32Array(floatCount);
    vertices.set(ground);
    let cursor = ground.length;
    const regions = [];
    for (const mesh of regionMeshes) {
      if (!mesh.length) continue;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < mesh.length; i += 6) {
        minX = Math.min(minX, mesh[i]);
        maxX = Math.max(maxX, mesh[i]);
        minY = Math.min(minY, mesh[i + 1]);
        maxY = Math.max(maxY, mesh[i + 1]);
        minZ = Math.min(minZ, mesh[i + 2]);
        maxZ = Math.max(maxZ, mesh[i + 2]);
      }
      regions.push({
        first: cursor / 6, count: mesh.length / 6,
        x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2,
        radius: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2
      });
      vertices.set(mesh, cursor);
      cursor += mesh.length;
    }
    return {vertices, terrainCount, regions};
  }

  function buildScene(data, facades) {
    const ground = [];
    const regionMeshes = new Map();
    function regionFor(x, y) {
      const column = Math.floor(x / regionSize);
      const row = Math.floor(y / regionSize);
      const key = column + "," + row;
      if (!regionMeshes.has(key)) regionMeshes.set(key, {column, row, mesh: []});
      return regionMeshes.get(key).mesh;
    }
    const nodes = nodeCoordinates(data.nodes || []);
    const boundary = cleanedRing(data.boundary);
    const reference = boundary[0] || nodes.values().next().value || [0, 0];
    const [x, y] = reference;
    const extent = 6500;
    polygon(ground, [
      [x - extent, y - extent], [x + extent, y - extent],
      [x + extent, y + extent], [x - extent, y + extent]
    ], -0.11, colors.outside);
    const hasDisplayFilter = Array.isArray(data.mapEdges);
    if (!hasDisplayFilter) polygon(ground, cleanedRing(data.coverage), -0.091, colors.town);
    polygon(ground, boundary, -0.073, colors.campus);
    if (hasDisplayFilter) {
      for (const area of data.areas || []) {
        if (area.id !== "main-campus") polygon(ground, cleanedRing(area.ring), -0.073, colors.campus);
      }
    }
    for (const park of data.parks || []) {
      polygon(ground, cleanedRing(park.ring || park), -0.053, colors.park);
    }
    const courtColors = {
      soccer: [0.49, 0.63, 0.46], football: [0.49, 0.63, 0.46],
      basketball: [0.66, 0.52, 0.47], tennis: [0.47, 0.61, 0.59],
      running: [0.64, 0.50, 0.46], track: [0.64, 0.50, 0.46]
    };
    for (const field of data.sports || []) {
      const kind = field.kind?.split(";")[0];
      polygon(ground, cleanedRing(field.ring), -0.043, courtColors[kind] || [0.55, 0.65, 0.50]);
    }
    const water = (data.water || []).map((feature) => cleanedRing(feature.ring || feature));
    for (const ring of water) {
      polygon(ground, ring, -0.034, colors.water);
    }
    for (const island of data.waterHoles || []) {
      polygon(ground, cleanedRing(island.ring || island), -0.027, colors.campus);
    }

    const junctions = new Map();
    const wideRoads = new Set(["service", "residential", "unclassified", "living_street"]);
    const mainRoads = new Set(["motorway", "trunk", "primary", "secondary", "tertiary"]);
    const edges = data.edges || [];
    const displayedEdges = hasDisplayFilter ? data.mapEdges.map((index) => edges[index]).filter(Boolean) : edges;
    for (const [aId, bId, , , , highway] of displayedEdges) {
      const a = nodes.get(aId);
      const b = nodes.get(bId);
      if (!a || !b) continue;
      const mesh = regionFor((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      const major = mainRoads.has((highway || "").replace(/_link$/, ""));
      const street = major || wideRoads.has(highway);
      const bike = highway === "cycleway";
      const width = major ? 8.2 : street ? 5.4 : highway === "pedestrian" ? 3.4 : bike ? 2.8 : 2.15;
      const surface = street ? colors.street : bike ? colors.cycleway : colors.footway;
      const border = street ? colors.streetEdge : colors.footwayEdge;
      const elevation = street ? 0.025 : 0.012;
      ribbon(mesh, a, b, width + 0.38, elevation - 0.004, border);
      ribbon(mesh, a, b, width, elevation, surface);
      if (highway === "steps") stairTreads(mesh, a, b, width);
      for (const id of [aId, bId]) {
        if (!junctions.has(id) || junctions.get(id).width < width) {
          junctions.set(id, {width, elevation, surface, border});
        }
      }
    }
    for (const [id, junction] of junctions) {
      const point = nodes.get(id);
      const mesh = regionFor(point[0], point[1]);
      polygon(mesh, circle(point, junction.width / 2 + 0.19, 6), junction.elevation - 0.004, junction.border);
      polygon(mesh, circle(point, junction.width / 2, 6), junction.elevation, junction.surface);
    }
    for (const {building, index, center} of facades) {
      buildingMesh(regionFor(center[0], center[1]), building, index);
    }
    (data.trees || []).forEach(({x, y, height}, index) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const scale = Number.isFinite(height) && height > 0
        ? clamp(height / 6.3, 0.35, 4) : 0.84 + (index % 7) * 0.045;
      treeMesh(regionFor(x, y), [x, y], scale, index);
    });
    // Pack adjacent tiles contiguously so rows of visible tiles need fewer draw calls.
    const ordered = Array.from(regionMeshes.values()).sort((a, b) => a.row - b.row || a.column - b.column);
    return packScene(ground, ordered.map(({mesh}) => mesh));
  }

  function buildRoute(points) {
    const mesh = [];
    for (let i = 0; i < points.length; i++) {
      const point = points[i];
      polygon(mesh, circle(point, 0.77, 8), 0.038, colors.routeEdge);
      polygon(mesh, circle(point, 0.57, 8), 0.047, colors.route);
      if (i === 0) continue;
      ribbon(mesh, points[i - 1], point, 1.54, 0.038, colors.routeEdge);
      ribbon(mesh, points[i - 1], point, 1.14, 0.047, colors.route);
    }
    if (points.length) {
      const destination = points[points.length - 1];
      const base = circle(destination, 0.82);
      const post = circle(destination, 0.10, 6);
      polygon(mesh, base, 0.055, colors.marker);
      for (let i = 0; i < post.length; i++) {
        wall(mesh, post[i], post[(i + 1) % post.length], 0.05, 2.55, colors.marker);
      }
      const topLeft = [destination[0] - 0.39, destination[1] - 0.13];
      const topRight = [destination[0] + 0.39, destination[1] + 0.13];
      wall(mesh, topLeft, topRight, 2.21, 2.62, colors.marker);
    }
    return mesh;
  }

  function makeShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    const error = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(error || "WebGL shader compilation failed");
  }

  function makeProgram(gl) {
    const vertexShader = makeShader(gl, gl.VERTEX_SHADER, `
      attribute vec3 aPosition;
      attribute vec3 aColor;
      uniform vec3 uCamera;
      uniform vec3 uRight;
      uniform vec3 uUp;
      uniform vec3 uForward;
      uniform vec2 uScale;
      varying mediump vec3 vColor;
      varying mediump float vDepth;

      void main() {
        vec3 relative = aPosition - uCamera;
        float depth = dot(relative, uForward);
        gl_Position = vec4(dot(relative, uRight) * uScale.x,
          dot(relative, uUp) * uScale.y, depth * 1.000046 - 0.2400055, depth);
        vColor = aColor;
        vDepth = depth;
      }
    `);
    const fragmentShader = makeShader(gl, gl.FRAGMENT_SHADER, `
      precision mediump float;
      uniform vec3 uSky;
      varying mediump vec3 vColor;
      varying mediump float vDepth;

      void main() {
        float mist = smoothstep(35.0, 615.0, vDepth);
        gl_FragColor = vec4(mix(vColor, uSky, mist), 1.0);
      }
    `);
    const program = gl.createProgram();
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(error || "WebGL program linking failed");
  }

  function unavailable() {
    const noop = () => {};
    return {
      available: false, setRoute: noop, play: noop, pause: noop, seek: noop, look: noop,
      resetLook: noop, setPose: noop, setSpeed: noop, resize: noop, destroy: noop
    };
  }

  function startPose(data) {
    const nodes = data.nodes || [];
    if (!nodes.length) return {point: [0, 0], yaw: 0};
    const border = cleanedRing(data.boundary);
    const shape = border.length ? border : nodes.map(([, x, y]) => [x, y]);
    const middle = shape.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1]], [0, 0])
      .map((coordinate) => coordinate / shape.length);
    const pointIndex = nodes.reduce((nearest, candidate, index) => (
      distance(candidate.slice(1, 3), middle) < distance(nodes[nearest].slice(1, 3), middle)
        ? index : nearest
    ), 0);
    const byId = nodeCoordinates(nodes);
    const point = byId.get(pointIndex);
    const edges = (data.edges || []).filter(([a, b]) => byId.get(a) === point || byId.get(b) === point);
    const edge = edges.reduce((longest, candidate) => !longest || candidate[2] > longest[2]
      ? candidate : longest, null);
    if (!edge) return {point, yaw: 0};
    const next = byId.get(byId.get(edge[0]) === point ? edge[1] : edge[0]);
    return {point, yaw: next ? angle(point, next) : 0};
  }

  function create(canvas, data, onUpdate) {
    const gl = canvas.getContext("webgl", {alpha: false, antialias: true, depth: true});
    if (!gl) return unavailable();
    let program;
    try {
      program = makeProgram(gl);
    } catch (error) {
      console.warn("Campus street preview unavailable", error);
      return unavailable();
    }
    const sceneBuffer = gl.createBuffer();
    const windowBuffer = gl.createBuffer();
    const routeBuffer = gl.createBuffer();
    const facades = (data.buildings || []).map((building, index) => {
      const ring = building.ring;
      const center = ring.reduce(([x, y], [a, b]) => [x + a / ring.length, y + b / ring.length], [0, 0]);
      return {building, index, center};
    });
    const {vertices, terrainCount, regions} = buildScene(data, facades);
    gl.bindBuffer(gl.ARRAY_BUFFER, sceneBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const positionAttribute = gl.getAttribLocation(program, "aPosition");
    const colorAttribute = gl.getAttribLocation(program, "aColor");
    const uniforms = Object.fromEntries(
      ["uCamera", "uRight", "uUp", "uForward", "uScale", "uSky"]
        .map((name) => [name, gl.getUniformLocation(program, name)])
    );
    gl.clearColor(...sky, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.useProgram(program);
    gl.enableVertexAttribArray(positionAttribute);
    gl.enableVertexAttribArray(colorAttribute);
    gl.uniform3f(uniforms.uSky, ...sky);

    const initial = startPose(data);
    const keys = new Set();
    const navigationKeys = new Set(["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"]);
    let routeCount = 0;
    let windowCount = 0;
    let windowTile = "";
    let route = [];
    let lengths = [];
    let total = 0;
    let traveled = 0;
    let speed = 11;
    let camera = initial.point;
    let routeYaw = initial.yaw;
    let yawOffset = 0;
    let pitch = defaultPitch;
    let altitude = cameraHeight;
    let descent = null;
    let lens = 1;
    let playing = false;
    let following = true;
    let lastFrame = 0;
    let frameId = 0;
    let pointer = null;
    let destroyed = false;

    if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;

    function bindMesh(buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(positionAttribute, 3, gl.FLOAT, false, 24, 0);
      gl.vertexAttribPointer(colorAttribute, 3, gl.FLOAT, false, 24, 12);
    }

    function drawMesh(buffer, count) {
      if (!count) return;
      bindMesh(buffer);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }

    function drawScene(sy, cy, sp, cp, scaleX, scaleY) {
      bindMesh(sceneBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, terrainCount);
      const tanX = 1 / scaleX;
      const tanY = 1 / scaleY;
      const marginX = Math.hypot(1, tanX);
      const marginY = Math.hypot(1, tanY);
      let first = 0;
      let count = 0;
      for (const region of regions) {
        const dx = region.x - camera[0];
        const dy = region.y - altitude;
        const dz = region.z + camera[1];
        const along = dx * sy - dz * cy;
        const depth = along * cp + dy * sp;
        const radius = region.radius;
        // Each sphere encloses its actual generated mesh, including geometry
        // crossing a region's nominal bounds. Side-plane tests are conservative.
        if (depth + radius < 0.12 || depth - radius > visibleDistance) continue;
        if (Math.abs(dx * cy + dz * sy) > depth * tanX + radius * marginX) continue;
        if (Math.abs(dy * cp - along * sp) > depth * tanY + radius * marginY) continue;
        if (first + count !== region.first) {
          if (count) gl.drawArrays(gl.TRIANGLES, first, count);
          first = region.first;
          count = 0;
        }
        count += region.count;
      }
      if (count) gl.drawArrays(gl.TRIANGLES, first, count);
    }

    function visibleWindows() {
      // Roofs and façades always remain present. Detailed windows are rebuilt
      // only when the camera enters a new 96-metre tile.
      const tileSize = 96;
      const column = Math.floor(camera[0] / tileSize);
      const row = Math.floor(camera[1] / tileSize);
      const tile = column + "," + row;
      if (tile === windowTile) return;
      windowTile = tile;
      const center = [(column + 0.5) * tileSize, (row + 0.5) * tileSize];
      const windows = [];
      for (const facade of facades) {
        if (distance(facade.center, center) < 196) buildingMesh(windows, facade.building, facade.index, true);
      }
      windowCount = windows.length / 6;
      gl.bindBuffer(gl.ARRAY_BUFFER, windowBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(windows), gl.DYNAMIC_DRAW);
    }

    function draw() {
      if (destroyed || !canvas.clientWidth || !canvas.clientHeight) return;
      visibleWindows();
      const yaw = routeYaw + yawOffset;
      const sy = Math.sin(yaw);
      const cy = Math.cos(yaw);
      const sp = Math.sin(pitch);
      const cp = Math.cos(pitch);
      const scaleY = lens / Math.tan(Math.PI / 5.5);
      const scaleX = scaleY * canvas.height / canvas.width;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform3f(uniforms.uCamera, camera[0], altitude, -camera[1]);
      gl.uniform3f(uniforms.uRight, cy, 0, sy);
      gl.uniform3f(uniforms.uUp, -sy * sp, cp, cy * sp);
      gl.uniform3f(uniforms.uForward, sy * cp, sp, -cy * cp);
      gl.uniform2f(uniforms.uScale, scaleX, scaleY);
      drawScene(sy, cy, sp, cp, scaleX, scaleY);
      drawMesh(windowBuffer, windowCount);
      drawMesh(routeBuffer, routeCount);
    }

    function resize() {
      if (destroyed || !canvas.clientWidth || !canvas.clientHeight) return;
      const widthCss = canvas.clientWidth;
      const heightCss = canvas.clientHeight;
      const pixelLimit = widthCss < 640 ? 640000 : 1600000;
      const ratio = Math.min(2, window.devicePixelRatio || 1, Math.sqrt(pixelLimit / (widthCss * heightCss)));
      const width = Math.max(1, Math.round(widthCss * ratio));
      const height = Math.max(1, Math.round(heightCss * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      draw();
    }

    function emit() {
      if (typeof onUpdate !== "function") return;
      onUpdate({
        fraction: total ? traveled / total : 0, distance: traveled, total,
        playing, following, position: camera.slice()
      });
    }

    function pointAt(meters) {
      if (meters <= 0 || route.length === 1) return route[0];
      if (meters >= total) return route[route.length - 1];
      let first = 1;
      let last = lengths.length - 1;
      while (first < last) {
        const middle = (first + last) >> 1;
        if (lengths[middle] < meters) first = middle + 1;
        else last = middle;
      }
      const edge = lengths[first] - lengths[first - 1];
      return mixPoint(route[first - 1], route[first], (meters - lengths[first - 1]) / edge);
    }

    function followRoute(elapsed = 0) {
      if (!route.length) return;
      camera = pointAt(traveled);
      following = true;
      const behind = pointAt(Math.max(0, traveled - 2.0));
      const ahead = pointAt(Math.min(total, traveled + 4.0));
      if (distance(behind, ahead) <= 0.025) return;
      const desired = angle(behind, ahead);
      if (!elapsed) {
        routeYaw = desired;
        return;
      }
      const difference = desired - routeYaw;
      const turn = Math.atan2(Math.sin(difference), Math.cos(difference));
      routeYaw += turn * (1 - Math.exp(-elapsed * 11));
    }

    function scheduleFrame() {
      if (!frameId && !destroyed) frameId = requestAnimationFrame(animate);
    }

    function animate(time) {
      frameId = 0;
      if (destroyed) return;
      const elapsed = lastFrame ? clamp((time - lastFrame) / 1000, 0, 0.09) : 0;
      lastFrame = time;
      if (descent) {
        descent.elapsed += elapsed;
        const progress = clamp(descent.elapsed / 0.42, 0, 1);
        const remaining = (1 - progress) ** 2;
        altitude = cameraHeight + 16 * remaining;
        pitch = descent.pitch - 0.38 * remaining;
        if (progress >= 1) descent = null;
      }
      const forward = Number(keys.has("w") || keys.has("arrowup"))
        - Number(keys.has("s") || keys.has("arrowdown"));
      const sideways = Number(keys.has("d")) - Number(keys.has("a"));
      const turn = Number(keys.has("arrowright")) - Number(keys.has("arrowleft"));
      const cameraMoved = Boolean(forward || sideways || playing);
      yawOffset += turn * elapsed * 1.7;
      if (forward || sideways) {
        playing = false;
        following = false;
        const yaw = routeYaw + yawOffset;
        const movement = 4.2 * elapsed / Math.max(1, Math.hypot(forward, sideways));
        camera = [
          camera[0] + (forward * Math.sin(yaw) + sideways * Math.cos(yaw)) * movement,
          camera[1] + (forward * Math.cos(yaw) - sideways * Math.sin(yaw)) * movement
        ];
      } else if (playing) {
        traveled = Math.min(total, traveled + speed * elapsed);
        followRoute(elapsed);
        if (traveled >= total) playing = false;
      }
      draw();
      if (cameraMoved) emit();
      if (playing || keys.size || descent) scheduleFrame();
      else lastFrame = 0;
    }

    function setRoute(points) {
      playing = false;
      descent = null;
      altitude = cameraHeight;
      route = [];
      for (const point of points || []) {
        if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue;
        if (!route.length || distance(route[route.length - 1], point) > 0.015) {
          route.push(point.slice(0, 2));
        }
      }
      lengths = route.reduce((accumulated, point, i) => {
        accumulated.push(i ? accumulated[i - 1] + distance(route[i - 1], point) : 0);
        return accumulated;
      }, []);
      total = lengths[lengths.length - 1] || 0;
      traveled = 0;
      yawOffset = 0;
      pitch = defaultPitch;
      camera = initial.point;
      routeYaw = initial.yaw;
      following = true;
      const routeVertices = buildRoute(route);
      routeCount = routeVertices.length / 6;
      gl.bindBuffer(gl.ARRAY_BUFFER, routeBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(routeVertices), gl.DYNAMIC_DRAW);
      followRoute();
      draw();
      emit();
    }

    function setPose(point, {yaw = 0, pitch: finalPitch = defaultPitch, descend: animateDescent = true} = {}) {
      if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return;
      playing = false;
      following = false;
      camera = point.slice(0, 2);
      routeYaw = yaw;
      yawOffset = 0;
      const motion = animateDescent && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      descent = motion ? {pitch: finalPitch, elapsed: 0} : null;
      altitude = motion ? cameraHeight + 16 : cameraHeight;
      pitch = motion ? finalPitch - 0.38 : finalPitch;
      if (motion) {
        lastFrame = 0;
        scheduleFrame();
      }
      draw();
      emit();
    }

    function play() {
      if (playing || total <= 0) return;
      if (traveled >= total) traveled = 0;
      followRoute();
      playing = true;
      lastFrame = 0;
      scheduleFrame();
      emit();
    }

    function pause() {
      if (!playing) return;
      playing = false;
      emit();
    }

    function seek(fraction) {
      if (!route.length || !Number.isFinite(fraction)) return;
      traveled = total * clamp(fraction, 0, 1);
      followRoute();
      if (traveled >= total) playing = false;
      scheduleFrame();
      emit();
    }

    function look(deltaYaw, deltaPitch) {
      if (descent) {
        altitude = cameraHeight;
        pitch = descent.pitch;
        descent = null;
      }
      yawOffset += deltaYaw;
      pitch = clamp(pitch + deltaPitch, -1.33, 1.22);
      scheduleFrame();
    }

    function resetLook() {
      descent = null;
      altitude = cameraHeight;
      yawOffset = 0;
      pitch = defaultPitch;
      lens = 1;
      if (!following) {
        if (route.length) followRoute();
        else camera = initial.point;
      }
      following = true;
      draw();
      emit();
    }

    function onPointerDown(event) {
      if (event.button !== 0 || pointer) return;
      canvas.focus({preventScroll: true});
      pointer = {id: event.pointerId, x: event.clientX, y: event.clientY};
      canvas.setPointerCapture(event.pointerId);
    }

    function onPointerMove(event) {
      if (!pointer || event.pointerId !== pointer.id) return;
      look((event.clientX - pointer.x) * 0.005, (pointer.y - event.clientY) * 0.005);
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    }

    function onPointerEnd(event) {
      if (pointer && pointer.id === event.pointerId) pointer = null;
    }

    function onKeyDown(event) {
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey || event.altKey || !navigationKeys.has(key)) return;
      event.preventDefault();
      keys.add(key);
      scheduleFrame();
    }

    function onKeyUp(event) {
      keys.delete(event.key.toLowerCase());
    }

    function onBlur() {
      keys.clear();
    }

    function onWheel(event) {
      event.preventDefault();
      lens = clamp(lens * Math.exp(-event.deltaY * .0014), .65, 2.8);
      scheduleFrame();
    }

    const handlers = {
      pointerdown: onPointerDown, pointermove: onPointerMove, pointerup: onPointerEnd,
      pointercancel: onPointerEnd, lostpointercapture: onPointerEnd,
      keydown: onKeyDown, keyup: onKeyUp, blur: onBlur, wheel: onWheel
    };
    for (const [type, handler] of Object.entries(handlers)) canvas.addEventListener(type, handler);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    if (observer) observer.observe(canvas);
    else window.addEventListener("resize", resize);
    resize();

    function destroy() {
      destroyed = true;
      cancelAnimationFrame(frameId);
      for (const [type, handler] of Object.entries(handlers)) canvas.removeEventListener(type, handler);
      if (observer) observer.disconnect();
      else window.removeEventListener("resize", resize);
      gl.deleteBuffer(sceneBuffer);
      gl.deleteBuffer(windowBuffer);
      gl.deleteBuffer(routeBuffer);
      gl.deleteProgram(program);
    }

    return {
      available: true, setRoute, setPose, play, pause, seek, look, resetLook, resize, destroy,
      setSpeed: (metersPerSecond) => {
        if (Number.isFinite(metersPerSecond) && metersPerSecond > 0) speed = metersPerSecond;
      }
    };
  }

  window.YanyuanStreet = {create};
})();
