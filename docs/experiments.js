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
      label: "校园寻路",
      title: "35 楼 → 第二教学楼",
      objective: "distance",
      mode: "walk",
      startPlace: "dorm-35",
      endPlace: "teaching-2"
    },
    {
      id: "hops",
      label: "路段与距离",
      title: "路段少，距离就短吗？",
      objective: "distance",
      mode: "walk",
      labels
    },
    {
      id: "time",
      label: "距离与时间",
      title: "路程短，用时就少吗？",
      objective: "time",
      mode: "walk",
      labels
    }
  ];

  function campusEndpoint(data, router, id, mode) {
    const place = data.places.find(candidate => candidate.id === id);
    if (!place) throw new RangeError("Experiment place not found: " + id);
    const best = router.snapPlace(data, place, mode);
    if (!best) throw new RangeError("Experiment place has no nearby walkable edge: " + id);
    return best;
  }

  const directEdge = smallGraph.edges.findIndex(([from, to]) => from === 0 && to === 4);
  const defaultLength = smallGraph.edges[directEdge][2];

  function withDirectRoad(meters) {
    if (!Number.isFinite(meters) || meters <= 0) throw new RangeError("Invalid direct road length");
    if (meters === defaultLength) return smallGraph;
    const edges = smallGraph.edges.slice();
    edges[directEdge] = edges[directEdge].slice();
    edges[directEdge][2] = meters;
    return { nodes: smallGraph.nodes, edges };
  }

  function run(data, router, id, meters = defaultLength, route) {
    const scenario = (id === "campus" && route) || cases.find(item => item.id === id);
    if (!scenario) throw new RangeError("Unknown routing experiment: " + id);
    const { mode, objective, startPlace, endPlace } = scenario;
    const graph = startPlace ? data : withDirectRoad(meters);
    const [start, end] = startPlace
      ? [startPlace, endPlace].map(place => campusEndpoint(data, router, place, mode))
      : [{ node: 0 }, { node: 4 }];
    return { scenario, graph, start, end, ...router.compute(graph, { start, end, mode, objective }) };
  }

  const experiments = { cases, smallGraph, defaultLength, run };
  if (typeof module === "object" && module.exports) module.exports = experiments;
  else root.YanyuanExperiments = experiments;
})(globalThis);
