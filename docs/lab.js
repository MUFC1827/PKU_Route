(() => {
  "use strict";

  const exact = ["dijkstra", "astar", "bidirectional", "alt"];
  const order = [...exact, "bfs", "dfs"];
  const structures = {
    dijkstra: "最小堆", astar: "最小堆 · g + h", bidirectional: "双向最小堆",
    alt: "地标下界 · 最小堆", bfs: "队列", dfs: "栈"
  };
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
  const integer = new Intl.NumberFormat("zh-CN");
  const round = value => Number.isFinite(value) ? number.format(value) : "—";

  function create(root, data, router, algorithms, presets, openMap) {
    const get = id => root.querySelector(`#${id}`);
    const canvas = get("lab-graph");
    const tabs = get("lab-cases");
    const rows = get("lab-rows");
    const play = get("lab-play");
    const step = get("lab-step");
    const range = get("lab-range");
    const progress = get("lab-progress");
    const mapButton = get("lab-open-map");
    const experiments = window.YanyuanExperiments;
    const method = get("trace-method");
    for (const id of order) method.add(new Option(algorithms[id].name + " · " + structures[id], id));
    method.addEventListener("change", () => switchMethod(method.value));
    function switchMethod(id) {
      const resume = Boolean(playing);
      changeAlgorithm(id);
      if (resume) toggle();
    }
    const routes = get("route-select");
    const speed = get("lab-speed");
    const campusRoutes = presets.map(([, startPlace, endPlace], index) => {
      const names = [startPlace, endPlace].map(id => data.places.find(p => p.id === id).name.replace("北京大学图书馆东侧", "图书馆"));
      const title = index ? names.join(" → ") : experiments.cases[0].title;
      routes.add(new Option(title, index));
      return { ...experiments.cases[0], title, startPlace, endPlace };
    });
    routes.addEventListener("change", () => {
      cache.delete("campus");
      choose("campus", selected.id);
    });
    const direct = get("direct-length");
    direct.value = experiments.defaultLength;
    const cache = new Map();
    let active, selected, frame, backdrop, playing = 0;

    function getRun(id) {
      if (!cache.has(id)) cache.set(id, experiments.run(data, router, id, Number(direct.value), campusRoutes[routes.value]));
      return cache.get(id);
    }

    function finding(run) {
      const { scenario, results } = run;
      const baseline = results.find(item => item.id === "dijkstra");
      if (scenario.id === "campus") {
        const landmark = results.find(item => item.id === "alt");
        const saved = 100 * (1 - landmark.trace.length / baseline.trace.length);
        return saved > 0 ? `地标 A* 与 Dijkstra 路程相同，少展开 ${round(saved)}%。` : `四种带权算法的最短路均为 ${round(baseline.distance)} 米。`;
      }
      if (scenario.id === "hops") {
        const bfs = results.find(item => item.id === "bfs");
        if (bfs.distance === baseline.distance) return `直达路 ${round(bfs.distance)} 米，路段最少、距离最短。`;
        return `BFS 少走 ${baseline.hops - bfs.hops} 段，却多走 ${round(bfs.distance - baseline.distance)} 米。`;
      }
      const shortest = getRun("hops").results.find(item => item.id === "dijkstra");
      if (shortest.seconds === baseline.seconds) return `直达路同时最短、最快，预计 ${round(baseline.seconds)} 秒。`;
      return `最快路线多走 ${round(baseline.distance - shortest.distance)} 米，预计省 ${round(shortest.seconds - baseline.seconds)} 秒。`;
    }

    function stop() {
      if (playing) cancelAnimationFrame(playing);
      playing = 0;
    }

    function changeAlgorithm(id) {
      stop();
      selected = active.results.find(item => item.id === id);
      method.value = id;
      get("lab-reverse").hidden = id !== "bidirectional";
      frame = selected.trace.length;
      get("stat-distance").textContent = round(selected.distance);
      get("stat-time").textContent = round(selected.seconds);
      get("stat-count").textContent = integer.format(frame);
      for (const row of rows.rows) {
        const current = row.dataset.algorithm === id;
        row.dataset.selected = String(current);
        row.querySelector("button").setAttribute("aria-pressed", String(current));
      }
      draw();
    }

    function choose(id, algorithm = "dijkstra") {
      stop();
      active = getRun(id);
      backdrop = null;
      const { scenario, results } = active;
      for (const button of tabs.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button.dataset.case === id));
      get("lab-case-title").textContent = scenario.title;
      routes.hidden = !scenario.startPlace;
      get("lab-case-title").classList.toggle("sr-only", !!scenario.startPlace);
      get("lab-compare").hidden = !scenario.startPlace;
      mapButton.hidden = !scenario.startPlace;
      get("road-editor").hidden = Boolean(scenario.startPlace);
      get("direct-value").textContent = direct.value + " 米";
      const weighted = results.filter(item => exact.includes(item.id));
      const agree = weighted.every(item => Math.abs(item.cost - weighted[0].cost) <= 1e-6);
      get("lab-check").textContent = agree ? "带权最优值一致" : "带权结果有差异";
      const maxExpanded = Math.max(...results.map(result => result.trace.length));
      const fragment = document.createDocumentFragment();
      for (const algorithm of order) {
        const result = results.find(item => item.id === algorithm);
        const row = document.createElement("tr");
        row.dataset.algorithm = algorithm;
        const name = document.createElement("th");
        name.scope = "row";
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = algorithm === "alt" ? "地标 A*" : algorithms[algorithm].name;
        button.title = algorithms[algorithm].summary;
        row.addEventListener("click", () => {
          switchMethod(algorithm);
          if (canvas.getBoundingClientRect().bottom < 120) canvas.scrollIntoView({ block: "center" });
        });
        name.append(button);
        row.append(name);
        for (const value of [round(result.distance), round(result.seconds), result.hops, integer.format(result.trace.length)]) {
          const cell = document.createElement("td");
          cell.textContent = value;
          row.append(cell);
        }
        const metric = row.lastElementChild;
        metric.className = "lab-expanded";
        metric.style.setProperty("--share", (100 * result.trace.length / maxExpanded) + "%");
        fragment.append(row);
      }
      rows.replaceChildren(fragment);
      get("lab-finding").textContent = agree ? finding(active) : "请复核路网和边权。";
      changeAlgorithm(algorithm);
    }

    function projectFor(run, width, height) {
      const points = new Set([run.startNode, run.endNode]);
      for (const { trace, path } of run.results) {
        for (const [node] of trace) points.add(node);
        for (const node of path) points.add(node);
      }
      const world = Array.from(points, index => run.nodes[index].slice(1));
      const xs = world.map(point => point[0]), ys = world.map(point => point[1]);
      const west = Math.min(...xs), east = Math.max(...xs), south = Math.min(...ys), north = Math.max(...ys);
      const margin = run.scenario.labels ? 42 : 22;
      const scale = Math.min(Math.max(1, width - margin * 2) / Math.max(east - west, 1),
        Math.max(1, height - margin * 2) / Math.max(north - south, 1));
      return ([x, y]) => [width / 2 + (x - (west + east) / 2) * scale, height / 2 - (y - (south + north) / 2) * scale];
    }

    function polyline(ctx, points, project, closed = false) {
      points.forEach((point, i) => {
        if (i) ctx.lineTo(...project(point));
        else ctx.moveTo(...project(point));
      });
      if (closed) ctx.closePath();
    }

    function campusBackdrop(ctx, run, project) {
      const { graph } = run;
      ctx.beginPath();
      polyline(ctx, graph.overviewBoundary, project, true);
      ctx.fillStyle = "#f5f1e9";
      ctx.fill();
      for (const [rings, ink] of [[graph.parks, "#d7e8d2"], [graph.water, "#b2d3df"], [graph.buildings.map(building => building.ring), "#dcdedb"]]) {
        ctx.beginPath();
        for (const ring of rings) polyline(ctx, ring, project, true);
        ctx.fillStyle = ink;
        ctx.fill();
      }
      ctx.beginPath();
      for (const index of graph.overviewMapEdges) {
        const [a, b] = graph.edges[index];
        polyline(ctx, [graph.nodes[a].slice(1), graph.nodes[b].slice(1)], project);
      }
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2.4;
      ctx.stroke();
      const endpoints = [run.startNode, run.endNode].map(id => project(run.nodes[id].slice(1)));
      const occupied = endpoints.map(([x,y]) => [x-20,y-20,x+20,y+20]);
      const { clientWidth: w, clientHeight: h } = canvas;
      ctx.font = "500 12px Microsoft YaHei, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const place of data.places) {
        if (place.kind === "宿舍" || [run.scenario.startPlace, run.scenario.endPlace].includes(place.id)) continue;
        const [x,y] = project(place.position);
        const nearRoute = run.results[0].path.some(id => {
          const [px,py] = project(run.nodes[id].slice(1));
          return Math.abs(x-px)<50 && Math.abs(y-py)<17;
        });
        if (nearRoute) continue;
        const label = place.name.replace("北京大学图书馆东侧", "图书馆");
        const r = ctx.measureText(label).width / 2;
        if (x-r<10 || x+r>w-10 || y<20 || y>h-46) continue;
        if (occupied.some(([l,t,b,m]) => x+r+14>l && x-r-14<b && y+18>t && y-18<m)) continue;
        occupied.push([x-r-15,y-15,x+r+15,y+15]);
        ctx.strokeStyle = "#ffffffed";
        ctx.lineWidth = 3;
        ctx.strokeText(label,x,y);
        ctx.fillStyle = "#646b68";
        ctx.fillText(label,x,y);
      }
    }

    function teachingBackdrop(ctx, run, project) {
      ctx.font = "12px system-ui, sans-serif";
      ctx.textAlign = "center";
      for (const [a, b, meters, , , kind] of run.graph.edges) {
        const [x1, y1] = project(run.nodes[a].slice(1));
        const [x2, y2] = project(run.nodes[b].slice(1));
        const theta = Math.atan2(y2 - y1, x2 - x1);
        const tipX = x1 + (x2 - x1) * .64, tipY = y1 + (y2 - y1) * .64;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.strokeStyle = "#ad9b93";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - 8 * Math.cos(theta - .43), tipY - 8 * Math.sin(theta - .43));
        ctx.lineTo(tipX - 8 * Math.cos(theta + .43), tipY - 8 * Math.sin(theta + .43));
        ctx.fillStyle = "#ad9b93";
        ctx.fill();
        ctx.fillStyle = "#645354";
        const vertical = Math.abs(x2 - x1) < 1;
        const unit = run.scenario.objective === "time" ? "s" : "m";
        const value = unit === "s" ? round(router.travelSeconds(meters, run.mode, kind)) : meters;
        const label = `${value} ${unit}${kind === "steps" ? " 台阶" : ""}`;
        const diagonal = !vertical && y1 !== y2;
        const textX = (x1 + x2) / 2 + (vertical ? 26 : diagonal && kind !== "steps" ? 18 : 0);
        const textY = (y1 + y2) / 2 + (kind === "steps" ? 31 : -14);
        ctx.lineWidth = 4;
        ctx.strokeStyle = "#f1eee8";
        ctx.strokeText(label, textX, textY);
        ctx.fillText(label, textX, textY);
      }
    }

    function makeBackdrop(width, height, ratio) {
      const project = projectFor(active, width, height);
      const layer = document.createElement("canvas");
      layer.width = canvas.width;
      layer.height = canvas.height;
      const ctx = layer.getContext("2d");
      ctx.scale(ratio, ratio);
      ctx.fillStyle = "#f1eee8";
      ctx.fillRect(0, 0, width, height);
      if (active.scenario.labels) teachingBackdrop(ctx, active, project);
      else campusBackdrop(ctx, active, project);
      return { layer, project, width, height, ratio };
    }

    function draw() {
      if (!selected) return;
      const limit = selected.trace.length;
      const last = selected.trace[frame - 1];
      const names = active.scenario.labels;
      const event = get("trace-state");
      if (names) {
        const visits = selected.trace.slice(0, frame).map(([node, , side]) => (side ? "逆 " : "") + names[node]);
        event.textContent = visits.length ? "展开顺序　" + visits.join("、") : "等待展开";
      } else {
        event.textContent = frame === limit ? "搜索完成" : frame ? `已展开 ${frame} 次` : "等待展开";
      }
      range.max = limit;
      range.value = frame;
      progress.textContent = `${integer.format(frame)} / ${integer.format(limit)}`;
      play.textContent = playing ? "暂停" : frame && frame < limit ? "继续" : "播放";
      play.classList.toggle("playing", Boolean(playing));
      range.style.setProperty("--progress", (limit ? frame / limit * 100 : 0) + "%");
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (!backdrop || backdrop.width !== width || backdrop.height !== height || backdrop.ratio !== ratio) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        backdrop = makeBackdrop(width, height, ratio);
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.drawImage(backdrop.layer, 0, 0, width, height);
      const { project } = backdrop;
      const point = index => active.nodes[index].slice(1);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const side of [0, 1]) {
        ctx.beginPath();
        for (let i = 0; i < frame; i++) {
          const [node, parent, branch] = selected.trace[i];
          if (parent >= 0 && branch === side) polyline(ctx, [point(parent), point(node)], project);
        }
        ctx.strokeStyle = side ? "#927641" : "#327da5";
        ctx.globalAlpha = .8;
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (frame >= limit) {
        ctx.beginPath();
        polyline(ctx, selected.path.map(point), project);
        ctx.strokeStyle = "#fffcf7";
        ctx.lineWidth = 7.5;
        ctx.stroke();
        ctx.strokeStyle = "#aa273d";
        ctx.lineWidth = 4.5;
        ctx.stroke();
      }
      const labels = active.scenario.labels;
      const markers = labels ? labels.map((label, index) => [index, label]) : [[active.startNode, "起"], [active.endNode, "终"]];
      ctx.font = "600 12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const [node, label] of markers) {
        const [x, y] = project(point(node));
        const endpoint = node === active.startNode || node === active.endNode;
        ctx.beginPath();
        ctx.arc(x, y, 14, 0, Math.PI * 2);
        ctx.fillStyle = endpoint ? (node === active.startNode ? "#137866" : "#aa273d") : "#fffcf7";
        ctx.fill();
        ctx.strokeStyle = endpoint ? "#fffcf7" : "#917d73";
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.fillStyle = endpoint ? "#ffffff" : "#4e3c40";
        ctx.fillText(label, x, y);
      }
      if (last && frame < limit) {
        const [x, y] = project(point(last[0]));
        ctx.beginPath();
        ctx.arc(x, y, labels ? 18 : 6, 0, Math.PI * 2);
        ctx.strokeStyle = last[2] ? "#927641" : "#296681";
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }

    function toggle() {
      if (playing) { stop(); draw(); return; }
      const limit = selected.trace.length;
      if (!limit) return;
      if (frame >= limit) frame = 0;
      const start = frame;
      const begin = performance.now();
      const interval = (active.scenario.labels ? 950 : Math.min(16000, Math.max(5500, limit * 17)) / limit) / Number(speed.value);
      function advance(now) {
        frame = Math.min(limit, start + Math.floor((now - begin) / interval));
        playing = frame < limit ? requestAnimationFrame(advance) : 0;
        draw();
      }
      playing = requestAnimationFrame(advance);
      draw();
    }

    for (const scenario of experiments.cases) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.case = scenario.id;
      button.textContent = scenario.label;
      button.addEventListener("click", () => choose(scenario.id));
      tabs.append(button);
    }
    play.addEventListener("click", toggle);
    get("lab-reset").addEventListener("click", () => { stop(); frame = 0; draw(); });
    speed.addEventListener("change", () => { if (playing) { stop(); toggle(); } });
    get("lab-compare").addEventListener("click", () => openMap(active.scenario, selected.id, true));
    step.addEventListener("click", () => {
      stop();
      frame = frame >= selected.trace.length ? 1 : frame + 1;
      draw();
    });
    range.addEventListener("input", () => { stop(); frame = Number(range.value); draw(); });
    function changeLength() {
      cache.delete("hops");
      cache.delete("time");
      choose(active.scenario.id, selected.id);
    }
    direct.addEventListener("input", changeLength);
    get("reset-length").addEventListener("click", () => {
      direct.value = experiments.defaultLength;
      changeLength();
    });
    mapButton.addEventListener("click", () => openMap(active.scenario, selected.id));
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(draw).observe(canvas);
    choose(experiments.cases[0].id);
    return { draw, currentRoute: () => active.scenario.startPlace ? active.scenario : null, hide() { stop(); } };
  }

  window.YanyuanLab = { create };
})();
