import { Curve } from './curve';
import { clamp, fbm, lerp, smoothstep, valueNoise } from './noise';
import { fromLatLon, JAFFA_HILL, SETTLEMENTS, WORLD_HALF_SIZE, type Settlement } from './world';

const byZ = (points: [lat: number, lon: number][]): [number, number][] =>
  points.map(([lat, lon]) => fromLatLon(lat, lon)).map(([x, z]) => [z, x]);

/** The eastern Mediterranean coast from Syria to Egypt, north to south. */
const COAST = new Curve(
  byZ([
    [35.9, 35.85], [35.52, 35.76], [34.9, 35.87], [34.45, 35.81], [33.9, 35.47], [33.27, 35.19],
    [33.09, 35.1], [32.93, 35.07], [32.85, 35.03], [32.832, 34.96], [32.7, 34.94], [32.5, 34.885],
    [32.33, 34.85], [32.164, 34.797], [32.13, 34.783], [32.105, 34.7735], [32.0975, 34.772],
    [32.0865, 34.7668], [32.075, 34.7645], [32.066, 34.7612], [32.061, 34.757], [32.0545, 34.7498],
    [32.045, 34.7475], [32.02, 34.737], [31.97, 34.722], [31.82, 34.645], [31.67, 34.55], [31.5, 34.42],
    [31.33, 34.22], [31.2, 33.9], [31.13, 33.5], [31.05, 32.9], [31.0, 31.5], [30.9, 30.0],
  ]),
);

/** The Yarkon river, from its mouth in northern Tel Aviv inland. */
const RIVER = new Curve(
  (
    [
      [32.0972, 34.7705], [32.0985, 34.778], [32.0995, 34.786], [32.098, 34.794], [32.1, 34.803],
      [32.1015, 34.812], [32.1005, 34.825], [32.104, 34.845], [32.11, 34.87], [32.105, 34.93],
    ] as [number, number][]
  ).map(([lat, lon]) => fromLatLon(lat, lon)),
);
export const RIVER_MOUTH_X = -1000;
export const RIVER_END_X = 14_000;
export const RIVER_WIDTH = 46;
export const riverZ = (x: number) => RIVER.at(x);

export function distanceToRiver(x: number, z: number): number {
  if (x < RIVER_MOUTH_X || x > RIVER_END_X) return Infinity;
  return Math.abs(z - RIVER.at(x)) / Math.hypot(1, RIVER.slopeAt(x));
}

/** The large park along the river, and a green strip further upstream. */
export const inRiverPark = (x: number, z: number) =>
  distanceToRiver(x, z) < (x > 0 && x < 3500 ? 290 : 95);

/** The coast without its small bays, for roads that follow it. */
export const smoothCoastX = (z: number) => COAST.at(z);

/** Land lies east of this x. */
export function coastX(z: number): number {
  const far = smoothstep(18_000, 50_000, Math.abs(z));
  return (
    COAST.at(z) +
    (valueNoise(z / 420, 0.5, 11) - 0.5) * 36 +
    (valueNoise(z / 9000, 3.5, 12) - 0.5) * 3600 * far
  );
}

/** Distance inland from the coast; negative at sea. */
export function inland(x: number, z: number): number {
  return (x - coastX(z)) / Math.hypot(1, COAST.slopeAt(z));
}

/**
 * How far out of town a place is: below 1 inside a settlement. Neighbouring
 * settlements add up, so that they grow together without gaps between them.
 */
export function urbanFraction(x: number, z: number): { fraction: number; settlement: number } {
  let sum = 0;
  let nearest = Infinity;
  let settlement = -1;
  SETTLEMENTS.forEach((s, i) => {
    if (Math.hypot(x - s.x, z - s.z) > s.radius * 3) return;
    const f = settlementFraction(s, x, z);
    sum += 1 / Math.max(f, 0.01) ** 3;
    if (f >= nearest) return;
    nearest = f;
    settlement = i;
  });
  return { fraction: sum > 0 ? sum ** (-1 / 3) : Infinity, settlement };
}

/** Distance from a settlement's centre as a fraction of its irregular boundary. */
function settlementFraction(s: Settlement, x: number, z: number): number {
  const wobble = 1 + (fbm(x / 1500, z / 1500, 21, 3) - 0.5) * 0.9;
  return Math.hypot(x - s.x, z - s.z) / (s.radius * wobble);
}

/** 1 inside an ellipse given in kilometres on the map, falling to 0 at its edge. */
function mound(x: number, z: number, lat: number, lon: number, halfX: number, halfZ: number): number {
  const [cx, cz] = fromLatLon(lat, lon);
  const d = Math.hypot((x - cx) / (halfX * 1000), (z - cz) / (halfZ * 1000));
  return 1 - smoothstep(0, 1, d);
}

/** How dry the land is: green in the north, desert in the south and east. */
export const aridity = (x: number, z: number) =>
  smoothstep(15_000, 85_000, z + Math.max(0, x - 42_000) * 1.1 + (fbm(x / 30_000, z / 30_000, 83, 2) - 0.5) * 30_000);

/** Mountain ranges and valleys of the wider region, simplified. */
function highlands(x: number, z: number): number {
  const central = mound(x, z, 31.95, 35.22, 30, 85) * 1050; // Judea and Samaria
  const carmel = mound(x, z, 32.7, 35.04, 13, 21) * 640;
  const galilee = mound(x, z, 32.95, 35.38, 24, 30) * 1000;
  const lebanon = mound(x, z, 34.05, 35.85, 32, 120) * 3300;
  const hermon = mound(x, z, 33.4, 35.86, 24, 32) * 3300;
  const plateau = smoothstep(84_000, 102_000, x) * 850; // east of the Jordan valley
  const negev = mound(x, z, 30.7, 34.8, 70, 95) * 900;
  const cyprus = mound(x, z, 34.95, 32.9, 70, 38) * 2100;
  const height = central + carmel + galilee + lebanon + hermon + plateau + negev + cyprus;
  if (height < 1) return 0;
  const ridge = 1 - Math.abs(2 * fbm(x / 15_000, z / 15_000, 51, 5) - 1);
  return height * (0.45 + 0.75 * ridge * ridge);
}

/** Shape of the land before it is sampled onto the terrain grid. */
function landform(x: number, z: number): number {
  const s = inland(x, z);
  const cyprus = mound(x, z, 35.05, 33.15, 118, 48);
  if (s < 0 && cyprus < 0.06) return clamp(s * 0.03, -90, 5);
  const shore = s < 0 ? (cyprus - 0.06) * 400 : clamp(s * 0.03, -90, 5);

  // Lakes in the Jordan valley.
  const lake = Math.max(mound(x, z, 32.82, 35.59, 9, 14), mound(x, z, 31.5, 35.49, 10, 41));
  if (lake > 0.22) return -Math.min(30, (lake - 0.22) * 90);

  const rolling = Math.pow(fbm(x / 3200, z / 3200, 41, 4), 2) * 120 * smoothstep(1500, 12_000, s);
  const natural = shore + rolling + highlands(x, z) * (s < 0 ? 1 : smoothstep(2000, 16_000, s));

  // Settlements level their surroundings; where two meet, the nearer one decides.
  let untouched = 1;
  let weights = 0;
  let level = 0;
  for (const town of SETTLEMENTS) {
    const d = Math.hypot(x - town.x, z - town.z) / town.radius;
    if (d >= 2.4) continue;
    const w = 1 - smoothstep(1.35, 2.2, d);
    untouched *= 1 - w;
    const k = w / (1.0001 - w);
    weights += k;
    level += k * town.elevation;
  }
  let height = natural;
  if (weights > 0) height = lerp(Math.min(s * 0.03, level / weights), natural, untouched);

  const h = Math.hypot(x - JAFFA_HILL.x, z - JAFFA_HILL.z) / JAFFA_HILL.radius;
  if (h < 1) height += JAFFA_HILL.height * (1 - h * h) ** 2 * smoothstep(0, 80, s);
  return height;
}

const FINE_HALF = 15_200;
const FINE_STEP = 160;
const GROWTH = 1.055;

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
