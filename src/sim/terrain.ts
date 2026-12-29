import { clamp, fbm, lerp, smoothstep, valueNoise } from './noise';
import { SETTLEMENTS, WORLD_HALF_SIZE, type Settlement } from './world';

/** The coast runs north-south, west of the city. Land lies east of this x. */
export function coastX(z: number): number {
  const far = Math.abs(z);
  return (
    -4100 +
    (valueNoise(z / 2600, 0.5, 11) - 0.5) * 700 +
    (valueNoise(z / 21000, 3.5, 12) - 0.5) * 22000 * smoothstep(9000, 45000, far) +
    (valueNoise(z / 90000, 7.5, 13) - 0.5) * 110000 * smoothstep(40000, 150000, far)
  );
}

/** Distance inland from the coast; negative at sea. */
export const inland = (x: number, z: number) => x - coastX(z);

/** Distance from a settlement's centre as a fraction of its irregular boundary. */
export function settlementFraction(s: Settlement, x: number, z: number): number {
  const dx = x - s.x;
  const dz = z - s.z;
  const wobble = 1 + (fbm(x / 1700, z / 1700, 21, 2) - 0.5) * 0.5;
  return Math.hypot(dx, dz) / (s.radius * wobble);
}

/** Shape of the land before it is sampled onto the terrain grid. */
function landform(x: number, z: number): number {
  const s = inland(x, z);
  const shore = clamp(s * 0.03, -90, 5);
  if (s < 0) {
    const island = fbm(x / 13000, z / 13000, 31, 3) - 0.63;
    if (s < -15000 && island > -0.05) return Math.max(shore, island * 2600);
    return shore;
  }
  const hills = Math.pow(fbm(x / 3200, z / 3200, 41, 4), 2) * 210 * smoothstep(900, 9000, s);
  const ridge = 1 - Math.abs(2 * fbm(x / 17000, z / 17000, 51, 5) - 1);
  const mountains = Math.pow(ridge, 3) * 2300 * smoothstep(11000, 36000, s);
  let height = shore + hills + mountains;

  for (const town of SETTLEMENTS) {
    const d = Math.hypot(x - town.x, z - town.z) / town.radius;
    if (d >= 2.4) continue;
    height = lerp(Math.min(s * 0.03, town.elevation), height, smoothstep(1.35, 2.4, d));
  }
  return height;
}

const FINE_HALF = 16_000;
const FINE_STEP = 160;
const GROWTH = 1.08;

/**
 * The ground: one grid, fine around the city and progressively coarser towards
 * the horizon. The rendered mesh and `heightAt` use the same triangles, so
 * things placed on the ground never float or sink.
 */
export class Terrain {
  readonly lines: Float64Array;
  readonly size: number;
  /** Heights indexed by `row * size + column`. */
  readonly heights: Float32Array;

  constructor() {
    const positive: number[] = [];
    for (let v = FINE_STEP; v <= FINE_HALF; v += FINE_STEP) positive.push(v);
    let step = FINE_STEP;
    for (let v = FINE_HALF; v < WORLD_HALF_SIZE; ) {
      step *= GROWTH;
      v += step;
      positive.push(v);
    }
    this.lines = Float64Array.from([...positive.map((v) => -v).reverse(), 0, ...positive]);
    this.size = this.lines.length;
    this.heights = new Float32Array(this.size * this.size);
    for (let row = 0; row < this.size; row++) {
      for (let col = 0; col < this.size; col++) {
        this.heights[row * this.size + col] = landform(this.lines[col], this.lines[row]);
      }
    }
  }

  private cell(v: number): number {
    // The fine part of the grid is evenly spaced; search only outside it.
    if (Math.abs(v) < FINE_HALF) return (this.size >> 1) + Math.floor(v / FINE_STEP);
    let lo = 0;
    let hi = this.size - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lines[mid] <= v) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Ground height, negative below the sea. Exact on the rendered triangles. */
  heightAt(x: number, z: number): number {
    const col = this.cell(x);
    const row = this.cell(z);
    const fx = clamp((x - this.lines[col]) / (this.lines[col + 1] - this.lines[col]), 0, 1);
    const fz = clamp((z - this.lines[row]) / (this.lines[row + 1] - this.lines[row]), 0, 1);
    const i = row * this.size + col;
    const h00 = this.heights[i];
    const h10 = this.heights[i + 1];
    const h01 = this.heights[i + this.size];
    const h11 = this.heights[i + this.size + 1];
    // Every cell is split along the diagonal from (1,0) to (0,1).
    return fx + fz <= 1
      ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
      : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }
}
