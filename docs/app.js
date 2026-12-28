(() => {
  "use strict";

  const data = window.YANYUAN;
  const router = window.YanyuanRouting;
  const atlas = window.YanyuanAtlas;
  const $ = id => document.getElementById(id);
  const canvas = $("map");
  const modeNames = { walk: "步行", bike: "骑行", car: "驾驶" };
  const algorithms = {
    dijkstra: { name: "Dijkstra", summary: "按累计代价扩展" },
    astar: { name: "A*", summary: "直线距离启发式" },
    bidirectional: { name: "双向 Dijkstra", summary: "从起点和终点双向扩展" },
    bfs: { name: "BFS", summary: "最少图边数，不保证距离最短", traversal: true },
    dfs: { name: "DFS", summary: "首条可行路线，不保证最优", traversal: true },
    alt: { name: "地标 A*（ALT）", summary: "用地标距离缩小搜索范围" }
  };
  const smallPaths = new Set(["footway", "path", "steps", "pedestrian"]);
  const colors = {
    canvas: "#efeeeb", campus: "#f1dcdf", boundary: "#88394b", grid: "#e6e3dd",
    tree: "#dce9ce", water: "#a8d0dd", waterEdge: "#8bbcc8", building: "#c9d1c9",
    buildingLine: "#b9c5ba", road: "#fffef8", roadRim: "#cbd6c7", trail: "#99aa92",
    forward: "#387c9d", reverse: "#b07b46", route: "#943c4a", ink: "#344240"
  };
  const featured = ["dorm-35", "teaching-2", "library", "gate-west", "tower", "hall", "nongyuan", "gate-south"];
  const presets = [
    ["宿舍去上课", "dorm-35", "teaching-2"], ["西门去图书馆", "gate-west", "library"],
    ["中关新园到二教", "global-village", "teaching-2"], ["承泽园到西门", "chengze", "gate-west"],
    ["畅春园到图书馆", "changchun", "library"], ["东门去博雅塔", "gate-east", "tower"]
  ];
  const placeById = new Map(data.places.map(place => [place.id, place]));
  const byRole = { start: null, end: null };
  const between = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const subsecond = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
  const homeKey = "yanyuan-route-lab.home.v1";
  const nodePoints = data.nodes.map(([, x, y]) => [x, y]);
  const mapEdges = prepareMapEdges(data.mapEdges);
  const overviewEdges = Array.isArray(data.overviewMapEdges) ? prepareMapEdges(data.overviewMapEdges) : mapEdges;
  const zones = (data.areas?.length ? data.areas : [{ id: "main-campus", ring: data.boundary }])
    .filter(item => item.ring?.length > 2)
    .map(item => ({ ...item, ring: consistentRing(item.ring), box: boundsOf(item.ring) }));
  const mainZone = zones.find(area => area.id === "main-campus" || area.scope === "main") ?? zones[0];
  const overviewRing = data.overviewBoundary?.length > 2 ? data.overviewBoundary : mainZone.ring;
  const mapScopes = {
    overview: mapScope(overviewRing, zones),
    main: mapScope(mainZone.ring, [mainZone])
  };
  const parks = (data.parks ?? []).map(ring => ({ ring, box: boundsOf(ring) }));
  const lakes = data.water.map(ring => ({ ring, box: boundsOf(ring) }));
  const waterHoles = (data.waterHoles ?? []).map(item => item.ring ?? item).map(ring => ({ ring, box: boundsOf(ring) }));
  const structures = data.buildings.map(building => ({ building, box: boundsOf(building.ring) }));
  const sports = (data.sports ?? data.venues ?? []).map(venue => ({ venue, box: boundsOf(venue.ring) }));
  const lakeLabel = data.water[0]?.reduce(([x, y], [a, b], _, ring) => [x + a / ring.length, y + b / ring.length], [0, 0]);
  const campusLabels = data.places.filter(place => place.campusScope === "main-gate" || withinCampus(place.position));
  const campusSignals = (data.signals ?? []).filter(signal => signal.withinCampus ?? withinCampus([signal.x, signal.y]));
  const outsideSignalByNode = new Map((data.signals ?? []).filter(signal => signal.withinCampus === false)
    .map(signal => [String(signal.id), signal]));
  const routeSignalCache = new WeakMap();
  const [initialX, initialY] = mapScopes.overview.center;
  const camera = { x: initialX, y: initialY, zoom: 1, tilt: 0 };
  const panels = new Map();
  const fragment = document.createDocumentFragment();
  for (const [id, spec] of Object.entries(algorithms)) {
    const card = $("comparison-card-template").content.firstElementChild.cloneNode(true);
    const heading = card.querySelector("h3");
    const surface = card.querySelector("canvas");
    heading.id = `heading-${id}`;
    heading.textContent = spec.name;
    card.setAttribute("aria-labelledby", heading.id);
    heading.title = spec.summary;
    card.querySelector(".algorithm-stats").dataset.stat = id;
    surface.dataset.panel = id;
    surface.setAttribute("aria-label", `${spec.name} 的搜索地图`);
    const fields = {};
    for (const field of ["state", "distance", "expansions", "time", "compute", "compute-row"]) {
      fields[field] = card.querySelector(`[data-${field}]`);
    }
    panels.set(id, { card, surface, fields });
    fragment.append(card);
  }
  $("comparison-grid").append(fragment);
  const baseLayers = new WeakMap();
  const fitBasemaps = new Map();
  const rendered = new WeakMap();
  const state = {
    mode: "walk", objective: "distance", algorithm: "astar", picking: "start", view: "map", filter: "all",
    computed: null, frame: 0, animation: 0, playSpeed: 1, home: null, street: null, mapMode: null, scope: "overview"
  };
  let tiltAnimation = 0;
  let stopFlight = null;
  let resizeTimer = 0;
  let pendingDraw = 0;
  let settleTimer = 0;
  let cameraInMotion = false;
  let lastReport = null;

  function boundsOf(points) {
    let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
    for (const [x, y] of points) {
      if (x < west) west = x;
      if (x > east) east = x;
      if (y < south) south = y;
      if (y > north) north = y;
    }
    return [west, south, east, north];
  }

  function overlaps(a, b) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }

  function mapScope(ring, areas) {
    const box = boundsOf(ring);
    const [west, south, east, north] = box;
    return { ring, box, areas, center: [(west + east) / 2, (south + north) / 2] };
  }

  function consistentRing(ring) {
    let twiceArea = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const [x, y] = ring[i];
      const [a, b] = ring[(i + 1) % ring.length];
      twiceArea += x * b - a * y;
    }
    return twiceArea < 0 ? ring.slice().reverse() : ring;
  }

  function withinArea([x, y], { ring, box }) {
    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[i], [c, d] = ring[j];
      if (Math.abs((x - a) * (d - b) - (y - b) * (c - a)) < 1e-5
        && x >= Math.min(a, c) && x <= Math.max(a, c) && y >= Math.min(b, d) && y <= Math.max(b, d)) return true;
      if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
    }
    return inside;
  }

  function withinCampus(point) {
    return zones.some(area => withinArea(point, area));
  }

  function placeInScope(place) {
    return state.scope === "overview" || place.campusScope === "main-gate" || withinArea(place.position, mainZone);
  }

  function endpointInScope(endpoint) {
    return state.scope === "overview" || (endpoint.place ? placeInScope(endpoint.place) : withinArea(endpoint.point, mainZone));
  }

  function viewportFor(p) {
    const margin = 22;
    const box = [-margin, -margin, p.width + margin, p.height + margin];
    const [w, s] = p.world([box[0], box[3]]);
    const [e, n] = p.world([box[2], box[1]]);
    const bounds = mapScopes[state.scope].box;
    return {
      screen: box,
      world: p.tilt ? null : [Math.max(w, bounds[0] - 100), Math.max(s, bounds[1] - 100),
        Math.min(e, bounds[2] + 100), Math.min(n, bounds[3] + 100)]
    };
  }

  function visible(box, p, view, height = 0) {
    if (view.world) return overlaps(box, view.world);
    const [w, s, e, n] = box;
    const corners = [[w, s], [w, n], [e, s], [e, n]];
    const outline = corners.map(point => p.pixel(point));
    if (height > 0) for (const point of corners) outline.push(p.pixel(point, height));
    return overlaps(boundsOf(outline), view.screen);
  }

  function getHome() {
    try { return localStorage.getItem(homeKey); } catch { return null; }
  }

  function saveHome(place) {
    state.home = place;
    try {
      if (place) localStorage.setItem(homeKey, place.id);
      else localStorage.removeItem(homeKey);
    } catch {
      say("此浏览器当前限制本地存储，本次仍可使用常用起点。", true);
    }
    renderHome();
  }

  function renderHome() {
    const canUseHome = state.home && placeInScope(state.home);
    $("home-label").textContent = state.home?.name ?? "";
    $("home-clear").hidden = !state.home;
    $("home-star").textContent = state.home ? "从这里出发" : "记住起点";
    $("home-star").disabled = state.home ? !canUseHome : !byRole.start?.place;
    $("home-star").title = state.home && !canUseHome ? "切回北京大学总览使用常用起点" : "";
  }

  function say(message, important = false) {
    $("message").textContent = message;
    $("message").hidden = !message;
    $("message").classList.toggle("is-error", important);
  }

  function buttonGroup(id, field, value) {
    $(id).querySelectorAll(`button[data-${field}]`).forEach(button => {
      const active = button.getAttribute(`data-${field}`) === value;
      if (button.getAttribute("aria-pressed") === String(active)) return;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function setPick(role) {
    state.picking = role;
    for (const candidate of ["start", "end"]) {
      const button = $("pick-" + candidate);
      button.classList.toggle("is-active", role === candidate);
      button.setAttribute("aria-pressed", String(role === candidate));
    }
    $("map-status").textContent = byRole.start && byRole.end ? "点图修改" + (role === "start" ? "起点" : "终点") : role === "start" ? "点选起点" : "点选终点";
  }

  function normalized(value) {
    return value.normalize("NFKC").replace(/[\s·•—\-()（）]/g, "").toLowerCase();
  }

  function matches(value) {
    const needle = normalized(value);
    if (!needle) return featured.map(id => placeById.get(id)).filter(place => place && placeInScope(place));
    return data.places.filter(placeInScope).map(place => {
      const labels = [place.name, ...place.aliases].map(normalized);
      const rating = labels.some(label => label === needle) ? 3 : labels.some(label => label.startsWith(needle)) ? 2
        : labels.some(label => label.includes(needle)) ? 1 : 0;
      return { place, rating };
    }).filter(row => row.rating).sort((a, b) => b.rating - a.rating).slice(0, 8).map(row => row.place);
  }

  function closeSearch(role) {
    $(role + "-list").hidden = true;
    $(role + "-input").setAttribute("aria-expanded", "false");
  }

  function showSearch(role) {
    closeSearch(role === "start" ? "end" : "start");
    const input = $(role + "-input");
    const list = $(role + "-list");
    list.replaceChildren();
    const items = matches(input.value === byRole[role]?.label ? "" : input.value);
    for (const place of items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "suggestion";
      button.setAttribute("role", "option");
      const name = document.createElement("span");
      const kind = document.createElement("small");
      name.textContent = place.name;
      kind.textContent = place.kind;
      button.append(name, kind);
      button.addEventListener("click", () => choosePlace(role, place));
      list.append(button);
    }
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "empty-suggestions";
      empty.textContent = "未找到地点，可在地图上选点。";
      list.append(empty);
    }
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function select(role, endpoint, options = {}) {
    byRole[role] = endpoint;
    $(role + "-input").value = endpoint?.label ?? "";
    closeSearch(role);
    if (role === "start" && endpoint?.place?.kind === "宿舍" && options.save !== false) saveHome(endpoint.place);
    const nextRole = !byRole.start ? "start" : !byRole.end ? "end" : (role === "start" ? "end" : "start");
    setPick(nextRole);
    renderHome();
    if (options.compute !== false) recalculate();
  }

  function choosePlace(role, place, options) {
    if (!placeInScope(place)) return;
    select(role, { place, point: place.position, label: place.name }, options);
  }

  function resolve(endpoint) {
    if (endpoint.place) return router.snapPlace(data, endpoint.place, state.mode);
    const nearest = router.snap(data, ...endpoint.point, state.mode);
    return nearest && nearest.distance <= 48 ? nearest : null;
  }

  function cancelAnimation() {
    if (state.animation) cancelAnimationFrame(state.animation);
    state.animation = 0;
  }

  function selectedResult() {
    return state.computed?.results.find(item => item.id === state.algorithm) ?? state.computed?.results[0];
  }

  function longest() {
    if (state.view !== "compare") return selectedResult()?.trace.length ?? 0;
    return Math.max(0, ...(state.computed?.results ?? []).filter(item => !panels.get(item.id)?.card.hidden).map(item => item.trace.length));
  }

  function resetResult() {
    cancelAnimation();
    state.computed = null;
    state.frame = 0;
    $("focus-route").hidden = true;
    $("route-compare").hidden = true;
    $("result").hidden = true;
    for (const id of ["replay", "step", "scrub"]) $(id).disabled = true;
    $("progress").textContent = "";
    if (state.view === "street") updateStreet();
    if (state.view === "compare") setView("map");
    draw();
  }

  function recalculate() {
    if (!byRole.start || !byRole.end) {
      resetResult();
      say("");
      return;
    }
    cancelAnimation();
    const start = resolve(byRole.start);
    const end = resolve(byRole.end);
    if (!start || !end) {
      resetResult();
      say(`${!start ? "起点" : "终点"}附近没有找到可${state.mode === "car" ? "驾驶" : modeNames[state.mode]}的道路，请把点选在其他路段。`, true);
      return;
    }
    try {
      state.computed = router.compute(data, { start, end, mode: state.mode, objective: state.objective });
    } catch (error) {
      resetResult();
      say("没有算出路线，请重新选点。", true);
      console.error(error);
      return;
    }
    const result = selectedResult();
    const success = Number.isFinite(result.cost);
    $("focus-route").hidden = !success;
    $("route-compare").hidden = state.view !== "map" || !success;
    $("result").hidden = false;
    for (const id of ["replay", "step", "scrub"]) $(id).disabled = false;
    say(success ? "" : `当前${modeNames[state.mode]}路网中，两点之间没有连通路线。`, !success);
    const notes = [];
    if (Math.max(start.distance, end.distance) >= 8) notes.push("已吸附至附近道路");
    if (state.mode === "car") notes.push("校内通行以现场规定为准");
    $("result-detail").dataset.notes = notes.join(" · ");
    updateStreet();
    if (state.view === "map" && $("algorithm-details").open) playSearch(true);
    else finishSearch();
  }

  function finishSearch() {
    cancelAnimation();
    state.frame = longest();
    draw();
  }

  function playSearch(restart = false) {
    if (!state.computed) return;
    cancelAnimation();
    const total = longest();
    if (!total) return;
    if (restart || state.frame >= total) state.frame = 0;
    const beginFrame = state.frame;
    const begin = performance.now();
    const duration = state.view === "compare" ? 10500 : between(total * 9, 2600, 6000);
    const compare = state.view === "compare";
    const position = compare ? Math.sqrt(beginFrame / total) : beginFrame / total;
    function tick(now) {
      const t = between(position + Math.max(0, now - begin) * state.playSpeed / duration, 0, 1);
      state.frame = Math.max(beginFrame, Math.floor(total * (compare ? t * t : t)));
      state.animation = state.frame < total ? requestAnimationFrame(tick) : 0;
      draw();
    }
    state.animation = requestAnimationFrame(tick);
    draw();
  }

  function travelTime(seconds) {
    if (!Number.isFinite(seconds)) return "—";
    return seconds < 60 ? `约 ${fmt.format(seconds)} 秒` : `约 ${(seconds / 60).toFixed(1)} 分钟`;
  }

  function shownFrame(result) {
    return state.view === "map" && !$("algorithm-details").open
      ? result.trace.length : Math.min(result.trace.length, state.frame);
  }

  function report() {
    const result = selectedResult();
    if (!result) {
      lastReport = null;
      return;
    }
    const progressKey = `${state.view}:${state.scope}:${state.filter}:${state.frame}:${Boolean(state.animation)}:${$("algorithm-details").open}`;
    if (lastReport?.result === result && lastReport.progressKey === progressKey) return;
    lastReport = { result, progressKey };
    const pendingRoute = state.view === "map" && shownFrame(result) < result.trace.length;
    $("distance").textContent = pendingRoute ? "搜索中…" : Number.isFinite(result.distance) ? `${fmt.format(result.distance)} 米` : "无可达路线";
    $("travel-time").textContent = pendingRoute ? "—" : travelTime(result.seconds);
    const modeNote = result.id === "bfs" ? `BFS · ${Number.isFinite(result.hops) ? `${fmt.format(result.hops)} 条图边` : "不可达"}`
      : result.id === "dfs" ? "DFS · 首条可行路线" : `${algorithms[result.id].name} · ${state.objective === "time" ? "用时最少" : "距离最短"}`;
    const detail = $("result-detail");
    detail.textContent = [modeNote, detail.dataset.notes].filter(Boolean).join(" · ");
    const total = longest();
    $("scrub").max = total;
    $("scrub").value = state.frame;
    $("progress").textContent = `${fmt.format(state.frame)} / ${fmt.format(total)} 步`;
    $("replay").textContent = state.animation ? "暂停" : state.frame > 0 && state.frame < total ? "继续回放" : "播放搜索";
    $("compare-range").max = total;
    $("compare-range").value = state.frame;
    $("compare-progress").textContent = state.frame + " / " + total;
    $("compare-play").textContent = state.animation ? "暂停" : state.frame > 0 && state.frame < total ? "继续对照" : "播放对照";
    for (const item of state.computed.results) {
      const panel = panels.get(item.id);
      if (!panel) continue;
      const { fields } = panel;
      const frame = shownFrame(item);
      const complete = frame >= item.trace.length;
      const reachable = Number.isFinite(item.distance);
      fields.state.dataset.complete = String(complete);
      fields.state.textContent = complete ? reachable ? "完成" : "不可达" : "搜索中";
      fields.distance.textContent = complete && reachable ? `${fmt.format(item.distance)} m` : "—";
      if (complete && reachable && item.id === "bfs") fields.distance.textContent += ` · ${fmt.format(item.hops)} 边`;
      fields.expansions.textContent = fmt.format(frame);
      fields.time.textContent = complete ? travelTime(item.seconds) : "—";
      const timed = Number.isFinite(item.elapsedMs);
      fields["compute-row"].hidden = !timed;
      fields.compute.textContent = complete && timed ? `${item.elapsedMs < .1 ? "<0.1" : subsecond.format(item.elapsedMs)} ms` : "—";
    }
  }

  let comparisonArea;
  let focusComparison = false;
  $("compare-focus").addEventListener("click", () => {
    focusComparison = !focusComparison;
    $("compare-focus").setAttribute("aria-pressed", String(focusComparison));
    $("compare-focus").textContent = focusComparison ? "全部轨迹" : "聚焦路线";
    comparisonArea = null;
    draw();
  });
  function searchArea() {
    if (comparisonArea?.source === state.computed && comparisonArea.filter === state.filter) return comparisonArea;
    const { nodes, results, startNode, endNode } = state.computed;
    const points = new Set([startNode, endNode]);
    for (const item of results) {
      if (!focusComparison && panels.get(item.id).card.hidden) continue;
      if (focusComparison && item.id !== "dijkstra") continue;
      if (!focusComparison) for (const [node] of item.trace) points.add(node);
      for (const node of item.path) points.add(node);
    }
    const box = boundsOf(Array.from(points, id => nodes[id].slice(1)));
    const center = [(box[0]+box[2])/2, (box[1]+box[3])/2];
    const dx = Math.max(60, (box[2]-box[0])/2);
    const dy = Math.max(60, (box[3]-box[1])/2);
    comparisonArea = { source:state.computed, filter:state.filter, center, bounds:[center[0]-dx, center[1]-dy, center[0]+dx, center[1]+dy] };
    fitBasemaps.clear();
    return comparisonArea;
  }

  function projection(surface, fit = false) {
    if (fit && state.computed) return atlas.projection(surface, { ...searchArea(), camera, fit });
    const { box: bounds, center } = mapScopes[state.scope];
    return atlas.projection(surface, { bounds, center, camera, fit });
  }

  function newPath(ctx, coords, project, close = false) {
    ctx.beginPath();
    coords.forEach((point, i) => {
      const [x, y] = project(point);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    if (close) ctx.closePath();
  }

  function staticLayer(surface, p, fit, ratio, overscan = 0) {
    const key = basemapKey(p, fit, ratio, overscan);
    const cached = fit ? fitBasemaps.get(key) : baseLayers.get(surface);
    if (cached?.key === key) return cached;
    const layer = overscan ? expandedProjection(p, overscan) : p;
    const background = !fit && cached ? cached.canvas : document.createElement("canvas");
    const width = Math.round(layer.width * ratio), height = Math.round(layer.height * ratio);
    if (background.width !== width || background.height !== height) {
      background.width = width;
      background.height = height;
    }
    const ctx = background.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintBasemap(ctx, layer, fit);
    const raster = { key, canvas: background, layer, overscan, width: p.width, height: p.height, ratio, mode: state.mode, scope: state.scope };
    if (fit) {
      if (fitBasemaps.size >= 8) fitBasemaps.clear();
      fitBasemaps.set(key, raster);
    } else baseLayers.set(surface, raster);
    return raster;
  }

  function basemapKey(p, fit, ratio, overscan) {
    return `${state.scope}:${p.width}:${p.height}:${ratio}:${overscan}:${fit ? "fit" + focusComparison + state.filter : [camera.x, camera.y, camera.zoom, p.tilt].join(":")}:${state.mode}`;
  }

  function expandedProjection(p, padding) {
    const shift = ([x, y]) => [x + padding, y + padding];
    return {
      ...p, width: p.width + 2 * padding, height: p.height + 2 * padding,
      pixel: (point, elevation) => shift(p.pixel(point, elevation)),
      projectRing: p.projectRing && (ring => p.projectRing(ring).map(shift)),
      projectSegment: p.projectSegment && ((a, b) => p.projectSegment(a, b)?.map(shift) ?? null),
      world: ([x, y]) => p.world([x - padding, y - padding])
    };
  }

  function paintBasemap(ctx, p, fit) {
    const view = viewportFor(p);
    const scope = mapScopes[state.scope];
    ctx.fillStyle = colors.canvas;
    ctx.fillRect(0, 0, p.width, p.height);
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = .7;
    ctx.beginPath();
    const gridOrigin = p.tilt ? [0, 0] : p.pixel(scope.center);
    for (let x = positiveRemainder(gridOrigin[0], 32); x < p.width; x += 32) { ctx.moveTo(x, 0); ctx.lineTo(x, p.height); }
    for (let y = positiveRemainder(gridOrigin[1], 32); y < p.height; y += 32) { ctx.moveTo(0, y); ctx.lineTo(p.width, y); }
    ctx.stroke();
    const outline = new Path2D();
    appendRing(outline, scope.ring, p);
    ctx.fillStyle = colors.campus;
    ctx.fill(outline);
    const areas = scope.areas.filter(area => visible(area.box, p, view));
    const campusClip = new Path2D();
    for (const area of areas) appendRing(campusClip, area.ring, p);
    ctx.save();
    ctx.clip(campusClip);
    for (const { ring, box } of parks) {
      if (!visible(box, p, view)) continue;
      const path = new Path2D();
      appendRing(path, ring, p);
      ctx.fillStyle = "#c7daa593";
      ctx.fill(path);
    }
    const water = new Path2D();
    for (const { ring, box } of [...lakes, ...waterHoles]) {
      if (visible(box, p, view)) appendRing(water, ring, p);
    }
    ctx.fillStyle = colors.water;
    ctx.fill(water, "evenodd");
    ctx.strokeStyle = colors.waterEdge;
    ctx.lineWidth = 1.1;
    ctx.stroke(water);
    if (sports.length && window.YanyuanSports) {
      const venues = sports.filter(({ box }) => visible(box, p, view)).map(({ venue }) => venue);
      window.YanyuanSports.draw(ctx, venues, p, { detailed: p.scale >= .8 });
    }
    ctx.restore();
    ctx.save();
    ctx.clip(outline);
    drawRoads(ctx, p, view, state.scope === "overview" ? overviewEdges : mapEdges);
    ctx.restore();
    ctx.save();
    ctx.clip(campusClip);
    const buildings = structures.filter(({ building, box }) => visible(box, p, view, building.height));
    if (p.tilt) atlas.drawBuildings(ctx, buildings.map(({ building }) => building), p, colors);
    else drawFlatBuildings(ctx, buildings, p);
    if (!fit) drawSignals(ctx, p, campusSignals);
    ctx.restore();
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#fffaf2";
    ctx.lineWidth = fit ? 2.6 : 4.4;
    ctx.stroke(outline);
    ctx.strokeStyle = colors.boundary;
    ctx.lineWidth = fit ? 1.1 : 2.35;
    ctx.stroke(outline);
  }

  function positiveRemainder(value, divisor) {
    return (value % divisor + divisor) % divisor;
  }

  function prepareMapEdges(indexes) {
    const edges = Array.isArray(indexes) ? indexes.map(index => data.edges[index]).filter(Boolean) : data.edges;
    return edges.map(([a, b, , forward, backward, kind]) => ({
      a, b, access: forward | backward, small: smallPaths.has(kind), box: boundsOf([nodePoints[a], nodePoints[b]])
    }));
  }

  function drawRoads(ctx, p, view, edges) {
    const bit = { walk: 1, bike: 2, car: 4 }[state.mode];
    const projected = new Array(nodePoints.length);
    const paths = Array.from({ length: 4 }, () => new Path2D());
    const screen = view.screen;
    const perspective = p.tilt && p.projectSegment;
    for (const { a, b, box, access, small } of edges) {
      if (view.world && !overlaps(box, view.world)) continue;
      const line = perspective ? p.projectSegment(nodePoints[a], nodePoints[b])
        : [projected[a] ??= p.pixel(nodePoints[a]), projected[b] ??= p.pixel(nodePoints[b])];
      if (!line) continue;
      const [[ax, ay], [bx, by]] = line;
      if (Math.max(ax, bx) < screen[0] || Math.min(ax, bx) > screen[2]
        || Math.max(ay, by) < screen[1] || Math.min(ay, by) > screen[3]) continue;
      const path = paths[(small ? 2 : 0) + Number(Boolean(access & bit))];
      path.moveTo(ax, ay);
      path.lineTo(bx, by);
    }
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.strokeStyle = colors.trail;
    ctx.globalAlpha = .35;
    ctx.lineWidth = .75;
    ctx.stroke(paths[0]);
    ctx.globalAlpha = .95;
    ctx.strokeStyle = colors.roadRim;
    ctx.lineWidth = between(p.scale * 4.2, 1, 4);
    ctx.stroke(paths[1]);
    ctx.strokeStyle = colors.road;
    ctx.lineWidth = between(p.scale * 2.95, .55, 3);
    ctx.stroke(paths[1]);
    ctx.setLineDash(p.scale >= .4 ? [3, 3] : [2, 2]);
    ctx.strokeStyle = "#9ba399";
    ctx.lineWidth = .75;
    ctx.globalAlpha = .38;
    ctx.stroke(paths[2]);
    ctx.strokeStyle = "#927c65";
    ctx.lineWidth = between(p.scale * 1.1, .8, 2);
    ctx.globalAlpha = .78;
    ctx.stroke(paths[3]);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawFlatBuildings(ctx, buildings, p) {
    const path = new Path2D();
    for (const { building } of buildings) appendRing(path, building.ring, p);
    ctx.fillStyle = colors.building;
    ctx.strokeStyle = colors.buildingLine;
    ctx.lineWidth = .55;
    ctx.fill(path);
    ctx.stroke(path);
  }

  function appendRing(path, ring, p) {
    const projected = p.projectRing ? p.projectRing(ring) : ring.map(point => p.pixel(point));
    if (projected.length < 3) return;
    for (let i = 0; i < projected.length; i += 1) {
      const [x, y] = projected[i];
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    }
    path.closePath();
  }

  function drawNames(ctx, p, fit) {
    ctx.font = fit ? "9px system-ui, sans-serif" : "500 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const names = new Set(fit ? ["tower", "library", "gate-west", "global-village", "changchun"]
      : ["tower", "gate-west", "gate-east", "gate-south", "gate-east-small", "jingyuan", "science", "library", "teaching-2", "hall", "gym", "jiayuan", "dorm-35", "newsun",
        "global-village", "wict", "chengze", "changchun", "weixiu", "yandong", "changchun-new", "zhongguanyuan-north", "zhongguanyuan-south", "nsd"]);
    const dorms = p.scale > 1.6 && !fit ? [placeById.get("dorm-45a"), placeById.get("dorm-45b"), placeById.get("dorm-45")].filter(place => place && placeInScope(place)) : [];
    const occupants = [];
    const named = new Map();
    function drawLabel(label, point) {
      if (p.isBehind?.(point)) return;
      const [x, y] = p.pixel(point);
      if (named.get(label)?.some(position => distance(position, [x, y]) < 80)) return;
      const half = ctx.measureText(label).width / 2;
      const box = [x - half - 5, y - 8, x + half + 5, y + 8];
      if (x < 10 || x > p.width - 10 || y < 10 || y > p.height - 10 || occupants.some(other => overlaps(box, other))) return;
      occupants.push(box);
      const previous = named.get(label);
      if (previous) previous.push([x, y]);
      else named.set(label, [[x, y]]);
      ctx.lineWidth = 3.6;
      ctx.strokeStyle = "#fffdf5";
      ctx.strokeText(label, x, y);
      ctx.fillStyle = colors.ink;
      ctx.fillText(label, x, y);
    }
    for (const place of [...dorms, ...campusLabels.filter(place => !dorms.includes(place) && placeInScope(place))]) {
      if (!names.has(place.id) && !(p.scale > .9 && !fit)) continue;
      const label = place.id === "library" ? "图书馆" : place.id === "teaching-2" ? "二教" : place.name;
      drawLabel(label, place.position);
    }
    if (!fit && p.scale > .62) {
      for (const { venue, box: [w, s, e, n] } of sports) {
        const point = [(w + e) / 2, (s + n) / 2];
        if (venue.name && Math.max(e - w, n - s) * p.scale >= 22
          && (state.scope === "overview" || withinArea(point, mainZone))) drawLabel(venue.name, point);
      }
    }
    if (lakeLabel && !p.isBehind?.(lakeLabel)) {
      const [x, y] = p.pixel(lakeLabel);
      ctx.fillStyle = "#2f687c";
      ctx.font = fit ? "11px system-ui, sans-serif" : "600 13px system-ui, sans-serif";
      ctx.fillText("未名湖", x, y);
    }
  }

  function drawSignals(ctx, p, signals) {
    for (const signal of signals) {
      const [x, y] = p.pixel([signal.x, signal.y]);
      if (x < 0 || x > p.width || y < 0 || y > p.height) continue;
      ctx.beginPath();
      ctx.roundRect(x - 2.6, y - 4.3, 5.2, 8.6, 1.45);
      ctx.strokeStyle = "#fffdf7";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#4c4148";
      ctx.fill();
      for (const [index, color] of ["#ed8078", "#f2c38b", "#aad3b7"].entries()) {
        ctx.beginPath();
        ctx.arc(x, y - 2.25 + index * 2.25, .75, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
  }

  function routeSignals(result) {
    if (!result?.path.length || !outsideSignalByNode.size) return [];
    let signals = routeSignalCache.get(result);
    if (!signals) {
      signals = result.path.map(node => outsideSignalByNode.get(String(state.computed.nodes[node][0]))).filter(Boolean);
      routeSignalCache.set(result, signals);
    }
    return signals;
  }

  function drawMarker(ctx, point, label) {
    const [x, y] = point;
    ctx.beginPath();
    if (label === "起") ctx.arc(x, y, 10, 0, Math.PI * 2);
    else ctx.roundRect(x - 10, y - 10, 20, 20, 4);
    ctx.fillStyle = label === "起" ? colors.ink : colors.route;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, y);
  }

  function basemapTranslation(previous, p) {
    const [left, top] = p.pixel(previous.layer.world([0, 0]));
    if (left > 0 || top > 0 || left + previous.layer.width < p.width || top + previous.layer.height < p.height) return null;
    return [left, top];
  }

  function renderMap(surface, algorithmId, fit = false) {
    if (!surface.clientWidth || !surface.clientHeight) return;
    const p = projection(surface, fit);
    const ratio = Math.min(devicePixelRatio || 1, fit ? 1.4 : 1.75);
    const width = Math.round(p.width * ratio);
    const height = Math.round(p.height * ratio);
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    const computed = state.computed;
    const result = computed?.results.find(item => item.id === algorithmId) ?? (!fit && selectedResult());
    const count = result ? shownFrame(result) : 0;
    const showTrace = fit || $("algorithm-details").open;
    const previous = !fit && baseLayers.get(surface);
    const sameFlatScale = previous && previous.scope === state.scope && !previous.layer.tilt && !p.tilt && previous.layer.scale === p.scale
      && previous.ratio === ratio && previous.mode === state.mode && previous.width === p.width && previous.height === p.height;
    const overscan = !fit && !p.tilt ? Math.ceil(Math.min(p.width, p.height) * .16 * ratio) / ratio : 0;
    const key = basemapKey(p, fit, ratio, overscan);
    const translation = cameraInMotion && sameFlatScale && previous.overscan && previous.key !== key
      ? basemapTranslation(previous, p) : null;
    const preview = Boolean(translation);
    const old = rendered.get(surface);
    if (old?.key === key && old.preview === preview && old.result === result && old.count === count
      && old.showTrace === showTrace && old.start === byRole.start && old.end === byRole.end) return;
    rendered.set(surface, { key, preview, result, count, showTrace, start: byRole.start, end: byRole.end });
    const ctx = surface.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (translation) {
      ctx.drawImage(previous.canvas, ...translation, previous.canvas.width / ratio, previous.canvas.height / ratio);
    } else {
      const raster = staticLayer(surface, p, fit, ratio, overscan);
      ctx.drawImage(raster.canvas, -raster.overscan, -raster.overscan, raster.canvas.width / ratio, raster.canvas.height / ratio);
    }
    if (!fit) drawNames(ctx, p, fit);
    const projected = [];
    const point = node => computed.nodes[node].slice(1);
    const px = node => projected[node] ??= p.pixel(point(node));
    function appendLine(from, to) {
      const line = p.tilt && p.projectSegment ? p.projectSegment(point(from), point(to)) : [px(from), px(to)];
      if (!line) return;
      ctx.moveTo(...line[0]);
      ctx.lineTo(...line[1]);
    }
    if (result) {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const side of showTrace ? [0, 1] : []) {
        ctx.beginPath();
        for (let i = 0; i < count; i += 1) {
          const [node, parent, branch] = result.trace[i];
          if (branch !== side || parent < 0) continue;
          appendLine(parent, node);
        }
        ctx.strokeStyle = side === 0 ? colors.forward : colors.reverse;
        ctx.lineWidth = fit ? 1.6 : 2.2;
        ctx.globalAlpha = count < result.trace.length ? .88 : .5;
        if (side) ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = 1;
      if (showTrace && count > 0 && count < result.trace.length && !p.isBehind?.(point(result.trace[count - 1][0]))) {
        const [node] = result.trace[count - 1];
        ctx.beginPath();
        ctx.arc(...px(node), fit ? 3.1 : 4.5, 0, Math.PI * 2);
        ctx.fillStyle = colors.forward;
        ctx.fill();
      }
      if (count >= result.trace.length && result.path.length > 1) {
        if (p.tilt && p.projectSegment) {
          ctx.beginPath();
          for (let i = 1; i < result.path.length; i += 1) appendLine(result.path[i - 1], result.path[i]);
        } else newPath(ctx, result.path, px);
        ctx.strokeStyle = "#fffef5";
        ctx.lineWidth = fit ? 7.5 : 11;
        ctx.stroke();
        ctx.strokeStyle = colors.route;
        ctx.lineWidth = fit ? 4 : 6;
        ctx.stroke();
        if (!fit) drawSignals(ctx, p, routeSignals(result));
      }
    }
    const startPoint = computed ? point(computed.startNode) : byRole.start?.point;
    const endPoint = computed ? point(computed.endNode) : byRole.end?.point;
    if (startPoint && !p.isBehind?.(startPoint)) drawMarker(ctx, p.pixel(startPoint), "起");
    if (endPoint && !p.isBehind?.(endPoint)) drawMarker(ctx, p.pixel(endPoint), "终");
  }

  function draw() {
    if (pendingDraw) return;
    pendingDraw = requestAnimationFrame(renderFrame);
  }

  function renderFrame() {
    pendingDraw = 0;
    if (state.view === "map") renderMap(canvas, state.algorithm);
    if (state.view === "compare") {
      for (const [id, { card, surface }] of panels) if (!card.hidden) renderMap(surface, id, true);
    }
    report();
  }

  function cameraMoved() {
    cameraInMotion = true;
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      cameraInMotion = false;
      draw();
    }, 105);
    draw();
  }

  function syncStreet(update) {
    $("street-play").disabled = update.total <= 0;
    $("street-seek").disabled = update.total <= 0;
    $("street-seek").value = Math.round(update.fraction * 1000);
    $("street-readout").textContent = update.total > 0
      ? `${fmt.format(update.distance)} / ${fmt.format(update.total)} 米 · 路线预览` : "自由漫游 · 选择路线后可沿路播放";
    $("street-play").textContent = update.playing ? "暂停" : update.fraction >= 1 ? "从起点再走" : "沿路线前进";
    $("street-play").dataset.playing = String(update.playing);
  }

  function updateStreet() {
    if (!state.street) return;
    const result = selectedResult();
    const sample = byRole.start || byRole.end;
    const snapped = sample && resolve(sample);
    const route = result?.path.length ? result.path.map(index => state.computed.nodes[index].slice(1))
      : snapped ? [[snapped.x, snapped.y]] : [];
    state.street.setRoute(route);
    state.street.setSpeed?.(state.mode === "walk" ? 10 : state.mode === "bike" ? 16 : 22);
  }

  function setView(view) {
    cancelAnimation();
    if (state.view === "lab" && view !== "lab") lab.hide();
    state.view = view;
    buttonGroup("view-group", "view", view);
    $("lab").hidden = view !== "lab";
    $("controls").hidden = view === "lab" || view === "compare";
    if (view === "compare") {
      if (focusComparison) $("compare-focus").click();
      $("comparison-title").textContent = byRole.start.label + " → " + byRole.end.label;
      $("comparison-title").title = modeNames[state.mode] + " · " + (state.objective === "time" ? "用时最少" : "距离最短");
    }
    $("route-compare").hidden = view !== "map" || !Number.isFinite(selectedResult()?.cost);
    if (innerWidth <= 900) window.scrollTo(0, 0);
    $("map-panel").hidden = view !== "map";
    $("comparison").hidden = view !== "compare";
    $("street").hidden = view !== "street";
    state.frame = longest();
    if (view === "street") {
      if (!state.street) state.street = window.YanyuanStreet.create($("street-canvas"), data, syncStreet);
      if (!state.street.available) {
        say("这个浏览器当前无法启用 WebGL，请切换到地图或算法对照观看路线。", true);
        setView("map");
        return;
      }
      updateStreet();
      state.street.resize();
    } else {
      state.street?.pause();
    }
    if (view === "lab") lab.draw();
    requestAnimationFrame(draw);
  }

  function openExperimentMap(scenario, algorithm = "dijkstra") {
    const start = placeById.get(scenario.startPlace);
    const end = placeById.get(scenario.endPlace);
    if (!placeInScope(start) || !placeInScope(end)) switchScope();
    state.mode = scenario.mode;
    state.objective = scenario.objective;
    state.algorithm = algorithm;
    buttonGroup("mode-group", "mode", state.mode);
    buttonGroup("objective-group", "objective", state.objective);
    buttonGroup("algorithm-group", "algorithm", state.algorithm);
    setView("map");
    fitScope();
    choosePlace("start", start, { save: false, compute: false });
    choosePlace("end", end);
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function updateZoom(multiplier, point) {
    cancelFlight();
    const initial = projection(canvas);
    const zoom = between(camera.zoom * multiplier, .65, 12);
    if (zoom === camera.zoom) return;
    const worldBefore = point ? initial.world(point) : null;
    camera.zoom = zoom;
    if (!state.mapMode) camera.tilt = atlas.tiltForZoom(zoom);
    if (worldBefore) {
      const worldAfter = projection(canvas).world(point);
      camera.x += worldBefore[0] - worldAfter[0];
      camera.y += worldBefore[1] - worldAfter[1];
    }
    reflectMapMode();
    cameraMoved();
  }

  function cancelFlight() {
    if (!stopFlight) return;
    stopFlight();
    stopFlight = null;
  }

  function reflectMapMode() {
    const mode = camera.tilt >= .20 ? "3d" : "2d";
    buttonGroup("map-mode", "map-mode", mode);
    $("atlas-street").hidden = mode !== "3d";
  }

  function setMapMode(mode) {
    cancelFlight();
    if (tiltAnimation) cancelAnimationFrame(tiltAnimation);
    state.mapMode = mode;
    const from = camera.tilt;
    const to = mode === "3d" ? 1 : 0;
    const start = performance.now();
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    function tilt(now) {
      const amount = reduced ? 1 : between((now - start) / 280, 0, 1);
      const eased = amount * amount * (3 - 2 * amount);
      camera.tilt = from + (to - from) * eased;
      reflectMapMode();
      cameraMoved();
      tiltAnimation = amount < 1 ? requestAnimationFrame(tilt) : 0;
    }
    tiltAnimation = requestAnimationFrame(tilt);
  }

  function panMap(from, to) {
    cancelFlight();
    const p = projection(canvas);
    const [x, y] = p.world(from);
    const [nextX, nextY] = p.world(to);
    if (![x, y, nextX, nextY].every(Number.isFinite)) return;
    camera.x += x - nextX;
    camera.y += y - nextY;
    cameraMoved();
  }

  function mapPick(pixel) {
    const p = projection(canvas);
    const point = p.world(pixel);
    if (!point.every(Number.isFinite)) return;
    const snapped = router.snap(data, ...point, state.mode);
    const snapGap = snapped ? distance(p.pixel([snapped.x, snapped.y]), pixel) : Infinity;
    const nearest = data.places.filter(placeInScope).map(place => ({ place, gap: distance(pixel, p.pixel(place.position)) }))
      .sort((a, b) => a.gap - b.gap)[0];
    if (nearest?.gap < 13 && (nearest.gap < 6 || snapGap > 5)) {
      choosePlace(state.picking, nearest.place);
      return;
    }
    if (state.scope === "main" && (!withinArea(point, mainZone) || (snapped && !withinArea([snapped.x, snapped.y], mainZone)))) {
      say("当前只显示燕园校区，请在校内选点，或切换回北京大学总览。", true);
      return;
    }
    if (!snapped || snapped.distance > 48 || snapGap > 27) {
      const foot = state.mode !== "walk" && router.snap(data, ...point, "walk");
      const onFootpath = foot && foot.distance < 8 && smallPaths.has(data.edges[foot.edge][5]);
      say(onFootpath ? "这是一段步行小径。可切换步行，或在附近选择可通行道路。"
        : "这个位置离可用道路较远。可以放大地图，点选一条道路附近。", true);
      return;
    }
    const [, , , , , kind, name] = data.edges[snapped.edge];
    const label = name || (smallPaths.has(kind) ? "步行小径选点" : "地图选点");
    select(state.picking, { point: [snapped.x, snapped.y], label });
  }

  $("focus-route").addEventListener("click", () => {
    const route = selectedResult();
    if (!route?.path.length) return;
    fitScope();
    const [x0,y0,x1,y1] = boundsOf(route.path.map(id => state.computed.nodes[id].slice(1)));
    const { scale, width, height } = projection(canvas);
    const usable = width - (width >= 821 ? 348 : 0);
    const zoom = Math.min((usable - 110) / Math.max(100,x1-x0), (height - 170) / Math.max(100,y1-y0)) / scale;
    Object.assign(camera, { x:(x0+x1)/2, y:(y0+y1)/2, zoom:between(zoom,.65,9) });
    state.mapMode = "2d";
    reflectMapMode();
    draw();
  });

  function fitScope() {
    cancelFlight();
    if (tiltAnimation) cancelAnimationFrame(tiltAnimation);
    tiltAnimation = 0;
    clearTimeout(settleTimer);
    cameraInMotion = false;
    state.mapMode = null;
    const [x, y] = mapScopes[state.scope].center;
    Object.assign(camera, { x, y, zoom: 1, tilt: 0 });
    reflectMapMode();
    draw();
  }

  function switchScope() {
    state.scope = state.scope === "overview" ? "main" : "overview";
    const main = state.scope === "main";
    const button = $("scope-toggle");
    button.textContent = main ? "燕园校区" : "北京大学";
    button.title = main ? "切换至北京大学总览" : "切换至燕园校区";
    button.setAttribute("aria-pressed", String(main));
    $("scope-legend-label").textContent = main ? "燕园校区" : "北京大学总览（示意）";
    $("scope-legend").title = main ? "燕园校区的实际地图轮廓" : "校区与周边的地图示意范围";
    $("map").setAttribute("aria-label", main ? "燕园校区地图，可在路线面板选择地图取点" : "北京大学总览地图，可在路线面板选择地图取点");
    for (const item of $("presets").children) {
      item.hidden = !placeInScope(placeById.get(item.dataset.from)) || !placeInScope(placeById.get(item.dataset.to));
    }
    let removedEndpoint = false;
    for (const role of ["start", "end"]) {
      closeSearch(role);
      if (byRole[role] && !endpointInScope(byRole[role])) {
        byRole[role] = null;
        $(role + "-input").value = "";
        removedEndpoint = true;
      }
    }
    if (removedEndpoint) resetResult();
    if (!byRole.start || !byRole.end) setPick(!byRole.start ? "start" : "end");
    renderHome();
    say("");
    fitScope();
  }

  for (const role of ["start", "end"]) {
    const input = $(role + "-input");
    input.addEventListener("focus", () => {
      setPick(role);
      if (byRole[role]) input.select();
      showSearch(role);
    });
    input.addEventListener("click", () => { if ($(role + "-list").hidden) showSearch(role); });
    const lookup = (event) => {
      if (event.isComposing) return;
      if (byRole[role] && input.value !== byRole[role].label) { byRole[role] = null; resetResult(); }
      showSearch(role);
      const typed = normalized(input.value);
      const exact = matches(input.value).filter(place => [place.name, ...place.aliases].map(normalized).includes(typed));
      if (exact.length === 1 && typed.length >= 2 && !/^\d+$/.test(typed)) choosePlace(role, exact[0]);
    };
    input.addEventListener("input", lookup);
    input.addEventListener("compositionend", lookup);
    input.addEventListener("keydown", event => {
      if (event.key === "Escape") closeSearch(role);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        $(role + "-list").querySelector("button")?.focus();
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (byRole[role] && input.value === byRole[role].label) { closeSearch(role); return; }
        const first = matches(input.value)[0];
        if (input.value.trim() && first) choosePlace(role, first);
      }
    });
    $(role + "-list").addEventListener("keydown", event => {
      if (!["ArrowDown", "ArrowUp", "Escape"].includes(event.key)) return;
      event.preventDefault();
      if (event.key === "Escape") { input.focus(); closeSearch(role); return; }
      const buttons = Array.from($(role + "-list").querySelectorAll("button"));
      const index = buttons.indexOf(document.activeElement);
      buttons[between(index + (event.key === "ArrowDown" ? 1 : -1), 0, buttons.length - 1)]?.focus();
    });
    $("pick-" + role).addEventListener("click", () => { setPick(role); setView("map"); closeSearch("start"); closeSearch("end"); });
  }
  document.addEventListener("pointerdown", event => {
    for (const role of ["start", "end"]) {
      if (event.target !== $(role + "-input") && !$(role + "-list").contains(event.target)) closeSearch(role);
    }
  });

  $("swap").addEventListener("click", () => {
    const { start, end } = byRole;
    select("start", end, { compute: false, save: false });
    select("end", start, { save: false });
  });
  $("clear-route").addEventListener("click", () => {
    cancelFlight();
    for (const role of ["start", "end"]) {
      byRole[role] = null;
      $(role + "-input").value = "";
      closeSearch(role);
    }
    if (state.view !== "map") setView("map");
    state.street?.setRoute([]);
    resetResult();
    setPick("start");
    renderHome();
    say("");
  });
  $("home-star").addEventListener("click", () => {
    if (state.home) choosePlace("start", state.home, { save: false });
    else if (byRole.start?.place) saveHome(byRole.start.place);
  });
  $("home-clear").addEventListener("click", () => {
    if (byRole.start?.place?.id === state.home?.id) select("start", null, { save: false });
    saveHome(null);
  });
  for (const [label, from, to] of presets) {
    if (!placeById.has(from) || !placeById.has(to)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preset";
    button.dataset.from = from;
    button.dataset.to = to;
    button.textContent = label;
    button.addEventListener("click", () => {
      choosePlace("start", placeById.get(from), { save: false, compute: false });
      choosePlace("end", placeById.get(to));
    });
    $("presets").append(button);
  }
  $("mode-group").addEventListener("click", event => {
    const value = event.target.closest("[data-mode]")?.dataset.mode;
    if (!modeNames[value] || value === state.mode) return;
    state.mode = value;
    buttonGroup("mode-group", "mode", value);
    reflectMapMode();
    recalculate();
  });
  $("objective-group").addEventListener("click", event => {
    const value = event.target.closest("[data-objective]")?.dataset.objective;
    if (!["distance", "time"].includes(value) || value === state.objective) return;
    state.objective = value;
    buttonGroup("objective-group", "objective", value);
    recalculate();
  });
  $("algorithm-group").addEventListener("click", event => {
    const value = event.target.closest("[data-algorithm]")?.dataset.algorithm;
    if (!algorithms[value]) return;
    state.algorithm = value;
    buttonGroup("algorithm-group", "algorithm", value);
    updateStreet();
    if (state.computed && state.view === "map" && $("algorithm-details").open) playSearch(true);
    else finishSearch();
  });
  $("view-group").addEventListener("click", event => {
    const value = event.target.closest("[data-view]")?.dataset.view;
    if (!["lab", "map", "compare", "street"].includes(value) || value === state.view) return;
    cancelFlight();
    if (value === "compare" && state.view === "lab" && lab.currentRoute()) {
      openExperimentMap(lab.currentRoute());
    } else if (value === "compare" && !state.computed) {
      openExperimentMap(window.YanyuanExperiments.cases[0]);
      if (!state.computed) return;
    }
    setView(value);
  });
  $("comparison-filter").addEventListener("click", event => {
    const filter = event.target.closest("[data-filter]")?.dataset.filter;
    if (!filter || filter === state.filter) return;
    cancelAnimation();
    state.filter = filter;
    $("comparison-grid").dataset.filter = filter;
    buttonGroup("comparison-filter", "filter", filter);
    for (const [id, { card }] of panels) {
      card.hidden = filter !== "all" && (filter === "traversal") !== Boolean(algorithms[id].traversal);
    }
    state.frame = longest();
    requestAnimationFrame(draw);
  });
  function toggleReplay() {
    if (state.animation) { cancelAnimation(); draw(); }
    else playSearch();
  }
  $("replay").addEventListener("click", toggleReplay);
  $("edit-route").addEventListener("click", () => setView("map"));
  $("compare-range").addEventListener("input", event => {
    cancelAnimation();
    state.frame = Number(event.target.value);
    draw();
  });
  $("compare-step").addEventListener("click", () => {
    cancelAnimation();
    state.frame = state.frame >= longest() ? 1 : state.frame + 1;
    draw();
  });
  $("compare-play").addEventListener("click", toggleReplay);
  $("algorithm-details").addEventListener("toggle", () => {
    if (state.view !== "map") return;
    if ($("algorithm-details").open && state.computed) playSearch(true);
    else finishSearch();
  });
  for (const control of document.querySelectorAll("[data-play-speed]")) {
    control.addEventListener("change", event => {
      const value = event.target.value;
      state.playSpeed = Number(value);
      for (const selector of document.querySelectorAll("[data-play-speed]")) selector.value = value;
      if (state.animation) playSearch();
    });
  }
  $("step").addEventListener("click", () => { cancelAnimation(); state.frame = state.frame >= longest() ? 1 : state.frame + 1; draw(); });
  $("scrub").addEventListener("input", event => { cancelAnimation(); state.frame = Number(event.target.value); draw(); });
  $("street-play").addEventListener("click", event => {
    if (!state.street) return;
    if (event.currentTarget.dataset.playing === "true") state.street.pause();
    else state.street.play();
  });
  $("street-seek").addEventListener("input", event => state.street?.seek(Number(event.target.value) / 1000));
  $("zoom-in").addEventListener("click", () => updateZoom(1.32));
  $("zoom-out").addEventListener("click", () => updateZoom(1 / 1.32));
  $("zoom-fit").addEventListener("click", fitScope);
  $("scope-toggle").addEventListener("click", switchScope);
  $("map-mode").addEventListener("click", event => {
    const mode = event.target.closest("[data-map-mode]")?.dataset.mapMode;
    if (mode) setMapMode(mode);
  });
  $("atlas-street").addEventListener("click", () => {
    cancelFlight();
    if (tiltAnimation) cancelAnimationFrame(tiltAnimation);
    tiltAnimation = 0;
    const before = { ...camera };
    stopFlight = atlas.fly(camera, {
      point: [camera.x, camera.y], onFrame: cameraMoved,
      onDone(point) {
        stopFlight = null;
        Object.assign(camera, before);
        setView("street");
        if (state.view === "street") state.street.setPose(point);
      }
    });
  });
  atlas.attach(canvas, { pan: panMap, zoom: updateZoom, tap: mapPick });
  canvas.addEventListener("pointermove", event => {
    if (event.pointerType !== "mouse" || event.buttons) return;
    const point = pointFromEvent(event);
    const p = projection(canvas);
    const signal = [...campusSignals, ...routeSignals(selectedResult())].find(item => {
      const position = [item.x, item.y];
      return (state.scope === "overview" || withinArea(position, mainZone)) && distance(p.pixel(position), point) < 6;
    });
    canvas.title = signal ? `${signal.name ? `${signal.name} · ` : ""}交通信号灯` : "";
  });
  canvas.addEventListener("keydown", event => {
    const directions = { ArrowUp: [0,1], ArrowDown: [0,-1], ArrowLeft: [-1,0], ArrowRight: [1,0] };
    if (directions[event.key]) {
      event.preventDefault();
      camera.x += directions[event.key][0] * 30 / projection(canvas).scale;
      camera.y += directions[event.key][1] * 30 / projection(canvas).scale;
      cameraMoved();
    }
  });

  function resize() {
    cancelAnimationFrame(resizeTimer);
    resizeTimer = requestAnimationFrame(() => {
      draw();
      if (state.view === "street") state.street?.resize();
    });
  }

  if (typeof ResizeObserver !== "undefined") new ResizeObserver(resize).observe($("workspace"));
  window.addEventListener("resize", resize);
  state.home = placeById.get(getHome()) ?? null;
  if (state.home) choosePlace("start", state.home, { save: false, compute: false });
  else setPick("start");
  renderHome();
  resetResult();
  function compareRoute() {
    if (!state.computed) return;
    state.filter = "all";
    buttonGroup("comparison-filter", "filter", "all");
    $("comparison-grid").dataset.filter = "all";
    for (const item of $("comparison-grid").children) item.hidden = false;
    setView("compare");
    playSearch(true);
  }
  $("route-compare").addEventListener("click", compareRoute);
  const lab = window.YanyuanLab.create($("lab"), data, router, algorithms, presets, (scenario, id, compare) => {
    openExperimentMap(scenario, id);
    if (compare) compareRoute();
  });
  setView("lab");
})();
