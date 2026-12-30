import type { Point } from './flight';
import { ROAD, type RoadNetwork } from './roads';

/** A way through the streets: its points, and how far each one is from the start. */
export interface Route {
  points: Point[];
  distances: number[];
  length: number;
}

/** The fastest way between two places. The first and last bit lead straight to the nearest crossing. */
export function findRoute({ nodes, edges }: RoadNetwork, from: Point, to: Point): Route {
  const nearest = ([x, , z]: Point) =>
    nodes.reduce((best, n, i) => (Math.hypot(n.x - x, n.z - z) < Math.hypot(nodes[best].x - x, nodes[best].z - z) ? i : best), 0);
  const start = nearest(from);
  const goal = nearest(to);
  const fastest = ROAD.ayalon.speed;
  const estimate = (n: number) => Math.hypot(nodes[n].x - nodes[goal].x, nodes[n].z - nodes[goal].z) / fastest;
  const cost = new Map([[start, 0]]);
  const previous = new Map<number, number>();
  const done = new Set<number>();
  const open = new Heap();
  open.push(start, estimate(start));
  for (let node = open.pop(); node !== undefined && node !== goal; node = open.pop()) {
    if (done.has(node)) continue;
    done.add(node);
    for (const e of nodes[node].edges) {
      const { a, b, length, kind } = edges[e];
      const next = a === node ? b : a;
      const total = cost.get(node)! + length / ROAD[kind].speed;
      if (total >= (cost.get(next) ?? Infinity)) continue;
      cost.set(next, total);
      previous.set(next, node);
      open.push(next, total + estimate(next));
    }
  }
  const way = [goal];
  while (way[0] !== start && previous.has(way[0])) way.unshift(previous.get(way[0])!);
  const points: Point[] = [from, ...way.map((n): Point => [nodes[n].x, nodes[n].y, nodes[n].z]), to];
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    distances.push(distances[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]));
  }
  return { points, distances, length: distances[distances.length - 1] };
}

/** Place and direction on a route, some metres from its start. */
export function routeAt({ points, distances, length }: Route, distance: number): { x: number; y: number; z: number; angle: number } {
  const d = Math.min(Math.max(distance, 0), length);
  let i = 1;
  while (i < points.length - 1 && distances[i] < d) i++;
  const [x0, y0, z0] = points[i - 1];
  const [x1, y1, z1] = points[i];
  const t = (d - distances[i - 1]) / Math.max(distances[i] - distances[i - 1], 0.001);
  return { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, z: z0 + (z1 - z0) * t, angle: Math.atan2(z0 - z1, x1 - x0) };
}

/** A list that always gives the item with the lowest priority first. */
class Heap {
  private readonly items: [item: number, priority: number][] = [];

  push(item: number, priority: number): void {
    const { items } = this;
    let i = items.push([item, priority]) - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent][1] <= items[i][1]) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }

  pop(): number | undefined {
    const { items } = this;
    const first = items[0];
    const last = items.pop();
    if (items.length === 0 || !last) return first?.[0];
    items[0] = last;
    for (let i = 0; ; ) {
      let least = i;
      for (const child of [2 * i + 1, 2 * i + 2]) if (child < items.length && items[child][1] < items[least][1]) least = child;
      if (least === i) return first[0];
      [items[least], items[i]] = [items[i], items[least]];
      i = least;
    }
  }
}
