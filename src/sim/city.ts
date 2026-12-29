import { Random } from './random';
import { clamp, fbm, lerp, smoothstep } from './noise';
import type { Block, RoadNetwork } from './roads';
import type { Terrain } from './terrain';
import { CENTRAL_PARK, DOWNTOWN, INDUSTRY, SETTLEMENTS } from './world';

export type BuildingKind = 'tower' | 'apartment' | 'house' | 'industrial';
export type District = 'downtown' | 'midrise' | 'suburb' | 'industry' | 'park';

export interface Building {
  /** Centre of the base. */
  x: number;
  y: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  /** Rotation around the vertical axis, in radians. */
  angle: number;
  kind: BuildingKind;
  /** Random value in [0, 1) for visual variety. */
  tint: number;
}

export interface Tree {
  x: number;
  y: number;
  z: number;
  size: number;
}

export interface CityBlock extends Block {
  district: District;
  y: number;
}

const SEED = 202;

/** The largest upright rectangle we can comfortably fit in a nearly rectangular block. */
function fitRectangle(q: [number, number][]) {
  const x = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4;
  const z = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
  const dx = q[1][0] + q[2][0] - q[0][0] - q[3][0];
  const dz = q[1][1] + q[2][1] - q[0][1] - q[3][1];
  const length = Math.hypot(dx, dz);
  const ux = dx / length;
  const uz = dz / length;
  const along = q.map((p) => (p[0] - x) * ux + (p[1] - z) * uz);
  const across = q.map((p) => -(p[0] - x) * uz + (p[1] - z) * ux);
  return {
    x,
    z,
    ux,
    uz,
    width: 2 * Math.min(-along[0], along[1], along[2], -along[3]),
    depth: 2 * Math.min(-across[0], -across[1], across[2], across[3]),
  };
}

function districtOf(x: number, z: number, settlement: number, rng: Random): District {
  if (settlement === 0) {
    const park = CENTRAL_PARK;
    if (Math.abs(x - park.x) < park.halfX && Math.abs(z - park.z) < park.halfZ) return 'park';
    if (Math.hypot(x - INDUSTRY.x, z - INDUSTRY.z) < INDUSTRY.radius) return 'industry';
  }
  if (rng.chance(0.05)) return 'park';
  if (settlement !== 0) {
    const town = SETTLEMENTS[settlement];
    return Math.hypot(x - town.x, z - town.z) < town.radius * 0.35 ? 'midrise' : 'suburb';
  }
  const blur = (fbm(x / 800, z / 800, 71, 2) - 0.5) * 1500;
  const d = Math.hypot(x - DOWNTOWN.x, z - DOWNTOWN.z) + blur;
  if (d < DOWNTOWN.radius * 0.75) return 'downtown';
  return d < DOWNTOWN.radius * 2.1 ? 'midrise' : 'suburb';
}

export class City {
  readonly blocks: CityBlock[] = [];
  readonly buildings: Building[] = [];
  readonly trees: Tree[] = [];
  private readonly cells = new Map<number, number[]>();

  constructor(roads: RoadNetwork, terrain: Terrain) {
    const rng = new Random(SEED);
    for (const block of roads.blocks) {
      const rect = fitRectangle(block.corners);
      const district = districtOf(rect.x, rect.z, block.settlement, rng);
      const y = terrain.heightAt(rect.x, rect.z);
      this.blocks.push({ ...block, district, y });
      if (rect.width < 22 || rect.depth < 22) continue;
      this.fillBlock(rect, district, y, rng);
    }
    this.buildings.forEach((b, i) => {
      const reach = Math.hypot(b.width, b.depth) / 2;
      for (let cx = Math.floor((b.x - reach) / 100); cx <= Math.floor((b.x + reach) / 100); cx++) {
        for (let cz = Math.floor((b.z - reach) / 100); cz <= Math.floor((b.z + reach) / 100); cz++) {
          const key = cx * 65536 + cz;
          const cell = this.cells.get(key);
          if (cell) cell.push(i);
          else this.cells.set(key, [i]);
        }
      }
    });
  }

  private fillBlock(
    rect: ReturnType<typeof fitRectangle>,
    district: District,
    y: number,
    rng: Random,
  ): void {
    const place = (along: number, across: number): [number, number] => [
      rect.x + rect.ux * along - rect.uz * across,
      rect.z + rect.uz * along + rect.ux * across,
    ];
    const angle = -Math.atan2(rect.uz, rect.ux);
    const addTree = (along: number, across: number, size: number) => {
      const [x, z] = place(along, across);
      this.trees.push({ x, y, z, size });
    };

    if (district === 'park') {
      const count = Math.round((rect.width * rect.depth) / 330);
      for (let i = 0; i < count; i++) {
        addTree(
          rng.range(-0.47, 0.47) * rect.width,
          rng.range(-0.47, 0.47) * rect.depth,
          rng.range(6, 12),
        );
      }
      return;
    }

    const lot = { downtown: 46, midrise: 33, suburb: 29, industry: 64 }[district];
    const nx = Math.max(1, Math.round((rect.width - 6) / lot));
    const nz = Math.max(1, Math.round((rect.depth - 6) / lot));
    const lotX = (rect.width - 6) / nx;
    const lotZ = (rect.depth - 6) / nz;
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const along = (i + 0.5 - nx / 2) * lotX;
        const across = (j + 0.5 - nz / 2) * lotZ;
        const inner = i > 0 && i < nx - 1 && j > 0 && j < nz - 1;
        // Courtyards, gardens and the odd empty lot.
        if (inner || rng.chance(district === 'suburb' ? 0.12 : 0.07)) {
          if (rng.chance(0.75)) addTree(along, across, rng.range(6, 10));
          continue;
        }
        const [x, z] = place(along, across);
        const building = this.design(district, x, z, lotX, lotZ, rng);
        this.buildings.push({ ...building, x, y, z, angle, tint: rng.next() });
        if (district === 'suburb' && rng.chance(0.55)) {
          addTree(along + lotX * 0.42, across + lotZ * rng.range(-0.4, 0.4), rng.range(4, 7));
        }
      }
    }
    // Street trees on the pavement of the busier districts.
    if (district === 'downtown' || district === 'midrise') {
      for (let along = -rect.width / 2 + 8; along < rect.width / 2 - 6; along += 17) {
        addTree(along, rect.depth / 2 - 1.4, rng.range(4, 6));
        addTree(along, -rect.depth / 2 + 1.4, rng.range(4, 6));
      }
    }
  }

  private design(
    district: Exclude<District, 'park'>,
    x: number,
    z: number,
    lotX: number,
    lotZ: number,
    rng: Random,
  ): Pick<Building, 'width' | 'depth' | 'height' | 'kind'> {
    if (district === 'suburb') {
      if (rng.chance(0.12)) {
        return {
          kind: 'apartment',
          width: lotX * 0.72,
          depth: lotZ * 0.66,
          height: 3.2 * (3 + rng.int(4)),
        };
      }
      return {
        kind: 'house',
        width: Math.min(lotX * 0.7, rng.range(10, 15)),
        depth: Math.min(lotZ * 0.62, rng.range(8, 11)),
        height: rng.chance(0.4) ? 6.2 : 3.6,
      };
    }
    if (district === 'industry') {
      return {
        kind: 'industrial',
        width: lotX * rng.range(0.66, 0.86),
        depth: lotZ * rng.range(0.6, 0.86),
        height: rng.range(7, 16),
      };
    }
    // The skyline peaks in the middle of downtown.
    const d = Math.hypot(x - DOWNTOWN.x, z - DOWNTOWN.z) / DOWNTOWN.radius;
    const peak = 1 - smoothstep(0, 1.1, d);
    if (district === 'downtown' && rng.chance(0.22 + 0.45 * peak)) {
      const floors = Math.round(lerp(14, 34, peak) + rng.next() ** 2 * lerp(12, 38, peak));
      return {
        kind: 'tower',
        width: Math.min(lotX * 0.78, rng.range(24, 36)),
        depth: Math.min(lotZ * 0.78, rng.range(24, 36)),
        height: floors * 3.4,
      };
    }
    const floors = 3 + rng.int(district === 'downtown' ? 9 : 6) + (rng.chance(0.08) ? 8 : 0);
    return {
      kind: 'apartment',
      width: lotX * rng.range(0.68, 0.86),
      depth: lotZ * rng.range(0.62, 0.84),
      height: floors * 3.2,
    };
  }

  /** The building covering a ground position, if any. */
  buildingAt(x: number, z: number): Building | undefined {
    const key = Math.floor(x / 100) * 65536 + Math.floor(z / 100);
    for (const i of this.cells.get(key) ?? []) {
      const b = this.buildings[i];
      const cos = Math.cos(b.angle);
      const sin = Math.sin(b.angle);
      const dx = x - b.x;
      const dz = z - b.z;
      const along = dx * cos - dz * sin;
      const across = dx * sin + dz * cos;
      if (
        clamp(along, -b.width / 2, b.width / 2) === along &&
        clamp(across, -b.depth / 2, b.depth / 2) === across
      ) {
        return b;
      }
    }
    return undefined;
  }
}
