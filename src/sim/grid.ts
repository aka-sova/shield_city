import type { City } from './city';
import { fromGrid, ROAD, toGrid, type RoadNetwork } from './roads';
import { distanceToRiver, inland, RIVER_WIDTH, type Terrain } from './terrain';
import { JAFFA_HILL, LANDMARKS } from './world';

/** Side of a grid square in metres. */
export const CELL = 20;
/** Squares along each side of the grid, which covers the detailed map. */
export const SIDE = 1280;
const HALF = (SIDE * CELL) / 2;
/** Largest difference in ground height under a unit. */
const MAX_SLOPE = 3;

export type Obstacle = 'road' | 'building' | 'unit' | 'landmark' | 'water' | 'slope' | 'edge';
/** Marks stored per square; the other obstacles follow from the shape of the land. */
const MARKS: (Obstacle | null)[] = [null, 'road', 'building', 'unit'];

/** A group of `size` × `size` squares, starting at column `i` and row `j`. */
export interface Spot {
  i: number;
  j: number;
  size: number;
  /** Centre, on the ground. */
  x: number;
  y: number;
  z: number;
}

/**
 * Squares on which units can be placed. The grid is turned to follow the streets.
 * A square is free only if no part of it is covered.
 */
export class PlacementGrid {
  private readonly marks = new Uint8Array(SIDE * SIDE);

  constructor(
    private readonly terrain: Terrain,
    roads: RoadNetwork,
    city: City,
  ) {
    const mark = (x: number, z: number, value: number) => {
      const [i, j] = this.cellAt(x, z);
      if (i >= 0 && j >= 0 && i < SIDE && j < SIDE) this.marks[j * SIDE + i] = value;
    };
    /** Marks a rectangle by its points, close enough together that no square is missed. */
    const cover = (x: number, z: number, dx: number, dz: number, along: number, across: number, value: number) => {
      const n = Math.max(2, Math.ceil(along / 5));
      const m = Math.max(2, Math.ceil(across / 5));
      for (let a = 0; a <= n; a++) {
        for (let b = 0; b <= m; b++) {
          const s = (a / n - 0.5) * along;
          const t = (b / m - 0.5) * across;
          mark(x + dx * s - dz * t, z + dz * s + dx * t, value);
        }
      }
    };
    for (const b of city.buildings) cover(b.x, b.z, Math.cos(b.angle), -Math.sin(b.angle), b.width, b.depth, 2);
    for (const edge of roads.edges) {
      const a = roads.nodes[edge.a];
      const b = roads.nodes[edge.b];
      const dx = (b.x - a.x) / edge.length;
      const dz = (b.z - a.z) / edge.length;
      cover((a.x + b.x) / 2, (a.z + b.z) / 2, dx, dz, edge.length, ROAD[edge.kind].width + 2, 1);
    }
  }

  /** Column and row of the square at a place; may lie outside the grid. */
  cellAt(x: number, z: number): [i: number, j: number] {
    const [u, v] = toGrid(x, z);
    return [Math.floor((u + HALF) / CELL), Math.floor((v + HALF) / CELL)];
  }

  /** Position of a corner of the squares; halves give their centres. */
  cornerAt(i: number, j: number): [x: number, z: number] {
    return fromGrid(i * CELL - HALF, j * CELL - HALF);
  }

  /** What prevents building on a square, if anything. */
  obstacleAt(i: number, j: number): Obstacle | null {
    if (i < 0 || j < 0 || i >= SIDE || j >= SIDE) return 'edge';
    const mark = MARKS[this.marks[j * SIDE + i]];
    if (mark) return mark;
    const [x, z] = this.cornerAt(i + 0.5, j + 0.5);
    if (inland(x, z) < 26 || distanceToRiver(x, z) < RIVER_WIDTH / 2 + 16) return 'water';
    const { azrieli, roundTower, ferrisWheel } = LANDMARKS;
    for (const l of [azrieli, roundTower, ferrisWheel]) if (Math.hypot(x - l.x, z - l.z) < l.clear * 0.85) return 'landmark';
    if (Math.hypot(x - JAFFA_HILL.x, z - JAFFA_HILL.z) < 45) return 'landmark';
    return null;
  }

  /** The spot whose centre is closest to a place. */
  spotAt(x: number, z: number, size: number): Spot {
    const [u, v] = toGrid(x, z);
    return this.spot(Math.round((u + HALF) / CELL - size / 2), Math.round((v + HALF) / CELL - size / 2), size);
  }

  private spot(i: number, j: number, size: number): Spot {
    const [x, z] = this.cornerAt(i + size / 2, j + size / 2);
    return { i, j, size, x, y: this.terrain.heightAt(x, z), z };
  }

  /** The first reason why a spot cannot be used, or null if it is free. */
  blockedBy(spot: Spot): Obstacle | null {
    for (let j = spot.j; j < spot.j + spot.size; j++) {
      for (let i = spot.i; i < spot.i + spot.size; i++) {
        const obstacle = this.obstacleAt(i, j);
        if (obstacle) return obstacle;
      }
    }
    let low = Infinity;
    let high = -Infinity;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const y = this.terrain.heightAt(...this.cornerAt(spot.i + i * spot.size, spot.j + j * spot.size));
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    return high - low > MAX_SLOPE ? 'slope' : null;
  }

  /** The free spot closest to a place, at most `reach` metres away. */
  nearestFree(x: number, z: number, size: number, reach: number): Spot | null {
    const center = this.spotAt(x, z, size);
    let best: Spot | null = null;
    let bestDistance = reach;
    // Search in growing square rings; a ring is at least its number of squares away.
    for (let ring = 0; (ring - 0.5) * CELL <= bestDistance; ring++) {
      for (let dj = -ring; dj <= ring; dj++) {
        const step = Math.abs(dj) === ring ? 1 : Math.max(1, 2 * ring);
        for (let di = -ring; di <= ring; di += step) {
          const spot = this.spot(center.i + di, center.j + dj, size);
          const distance = Math.hypot(spot.x - x, spot.z - z);
          if (distance > bestDistance || this.blockedBy(spot)) continue;
          best = spot;
          bestDistance = distance;
        }
      }
    }
    return best;
  }

  occupy(spot: Spot): void {
    this.fill(spot, 3);
  }

  release(spot: Spot): void {
    this.fill(spot, 0);
  }

  private fill(spot: Spot, value: number): void {
    for (let j = spot.j; j < spot.j + spot.size; j++) {
      this.marks.fill(value, j * SIDE + spot.i, j * SIDE + spot.i + spot.size);
    }
  }
}

/** Whether a place lies on a spot, with some space around it. */
export function isOnSpot(spot: Spot, x: number, z: number, margin = 0): boolean {
  const [u, v] = toGrid(x - spot.x, z - spot.z);
  const half = (spot.size * CELL) / 2 + margin;
  return Math.abs(u) < half && Math.abs(v) < half;
}
