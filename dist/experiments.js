(function (root) {
  "use strict";

  const smallGraph = {
    nodes: [[0, 0, 0], [1, 0, 27], [2, 45, 27], [3, 35, -16], [4, 70, 0]],
    edges: [
      [0, 1, 30, 1, 0, "footway", "上支路"],
      [1, 2, 50, 1, 0, "footway", "上支路"],
      [2, 4, 44, 1, 0, "footway", "上支路"],
      [0, 4, 105, 1, 0, "footway", "直达路"],
      [0, 3, 40, 1, 0, "steps", "台阶近路"],
      [3, 4, 40, 1, 0, "steps", "台阶近路"]
    ]
  };
  const labels = ["起点", "A", "B", "C", "终点"];
  const cases = [
    {
      id: "campus",
      label: "燕园同图对照",
      title: "35楼到第二教学楼",
      objective: "distance",
      mode: "walk",
      startPlace: "dorm-35",
      endPlace: "teaching-2"
    },
    {
      id: "hops",
      label: "路段数与距离",
      title: "走的路段少，路线就短吗？",
      objective: "distance",
      mode: "walk",
      labels
    },
    {
      id: "time",
      label: "距离与用时",
      title: "最近的路一定最快吗？",
      objective: "time",
      mode: "walk",
      labels
    }
  ];

  function campusEndpoint(data, router, id, mode) {
    const place = data.places.find(candidate => candidate.id === id);
    if (!place) throw new RangeError("Experiment place not found: " + id);
    const points = place.anchors?.length ? place.anchors : [place.position];
    let best = null;
    for (const [x, y] of points) {
      const snapped = router.snap(data, x, y, mode);
      if (snapped && (!best || snapped.distance < best.distance)) best = snapped;
    }
    if (!best || best.distance > 42) throw new RangeError("Experiment place has no nearby walkable edge: " + id);
    return best;
  }

  function run(data, router, id) {
    const scenario = cases.find(item => item.id === id);
    if (!scenario) throw new RangeError("Unknown routing experiment: " + id);
    const { mode, objective, startPlace, endPlace } = scenario;
    const graph = startPlace ? data : smallGraph;
    const [start, end] = startPlace
      ? [startPlace, endPlace].map(place => campusEndpoint(data, router, place, mode))
      : [{ node: 0 }, { node: 4 }];
    return { scenario, graph, start, end, ...router.compute(graph, { start, end, mode, objective }) };
  }

  const experiments = { cases, smallGraph, run };
  if (typeof module === "object" && module.exports) module.exports = experiments;
  else root.YanyuanExperiments = experiments;
})(globalThis);
