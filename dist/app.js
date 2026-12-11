(() => {
  "use strict";

  const data = window.YANYUAN;
  const router = window.YanyuanRouting;
  const $ = id => document.getElementById(id);
  const canvas = $("map");
  const modeNames = { walk: "步行", bike: "骑行", car: "驾驶" };
  const algoNames = { dijkstra: "Dijkstra", astar: "A*", bidirectional: "双向 Dijkstra" };
  const colors = {
    canvas: "#e6ece7", campus: "#eff2e6", boundary: "#a0ae99", grid: "#dce4dc",
    tree: "#dce9ce", water: "#a8d0dd", waterEdge: "#8bbcc8", building: "#c9d1c9",
    buildingLine: "#b9c5ba", road: "#fffef8", roadRim: "#cbd6c7", trail: "#99aa92",
    forward: "#1e81b8", reverse: "#bd752b", route: "#187a5e", ink: "#203a36"
  };
  const featured = ["dorm-35", "teaching-2", "library", "gate-west", "tower", "hall", "nongyuan", "gate-south"];
  const presets = [
    ["宿舍去上课", "dorm-35", "teaching-2"], ["西门去图书馆", "gate-west", "library"],
    ["东门去博雅塔", "gate-east", "tower"], ["南北穿越燕园", "gate-south", "gate-east-small"],
    ["新太阳到理教", "newsun", "science"], ["从农园去百讲", "nongyuan", "hall"],
    ["光华二号楼到家园", "guanghua-2", "jiayuan"], ["32 楼去图书馆", "dorm-32", "library"]
  ];
  const placeById = new Map(data.places.map(place => [place.id, place]));
  const byRole = { start: null, end: null };
  const between = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const fmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const homeKey = "yanyuan-route-lab.home.v1";
  const bounds = data.boundary.reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const center = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
  const camera = { x: center[0], y: center[1], zoom: 1 };
  const previewCanvases = Array.from(document.querySelectorAll("canvas[data-panel]"));
  const baseLayers = new WeakMap();
  const state = { mode: "walk", objective: "distance", algorithm: "dijkstra", picking: "start", view: "map", computed: null, frame: 0, animation: 0, home: null, street: null };
  let gesture = null;
  let resizeTimer = 0;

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
    $("home-label").textContent = state.home ? `常用起点 · ${state.home.name}` : "常用起点";
    $("home-clear").hidden = !state.home;
    $("home-star").textContent = state.home ? "使用常用起点" : "记住起点";
    $("home-star").disabled = !state.home && !byRole.start?.place;
  }

  function say(message, important = false) {
    $("message").textContent = message;
    $("message").hidden = !message;
    $("message").classList.toggle("is-error", important);
  }

  function buttonGroup(id, field, value) {
    $(id).querySelectorAll(`button[data-${field}]`).forEach(button => {
      const active = button.dataset[field] === value;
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
    $("map-status").textContent = !byRole.start && !byRole.end
      ? "点选地图上的起点和终点"
      : `地图点选 · ${role === "start" ? "起点" : "终点"}`;
  }

  function normalized(value) {
    return value.normalize("NFKC").replace(/[\s·•—\-()（）]/g, "").toLowerCase();
  }

  function matches(value) {
    const needle = normalized(value);
    if (!needle) return featured.map(id => placeById.get(id)).filter(Boolean);
    return data.places.map(place => {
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
      empty.textContent = "没有这个名称，仍可直接在地图上点选。";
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
    select(role, { place, point: place.position, label: place.name }, options);
  }

  function resolve(endpoint) {
    const anchors = endpoint.place?.anchors ?? [endpoint.point];
    let best = null;
    for (const [x, y] of anchors) {
      const candidate = router.snap(data, x, y, state.mode);
      if (candidate && (!best || candidate.distance < best.distance)) best = candidate;
    }
    const threshold = endpoint.place ? (state.mode === "car" ? 62 : 42) : 48;
    return best?.distance <= threshold ? best : null;
  }

  function cancelAnimation() {
    if (state.animation) cancelAnimationFrame(state.animation);
    state.animation = 0;
  }

  function selectedResult() {
    return state.computed?.results.find(item => item.id === state.algorithm);
  }

  function longest() {
    return Math.max(0, ...(state.computed?.results ?? []).map(item => item.trace.length));
  }

  function resetResult() {
    cancelAnimation();
    state.computed = null;
    state.frame = 0;
    $("result").hidden = true;
    for (const id of ["replay", "step", "scrub"]) $(id).disabled = true;
    $("progress").textContent = "";
    if (state.view === "street") updateStreet();
    $("view-group").querySelector('[data-view="compare"]').disabled = true;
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
    $("result").hidden = false;
    for (const id of ["replay", "step", "scrub"]) $(id).disabled = false;
    $("view-group").querySelector('[data-view="compare"]').disabled = false;
    say(success ? "" : `当前${modeNames[state.mode]}路网中，两点之间没有连通路线。`, !success);
    const notes = [];
    if (Math.max(start.distance, end.distance) >= 8) notes.push("楼宇终点接到附近可用道路");
    if (state.mode === "car") notes.push("校内驾驶需要遵守车证和现场通行规则");
    $("result-detail").textContent = notes.join(" · ");
    updateStreet();
    if (state.view === "street" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      state.frame = longest();
      draw();
    } else {
      playSearch(true);
    }
  }

  function playSearch(restart = false) {
    if (!state.computed) return;
    cancelAnimation();
    const total = longest();
    if (restart || state.frame >= total) state.frame = 0;
    const beginFrame = state.frame;
    const duration = Math.min(6200, Math.max(1500, total * 22)) * Math.max(.08, (total - beginFrame) / (total || 1));
    const begin = performance.now();
    function tick(now) {
      const fraction = between((now - begin) / duration, 0, 1);
      state.frame = Math.round(beginFrame + (total - beginFrame) * fraction);
      state.animation = fraction < 1 ? requestAnimationFrame(tick) : 0;
      draw();
    }
    state.animation = requestAnimationFrame(tick);
    draw();
  }

  function report() {
    const result = selectedResult();
    if (!result) return;
    $("distance").textContent = Number.isFinite(result.distance) ? `${fmt.format(result.distance)} 米` : "无可达路线";
    $("travel-time").textContent = Number.isFinite(result.seconds)
      ? (result.seconds < 60 ? `约 ${fmt.format(result.seconds)} 秒` : `约 ${(result.seconds / 60).toFixed(1)} 分钟`) : "";
    const total = longest();
    $("scrub").max = total;
    $("scrub").value = state.frame;
    $("progress").textContent = `${fmt.format(state.frame)} / ${fmt.format(total)} 步`;
    $("replay").textContent = state.animation ? "暂停" : state.frame > 0 && state.frame < total ? "继续回放" : "播放搜索";
    for (const item of state.computed.results) {
      const stat = document.querySelector(`[data-stat="${item.id}"]`);
      if (stat) stat.textContent = `${Number.isFinite(item.distance) ? `${fmt.format(item.distance)} 米` : "不可达"} · 展开 ${fmt.format(Math.min(item.trace.length, state.frame))} 次`;
    }
  }

  function projection(surface, fit = false) {
    const width = surface.clientWidth;
    const height = surface.clientHeight;
    const leftInset = !fit && width > 770 ? Math.min(365, width * .37) : 0;
    const padding = fit ? 18 : 36;
    const drawable = Math.max(120, width - leftInset - 2 * padding);
    const scale = Math.min(drawable / (bounds[2] - bounds[0]), Math.max(120, height - 2 * padding) / (bounds[3] - bounds[1])) * (fit ? 1 : camera.zoom);
    const ox = leftInset + (width - leftInset) / 2;
    const oy = height / 2;
    const x0 = fit ? center[0] : camera.x;
    const y0 = fit ? center[1] : camera.y;
    return {
      width, height, scale,
      pixel: ([x, y]) => [ox + (x - x0) * scale, oy - (y - y0) * scale],
      world: ([x, y]) => [x0 + (x - ox) / scale, y0 - (y - oy) / scale]
    };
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

  function staticLayer(surface, p, fit, ratio) {
    const key = `${p.width}:${p.height}:${ratio}:${fit ? "fit" : [camera.x, camera.y, camera.zoom].join(":")}:${state.mode}`;
    const cached = baseLayers.get(surface);
    if (cached?.key === key) return cached.canvas;
    const background = cached?.canvas ?? document.createElement("canvas");
    background.width = Math.max(1, Math.round(p.width * ratio));
    background.height = Math.max(1, Math.round(p.height * ratio));
    const ctx = background.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = colors.canvas;
    ctx.fillRect(0, 0, p.width, p.height);
    ctx.strokeStyle = colors.grid;
    ctx.lineWidth = .7;
    ctx.beginPath();
    for (let x = 0; x < p.width; x += 32) { ctx.moveTo(x, 0); ctx.lineTo(x, p.height); }
    for (let y = 0; y < p.height; y += 32) { ctx.moveTo(0, y); ctx.lineTo(p.width, y); }
    ctx.stroke();
    newPath(ctx, data.boundary, p.pixel, true);
    ctx.fillStyle = colors.campus;
    ctx.fill();
    ctx.strokeStyle = colors.boundary;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    for (const ring of data.parks ?? []) {
      newPath(ctx, ring, p.pixel, true);
      ctx.fillStyle = colors.tree;
      ctx.fill();
    }
    for (const ring of data.water) {
      newPath(ctx, ring, p.pixel, true);
      ctx.fillStyle = colors.water;
      ctx.fill();
      ctx.strokeStyle = colors.waterEdge;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    for (const building of data.buildings) {
      newPath(ctx, building.ring, p.pixel, true);
      ctx.fillStyle = colors.building;
      ctx.fill();
      ctx.strokeStyle = colors.buildingLine;
      ctx.lineWidth = .55;
      ctx.stroke();
    }
    const bit = { walk: 1, bike: 2, car: 4 }[state.mode];
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const group of [false, true]) {
      ctx.beginPath();
      for (const [a, b, , forward, backward] of data.edges) {
        if (Boolean((forward | backward) & bit) !== group) continue;
        ctx.moveTo(...p.pixel(data.nodes[a].slice(1)));
        ctx.lineTo(...p.pixel(data.nodes[b].slice(1)));
      }
      ctx.strokeStyle = group ? colors.roadRim : colors.trail;
      ctx.globalAlpha = group ? .95 : .35;
      ctx.lineWidth = group ? between(p.scale * 4.2, 1, 4) : .75;
      ctx.stroke();
      if (group) {
        ctx.lineWidth = between(p.scale * 2.95, .55, 3);
        ctx.strokeStyle = colors.road;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.font = fit ? "11px system-ui, sans-serif" : "500 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const names = fit ? ["tower", "library", "gate-south", "gate-west", "gate-east-small"]
      : ["tower", "gate-west", "gate-east", "gate-south", "gate-east-small", "jingyuan", "science", "library", "teaching-2", "hall", "gym", "jiayuan", "dorm-35", "newsun"];
    const occupants = [];
    for (const place of data.places) {
      if (!names.includes(place.id) && !(p.scale > .9 && !fit)) continue;
      const label = place.id === "library" ? "图书馆" : place.id === "teaching-2" ? "二教" : place.name;
      const [x, y] = p.pixel(place.position);
      const half = ctx.measureText(label).width / 2;
      const box = [x - half - 5, y - 8, x + half + 5, y + 8];
      if (x < 10 || x > p.width - 10 || y < 10 || y > p.height - 10 || occupants.some(other => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1])) continue;
      occupants.push(box);
      ctx.lineWidth = 3.6;
      ctx.strokeStyle = colors.campus;
      ctx.strokeText(label, x, y);
      ctx.fillStyle = colors.ink;
      ctx.fillText(label, x, y);
    }
    if (data.water[0]) {
      const lake = data.water[0].reduce(([x,y], [a,b]) => [x+a/data.water[0].length, y+b/data.water[0].length], [0,0]);
      const [x,y] = p.pixel(lake);
      ctx.fillStyle = "#2f687c";
      ctx.font = fit ? "11px system-ui, sans-serif" : "600 13px system-ui, sans-serif";
      ctx.fillText("未名湖", x, y);
    }
    baseLayers.set(surface, { key, canvas: background });
    return background;
  }

  function drawMarker(ctx, point, label) {
    const [x, y] = point;
    ctx.beginPath();
    if (label === "起") ctx.arc(x, y, 10, 0, Math.PI * 2);
    else ctx.roundRect(x - 10, y - 10, 20, 20, 4);
    ctx.fillStyle = colors.ink;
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

  function renderMap(surface, algorithmId, fit = false) {
    if (!surface.clientWidth || !surface.clientHeight) return;
    const p = projection(surface, fit);
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = Math.round(p.width * ratio);
    const height = Math.round(p.height * ratio);
    if (surface.width !== width || surface.height !== height) {
      surface.width = width;
      surface.height = height;
    }
    const ctx = surface.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.drawImage(staticLayer(surface, p, fit, ratio), 0, 0, p.width, p.height);
    const computed = state.computed;
    const result = computed?.results.find(item => item.id === algorithmId);
    const px = (node) => p.pixel(computed.nodes[node].slice(1));
    if (result) {
      const count = Math.min(state.frame, result.trace.length);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const side of [0, 1]) {
        ctx.beginPath();
        for (let i = 0; i < count; i += 1) {
          const [node, parent, branch] = result.trace[i];
          if (branch !== side || parent < 0) continue;
          ctx.moveTo(...px(parent));
          ctx.lineTo(...px(node));
        }
        ctx.strokeStyle = side === 0 ? colors.forward : colors.reverse;
        ctx.lineWidth = fit ? 1.6 : 2.2;
        ctx.globalAlpha = count < result.trace.length ? .88 : .5;
        if (side) ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.globalAlpha = 1;
      if (count > 0 && count < result.trace.length) {
        const [node] = result.trace[count - 1];
        ctx.beginPath();
        ctx.arc(...px(node), fit ? 3.1 : 4.5, 0, Math.PI * 2);
        ctx.fillStyle = colors.forward;
        ctx.fill();
      }
      if (count >= result.trace.length && result.path.length > 1) {
        newPath(ctx, result.path.map(n => computed.nodes[n].slice(1)), p.pixel);
        ctx.strokeStyle = "#fffef5";
        ctx.lineWidth = fit ? 7.5 : 11;
        ctx.stroke();
        ctx.strokeStyle = colors.route;
        ctx.lineWidth = fit ? 4 : 6;
        ctx.stroke();
      }
    }
    if (byRole.start) drawMarker(ctx, computed ? px(computed.startNode) : p.pixel(byRole.start.point), "起");
    if (byRole.end) drawMarker(ctx, computed ? px(computed.endNode) : p.pixel(byRole.end.point), "终");
  }

  function draw() {
    if (state.view === "map") renderMap(canvas, state.algorithm);
    if (state.view === "compare") previewCanvases.forEach(surface => renderMap(surface, surface.dataset.panel, true));
    report();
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
    state.view = view;
    buttonGroup("view-group", "view", view);
    $("map-panel").hidden = view !== "map";
    $("comparison").hidden = view !== "compare";
    $("street").hidden = view !== "street";
    if (view === "street") {
      cancelAnimation();
      state.frame = longest();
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
    requestAnimationFrame(draw);
  }

  function pointFromEvent(event) {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function updateZoom(multiplier, point) {
    const initial = projection(canvas);
    const zoom = between(camera.zoom * multiplier, .65, 12);
    if (zoom === camera.zoom) return;
    const worldBefore = point ? initial.world(point) : null;
    camera.zoom = zoom;
    if (worldBefore) {
      const worldAfter = projection(canvas).world(point);
      camera.x += worldBefore[0] - worldAfter[0];
      camera.y += worldBefore[1] - worldAfter[1];
    }
    draw();
  }

  function mapPick(pixel) {
    const p = projection(canvas);
    const point = p.world(pixel);
    const nearest = data.places.map(place => ({ place, gap: distance(pixel, p.pixel(place.position)) }))
      .sort((a, b) => a.gap - b.gap)[0];
    if (nearest?.gap < 13) {
      choosePlace(state.picking, nearest.place);
      return;
    }
    const snapped = router.snap(data, ...point, state.mode);
    if (!snapped || snapped.distance > Math.min(48, 27 / p.scale)) {
      say("这个位置离可用道路较远。可以放大地图，点选一条道路附近。", true);
      return;
    }
    select(state.picking, { point: [snapped.x, snapped.y], label: data.edges[snapped.edge][6] || "地图选点" });
  }

  for (const role of ["start", "end"]) {
    const input = $(role + "-input");
    input.addEventListener("focus", () => { setPick(role); showSearch(role); });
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
      if (event.key === "Escape") { closeSearch(role); input.focus(); return; }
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
    $("map-caption").textContent = value === "car" ? "机动车通行以校方现场管理为准" : "在地图上拖动浏览，滚轮可缩放";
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
    if (!algoNames[value] || value === state.algorithm) return;
    state.algorithm = value;
    buttonGroup("algorithm-group", "algorithm", value);
    updateStreet();
    draw();
  });
  $("view-group").addEventListener("click", event => {
    const value = event.target.closest("[data-view]")?.dataset.view;
    if (!["map", "compare", "street"].includes(value) || value === state.view) return;
    setView(value);
  });
  $("replay").addEventListener("click", () => { if (state.animation) { cancelAnimation(); draw(); } else playSearch(); });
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
  $("zoom-fit").addEventListener("click", () => { camera.x = center[0]; camera.y = center[1]; camera.zoom = 1; draw(); });
  canvas.addEventListener("wheel", event => { event.preventDefault(); updateZoom(Math.exp(-event.deltaY * .0015), pointFromEvent(event)); }, { passive: false });
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    gesture = { id: event.pointerId, from: pointFromEvent(event), x: camera.x, y: camera.y, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointermove", event => {
    if (gesture?.id !== event.pointerId) return;
    const point = pointFromEvent(event);
    if (!gesture.moved && distance(point, gesture.from) < 4) return;
    gesture.moved = true;
    const { scale } = projection(canvas);
    camera.x = gesture.x - (point[0] - gesture.from[0]) / scale;
    camera.y = gesture.y + (point[1] - gesture.from[1]) / scale;
    draw();
  });
  canvas.addEventListener("pointerup", event => {
    if (gesture?.id !== event.pointerId) return;
    if (!gesture.moved) mapPick(pointFromEvent(event));
    gesture = null;
  });
  canvas.addEventListener("pointercancel", () => { gesture = null; });
  canvas.addEventListener("keydown", event => {
    const directions = { ArrowUp: [0,1], ArrowDown: [0,-1], ArrowLeft: [-1,0], ArrowRight: [1,0] };
    if (directions[event.key]) {
      event.preventDefault();
      camera.x += directions[event.key][0] * 30 / projection(canvas).scale;
      camera.y += directions[event.key][1] * 30 / projection(canvas).scale;
      draw();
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
  draw();
})();
