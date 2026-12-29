import { Random } from './random';
import { lerp, smoothstep, valueNoise } from './noise';
import { coastX, inland, settlementFraction, type Terrain } from './terrain';
import { CENTRAL_PARK, SETTLEMENTS } from './world';

export type RoadClass = 'street' | 'avenue' | 'highway';

export const ROAD: Record<RoadClass, { width: number; lanes: readonly number[]; speed: number }> = {
  // Lanes are the distances of each lane's centre from the middle of the road.
  street: { width: 9, lanes: [2.2], speed: 11 },
  avenue: { width: 17, lanes: [2.4, 6], speed: 15 },
  highway: { width: 24, lanes: [3.6, 8], speed: 25 },
};

export interface RoadNode {
  x: number;
  y: number;
  z: number;
  edges: number[];
}

export interface RoadEdge {
  a: number;
  b: number;
  kind: RoadClass;
  /** 0 for north-south roads, 1 for east-west roads. */
  axis: 0 | 1;
  length: number;
}

/** A city block, bounded by four roads. Corners run clockwise seen from above. */
export interface Block {
  corners: [number, number][];
  /** Settlement index. */
  settlement: number;
}

export interface RoadNetwork {
  nodes: RoadNode[];
  edges: RoadEdge[];
  blocks: Block[];
}

const SEED = 101;
const AVENUE_EVERY = 5;

function spacedLines(from: number, to: number, min: number, max: number, rng: Random): number[] {
  const lines: number[] = [];
  for (let v = from; v <= to; v += rng.range(min, max)) lines.push(v);
  return lines;
}

const nearestIndex = (lines: number[], target: number) =>
  lines.reduce((best, v, i) => (Math.abs(v - target) < Math.abs(lines[best] - target) ? i : best), 0);

/** Bends the regular street grid so that it follows the coast and feels organic. */
function warp(u: number, v: number): [number, number] {
  const coastal = 1 - smoothstep(-3600, 1200, u);
  const x = u + (coastX(v) + 4100) * coastal + (valueNoise(u / 2300, v / 2300, 61) - 0.5) * 260;
  const z = v + (valueNoise(u / 2100, v / 2100, 62) - 0.5) * 300;
  return [x, z];
}

/** Moves every side of a convex quad inwards by its own distance. */
function insetQuad(q: [number, number][], insets: number[]): [number, number][] {
  const lines = q.map((p, i) => {
    const n = q[(i + 1) % 4];
    const length = Math.hypot(n[0] - p[0], n[1] - p[1]);
    const dx = (n[0] - p[0]) / length;
    const dz = (n[1] - p[1]) / length;
    // Corners are clockwise with x right and z down, so the inside is at (-dz, dx).
    return { x: p[0] - dz * insets[i], z: p[1] + dx * insets[i], dx, dz };
  });
  return lines.map((line, i) => {
    const prev = lines[(i + 3) % 4];
    const cross = prev.dx * line.dz - prev.dz * line.dx;
    const t = ((line.x - prev.x) * line.dz - (line.z - prev.z) * line.dx) / cross;
    return [prev.x + prev.dx * t, prev.z + prev.dz * t];
  });
}

export function buildRoads(terrain: Terrain): RoadNetwork {
  const rng = new Random(SEED);
  const us = spacedLines(-5200, 19000, 95, 165, rng);
  const vs = spacedLines(-21000, 21000, 85, 140, rng);
  const highwayCol = nearestIndex(us, 1500);
  const highwayRow = nearestIndex(vs, 0);
  const columnClass = (c: number): RoadClass =>
    c === highwayCol ? 'highway' : (c - highwayCol) % AVENUE_EVERY === 0 ? 'avenue' : 'street';
  const rowClass = (r: number): RoadClass =>
    r === highwayRow ? 'highway' : (r - highwayRow) % AVENUE_EVERY === 0 ? 'avenue' : 'street';

  const cols = us.length;
  const rows = vs.length;
  const position: [number, number][] = new Array(cols * rows);
  const urban = new Int8Array(cols * rows).fill(-1);
  const present = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const [x, z] = warp(us[c], vs[r]);
      position[i] = [x, z];
      const s = inland(x, z);
      if (s > 230) urban[i] = SETTLEMENTS.findIndex((t) => settlementFraction(t, x, z) < 1);
      const onHighway = (c === highwayCol || r === highwayRow) && s > 230;
      present[i] = urban[i] >= 0 || onHighway ? 1 : 0;
    }
  }

  // No roads cross the central park, except the highway.
  const inPark = (i: number) =>
    Math.abs(position[i][0] - CENTRAL_PARK.x) < CENTRAL_PARK.halfX &&
    Math.abs(position[i][1] - CENTRAL_PARK.z) < CENTRAL_PARK.halfZ;
  const isOpen = (i: number, j: number, kind: RoadClass) => kind === 'highway' || !(inPark(i) && inPark(j));

  // Merge some neighbouring blocks into larger ones by leaving out the street between them.
  const blocks: Block[] = [];
  const removed = new Set<number>(); // Node index of the northern end of a removed column edge.
  const isBlock = (r: number, c: number) =>
    r + 1 < rows &&
    c + 1 < cols &&
    [0, 1, cols, cols + 1].every((offset) => urban[r * cols + c + offset] >= 0);
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      if (!isBlock(r, c)) continue;
      let end = c + 1;
      const nearPark = [0, cols].some((row) => [c, end, end + 1].some((col) => inPark(r * cols + row + col)));
      if (columnClass(end) === 'street' && !nearPark && isBlock(r, end) && rng.chance(0.2)) {
        removed.add(r * cols + end);
        end++;
      }
      const quad = [r * cols + c, r * cols + end, (r + 1) * cols + end, (r + 1) * cols + c];
      const sides = [rowClass(r), columnClass(end), rowClass(r + 1), columnClass(c)];
      const insets = sides.map((kind, i) => (isOpen(quad[i], quad[(i + 1) % 4], kind) ? ROAD[kind].width / 2 : 0));
      const corners = insetQuad(quad.map((i) => position[i]), insets);
      blocks.push({ corners, settlement: urban[r * cols + c] });
      c = end - 1;
    }
  }

  // Links between neighbouring grid points.
  const links: { a: number; b: number; kind: RoadClass; axis: 0 | 1 }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!present[i]) continue;
      const linked = (j: number, kind: RoadClass) =>
        present[j] && isOpen(i, j, kind) && (kind === 'highway' || (urban[i] >= 0 && urban[j] >= 0));
      if (r + 1 < rows && linked(i + cols, columnClass(c)) && !removed.has(i)) {
        links.push({ a: i, b: i + cols, kind: columnClass(c), axis: 0 });
      }
      if (c + 1 < cols && linked(i + 1, rowClass(r))) {
        links.push({ a: i, b: i + 1, kind: rowClass(r), axis: 1 });
      }
    }
  }

  // Keep only the part connected to the main highway junction.
  const neighbours = new Map<number, number[]>();
  for (const { a, b } of links) {
    neighbours.set(a, [...(neighbours.get(a) ?? []), b]);
    neighbours.set(b, [...(neighbours.get(b) ?? []), a]);
  }
  const start = highwayRow * cols + highwayCol;
  const nodeOf = new Map<number, number>([[start, 0]]);
  const queue = [start];
  for (const i of queue) {
    for (const j of neighbours.get(i) ?? []) {
      if (nodeOf.has(j)) continue;
      nodeOf.set(j, queue.length);
      queue.push(j);
    }
  }
  const nodes: RoadNode[] = queue.map((i) => {
    const [x, z] = position[i];
    return { x, y: terrain.heightAt(x, z), z, edges: [] };
  });
  const edges: RoadEdge[] = [];
  for (const link of links) {
    const a = nodeOf.get(link.a);
    const b = nodeOf.get(link.b);
    if (a === undefined || b === undefined) continue;
    const length = Math.hypot(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
    nodes[a].edges.push(edges.length);
    nodes[b].edges.push(edges.length);
    edges.push({ a, b, kind: link.kind, axis: link.axis, length });
  }
  return { nodes, edges, blocks };
}

/** Point on a straight road, `t` in [0, 1] from a to b. */
export const alongEdge = (net: RoadNetwork, edge: RoadEdge, t: number): [number, number] => [
  lerp(net.nodes[edge.a].x, net.nodes[edge.b].x, t),
  lerp(net.nodes[edge.a].z, net.nodes[edge.b].z, t),
];
