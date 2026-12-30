import { Random } from './random';
import { clamp, lerp, smoothstep, valueNoise } from './noise';
import { coastX, inland, inRiverPark, smoothCoastX, type Terrain, urbanFraction } from './terrain';
import { JAFFA_HILL, LANDMARKS } from './world';

export type RoadClass = 'street' | 'avenue' | 'boulevard' | 'highway' | 'ayalon';

/** Lanes are the distances of each lane's centre from the middle of the road. */
export const ROAD: Record<RoadClass, { width: number; lanes: readonly number[]; speed: number }> = {
  /** Two lanes with room to park on both sides. */
  street: { width: 13.4, lanes: [2.2], speed: 10 },
  avenue: { width: 17, lanes: [2.4, 6], speed: 14 },
  /** Trees grow on a wide strip in the middle. */
  boulevard: { width: 26, lanes: [6.4, 10], speed: 13 },
  highway: { width: 24, lanes: [3.6, 8], speed: 23 },
  /** The Ayalon highway, with a railway between its two halves. */
  ayalon: { width: 52, lanes: [10.5, 14.1, 17.7, 21.3], speed: 26 },
};

export interface RoadNode {
  x: number;
  y: number;
  z: number;
  edges: number[];
  /** Traffic cannot cross the middle here, only go straight on or turn right. */
  divided: boolean;
}

export interface RoadEdge {
  a: number;
  b: number;
  kind: RoadClass;
  /** 0 for roads along the coast, 1 for roads leading inland. */
  axis: 0 | 1;
  length: number;
  /** A ramp or bridge: its height runs straight from node to node instead of following the ground. */
  elevated: boolean;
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
  /** Middle of the railway, north to south. */
  railway: [x: number, z: number][];
}

const SEED = 101;
const MAJOR_EVERY = 5;
const BRIDGE_HEIGHT = 7.5;

/** The street grid is turned to run along the coast. */
export const TURN = (18 * Math.PI) / 180;
const COS = Math.cos(TURN);
const SIN = Math.sin(TURN);
/** Average position of the coast in grid coordinates. */
const COAST_U = -1600;
const HIGHWAY_U = 1330;
const HIGHWAY_V = -1450;

/** Approximate grid coordinates: u leads inland and v runs south along the coast. */
export const toGrid = (x: number, z: number): [u: number, v: number] => [x * COS + z * SIN, z * COS - x * SIN];

/** The opposite of `toGrid`. */
export const fromGrid = (u: number, v: number): [x: number, z: number] => [u * COS - v * SIN, u * SIN + v * COS];

function turned(u: number, v: number): [number, number] {
  // Far inland the grid gradually turns back to north.
  const t = clamp((u - 4500) / 4000, 0, 1);
  const bent = Math.min(u, 4500) + 4000 * (t - t ** 3 + t ** 4 / 2);
  return [u * COS - v * SIN * (1 - smoothstep(0, 1, t)), v * COS + bent * SIN];
}

/** Where the coast crosses a row of the grid. */
function coastU(v: number): number {
  let u = COAST_U;
  for (let i = 0; i < 6; i++) {
    const [x, z] = turned(u, v);
    u += (coastX(z) - x) * COS;
  }
  return u;
}

function warp(u: number, v: number, coast: number): [number, number] {
  const coastal = 1 - smoothstep(-1300, 1000, u);
  const loose = smoothstep(-1300, -300, u) * smoothstep(0, 700, Math.abs(u - HIGHWAY_U));
  const [x, z] = turned(u + (coast - COAST_U) * coastal, v);
  return [
    x + (valueNoise(u / 1900, v / 1900, 61) - 0.5) * 150 * loose,
    z + (valueNoise(u / 1700, v / 1700, 62) - 0.5) * 170 * loose,
  ];
}

function spacedLines(from: number, to: number, min: number, max: number, rng: Random): number[] {
  const lines: number[] = [];
  for (let v = from; v <= to; v += rng.range(min, max)) lines.push(v);
  return lines;
}

const nearestIndex = (lines: number[], target: number) =>
  lines.reduce((best, v, i) => (Math.abs(v - target) < Math.abs(lines[best] - target) ? i : best), 0);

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

/** Places that have no regular street grid. */
function isReserved(x: number, z: number): boolean {
  const { azrieli, roundTower, powerStation } = LANDMARKS;
  const within = (place: { x: number; z: number }, radius: number) => Math.hypot(x - place.x, z - place.z) < radius;
  return (
    within(JAFFA_HILL, JAFFA_HILL.radius + 45) ||
    within(powerStation, powerStation.clear + 40) ||
    within(azrieli, azrieli.clear) ||
    within(roundTower, roundTower.clear + 45)
  );
}

export function buildRoads(terrain: Terrain): RoadNetwork {
  const rng = new Random(SEED);
  const us = spacedLines(COAST_U + 168, 11_800, 92, 150, rng);
  const vs = spacedLines(-12_400, 14_000, 84, 130, rng);
  const main = nearestIndex(us, HIGHWAY_U);
  const cross = nearestIndex(vs, HIGHWAY_V);
  const modulo = (n: number, m: number) => ((n % m) + m) % m;
  const columnClass = (c: number): RoadClass => {
    if (c === main) return 'ayalon';
    if (c === 0) return 'avenue';
    if (modulo(c - main, MAJOR_EVERY) !== 0) return 'street';
    return modulo(c - main, MAJOR_EVERY * 2) === 0 ? 'boulevard' : 'avenue';
  };
  const rowClass = (r: number, c: number): RoadClass => {
    if (r === cross) return c >= main ? 'highway' : 'boulevard';
    if (modulo(r - cross, MAJOR_EVERY) !== 0) return 'street';
    return modulo(r - cross, MAJOR_EVERY * 3) === 0 ? 'boulevard' : 'avenue';
  };

  const cols = us.length;
  const rows = vs.length;
  const position: [number, number][] = new Array(cols * rows);
  const urban = new Int8Array(cols * rows).fill(-1);
  const present = new Uint8Array(cols * rows);
  const park = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const coast = coastU(vs[r]);
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const [x, z] = warp(us[c], vs[r], coast);
      position[i] = [x, z];
      if (inland(x, z) < 120) continue;
      if (!isReserved(x, z)) {
        const { fraction, settlement } = urbanFraction(x, z);
        if (fraction < 1) urban[i] = settlement;
      }
      park[i] = inRiverPark(x, z) ? 1 : 0;
      present[i] = urban[i] >= 0 || c === main || (r === cross && c >= main) ? 1 : 0;
    }
  }

  /** Whether the road from grid point i to its neighbour j is built at all. */
  const isOpen = (i: number, j: number, kind: RoadClass, axis: 0 | 1): boolean => {
    // Only main roads cross the river and its park.
    if (park[i] && park[j]) return axis === 0 ? kind !== 'street' : kind === 'highway';
    // The highway has few entrances.
    const besideMain = axis === 1 && (i % cols === main || j % cols === main);
    return !(besideMain && kind === 'street' && modulo(Math.floor(i / cols) - cross, MAJOR_EVERY) !== 2);
  };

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
      const special = [0, cols].some((row) =>
        [c, end, end + 1].some((col) => park[r * cols + row + col] || col === main),
      );
      if (columnClass(end) === 'street' && !special && isBlock(r, end) && rng.chance(0.14)) {
        removed.add(r * cols + end);
        end++;
      }
      const quad = [r * cols + c, r * cols + end, (r + 1) * cols + end, (r + 1) * cols + c];
      const sides: [RoadClass, 0 | 1][] = [
        [rowClass(r, c), 1],
        [columnClass(end), 0],
        [rowClass(r + 1, c), 1],
        [columnClass(c), 0],
      ];
      const insets = sides.map(([kind, axis], i) =>
        isOpen(quad[i], quad[(i + 1) % 4], kind, axis) ? ROAD[kind].width / 2 : 0,
      );
      const corners = insetQuad(quad.map((i) => position[i]), insets);
      blocks.push({ corners, settlement: urban[r * cols + c] });
      c = end - 1;
    }
  }

  // Links between neighbouring grid points. Main roads cross the highway on bridges,
  // which are separate points above it.
  const bridge = (r: number) => cols * rows + r;
  const links: { a: number; b: number; kind: RoadClass; axis: 0 | 1 }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (!present[i]) continue;
      const linked = (j: number, kind: RoadClass, axis: 0 | 1) =>
        present[j] &&
        isOpen(i, j, kind, axis) &&
        (kind === 'highway' || kind === 'ayalon' || (urban[i] >= 0 && urban[j] >= 0));
      const column = columnClass(c);
      if (r + 1 < rows && linked(i + cols, column, 0) && !removed.has(i)) {
        links.push({ a: i, b: i + cols, kind: column, axis: 0 });
      }
      const row = rowClass(r, c);
      if (c + 1 < cols && linked(i + 1, row, 1)) {
        const over = (index: number, col: number) => (row !== 'street' && col === main ? bridge(r) : index);
        links.push({ a: over(i, c), b: over(i + 1, c + 1), kind: row, axis: 1 });
      }
    }
  }

  // Keep only the part connected to the middle of the highway.
  const neighbours = new Map<number, number[]>();
  for (const { a, b } of links) {
    for (const [from, to] of [[a, b], [b, a]]) {
      const list = neighbours.get(from);
      if (list) list.push(to);
      else neighbours.set(from, [to]);
    }
  }
  const start = cross * cols + main;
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
    const above = i >= cols * rows;
    const ground = above ? (i - cols * rows) * cols + main : i;
    const [x, z] = position[ground];
    const y = terrain.heightAt(x, z) + (above ? BRIDGE_HEIGHT : 0);
    return { x, y, z, edges: [], divided: !above && ground % cols === main };
  });
  const edges: RoadEdge[] = [];
  for (const link of links) {
    const a = nodeOf.get(link.a);
    const b = nodeOf.get(link.b);
    if (a === undefined || b === undefined) continue;
    const length = Math.hypot(nodes[b].x - nodes[a].x, nodes[b].z - nodes[a].z);
    nodes[a].edges.push(edges.length);
    nodes[b].edges.push(edges.length);
    const elevated = link.a >= cols * rows || link.b >= cols * rows;
    edges.push({ a, b, kind: link.kind, axis: link.axis, length, elevated });
  }
  const railway = vs.map((_, r) => r * cols + main).filter((i) => nodeOf.has(i)).map((i) => position[i]);
  extendHighway(nodes, edges, railway, terrain);
  return { nodes, edges, blocks, railway };
}

/** How far north and south the highway carries traffic. */
export const HIGHWAY_END = 24_000;
const EXTENSION_STEP = 150;

/** Continues the highway and the railway along the coast, past the neighbouring cities. */
function extendHighway(nodes: RoadNode[], edges: RoadEdge[], railway: [number, number][], terrain: Terrain): void {
  for (const direction of [-1, 1]) {
    const [x0, z0] = railway[direction < 0 ? 0 : railway.length - 1];
    let last = nodes.findIndex((n) => n.x === x0 && n.z === z0);
    for (let z = z0 + direction * EXTENSION_STEP; Math.abs(z) < HIGHWAY_END; z += direction * EXTENSION_STEP) {
      const x = highwayX(x0, z0, z);
      const node = nodes.length;
      nodes.push({ x, y: terrain.heightAt(x, z), z, edges: [], divided: true });
      // Edges along the coast run from north to south.
      const [a, b] = direction < 0 ? [node, last] : [last, node];
      const length = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].z - nodes[b].z);
      nodes[a].edges.push(edges.length);
      nodes[b].edges.push(edges.length);
      edges.push({ a, b, kind: 'ayalon', axis: 0, length, elevated: false });
      if (direction < 0) railway.unshift([x, z]);
      else railway.push([x, z]);
      last = node;
    }
  }
}

/** Where the highway that passes (x0, z0) is further along the coast. */
export const highwayX = (x0: number, z0: number, z: number) => x0 + smoothCoastX(z) - smoothCoastX(z0);

/** Point on a straight road, `t` in [0, 1] from a to b. */
export const alongEdge = (net: RoadNetwork, edge: RoadEdge, t: number): [number, number] => [
  lerp(net.nodes[edge.a].x, net.nodes[edge.b].x, t),
  lerp(net.nodes[edge.a].z, net.nodes[edge.b].z, t),
];

/** Height of the road surface at `t` along an edge, for a point (x, z) on it. */
export const roadHeight = (
  net: RoadNetwork,
  terrain: Terrain,
  edge: RoadEdge,
  t: number,
  x: number,
  z: number,
): number =>
  edge.elevated ? lerp(net.nodes[edge.a].y, net.nodes[edge.b].y, clamp(t, 0, 1)) : terrain.heightAt(x, z);
