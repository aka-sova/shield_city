import { Random } from './random';
import { fbm, lerp, smoothstep } from './noise';
import { alongEdge, ROAD, toGrid, type Block, type RoadNetwork } from './roads';
import { coastX, distanceToRiver, inland, inRiverPark, RIVER_WIDTH, type Terrain } from './terrain';
import { INDUSTRY, JAFFA_HILL, LANDMARKS, SETTLEMENTS, TOWER_CLUSTERS } from './world';

export type BuildingKind = 'tower' | 'hotel' | 'apartment' | 'house' | 'industrial' | 'stone';
export type District = 'towers' | 'seafront' | 'white' | 'jaffa' | 'midrise' | 'suburb' | 'industry' | 'park';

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
  /** Outline seen from above; a rectangle unless given. */
  shape?: 'round' | 'triangle';
  /** Destroyed; `height` is then that of the ruin. */
  ruined?: boolean;
}

export interface Tree {
  x: number;
  y: number;
  z: number;
  size: number;
  palm: boolean;
}

export interface CityBlock extends Block {
  district: District;
  y: number;
}

const SEED = 202;
const LOT: Record<Exclude<District, 'park'>, number> = {
  towers: 48,
  seafront: 46,
  white: 25,
  jaffa: 25,
  midrise: 36,
  suburb: 31,
  industry: 62,
};

/** The largest rectangle we can comfortably fit in a nearly rectangular block. */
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

/** How tall and dense towers are at a place: 0 for none, about 1 in the main business district. */
export function towerStrength(x: number, z: number): number {
  let strength = 0;
  for (const c of TOWER_CLUSTERS) {
    const d = Math.hypot(x - c.x, z - c.z) / c.spread;
    strength = Math.max(strength, c.strength * Math.exp(-d * d));
  }
  return strength;
}

function districtOf(x: number, z: number, settlement: number, rng: Random): District {
  if (inRiverPark(x, z)) return 'park';
  if (Math.hypot(x - INDUSTRY.x, z - INDUSTRY.z) < INDUSTRY.radius * (0.4 + 1.2 * fbm(x / 700, z / 700, 73, 2))) return 'industry';
  if (rng.chance(0.035)) return 'park';
  if (towerStrength(x, z) > 0.3 + (fbm(x / 500, z / 500, 71, 2) - 0.5) * 0.4) return 'towers';
  const place = SETTLEMENTS[settlement];
  if (place.character === 'suburban') {
    const d = Math.hypot(x - place.x, z - place.z) / place.radius;
    return d < 0.35 + (fbm(x / 600, z / 600, 72, 2) - 0.5) * 0.4 ? 'midrise' : 'suburb';
  }
  if (place.character === 'dense') return 'midrise';
  const [, v] = toGrid(x, z);
  if (v > 2250) return 'jaffa';
  if (inland(x, z) < 330 && v > -1750) return 'seafront';
  return 'white';
}

export class City {
  readonly blocks: CityBlock[] = [];
  readonly buildings: Building[] = [];
  readonly trees: Tree[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly rng = new Random(SEED);

  constructor(
    private readonly roads: RoadNetwork,
    private readonly terrain: Terrain,
  ) {
    for (const block of roads.blocks) {
      const rect = fitRectangle(block.corners);
      const district = districtOf(rect.x, rect.z, block.settlement, this.rng);
      const y = terrain.heightAt(rect.x, rect.z);
      this.blocks.push({ ...block, district, y });
      if (rect.width >= 20 && rect.depth >= 20) this.fillBlock(rect, district, y);
    }
    this.buildOldJaffa();
    this.buildLandmarks();
    this.plantBoulevards();
    this.plantPalms();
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

  private addTree(x: number, z: number, size: number, palm = false, y = this.terrain.heightAt(x, z)): void {
    if (distanceToRiver(x, z) < RIVER_WIDTH / 2 + 5 || this.isKeptClear(x, z, 0)) return;
    this.trees.push({ x, y, z, size, palm });
  }

  private isKeptClear(x: number, z: number, margin: number): boolean {
    return [LANDMARKS.azrieli, LANDMARKS.roundTower, LANDMARKS.powerStation, LANDMARKS.ferrisWheel].some(
      (l) => Math.hypot(x - l.x, z - l.z) < l.clear + margin,
    );
  }

  private fillBlock(rect: ReturnType<typeof fitRectangle>, district: District, y: number): void {
    const { rng } = this;
    const place = (along: number, across: number): [number, number] => [
      rect.x + rect.ux * along - rect.uz * across,
      rect.z + rect.uz * along + rect.ux * across,
    ];
    const angle = -Math.atan2(rect.uz, rect.ux);
    const addTree = (along: number, across: number, size: number) => this.addTree(...place(along, across), size, false, y);

    if (district === 'park') {
      const count = Math.round((rect.width * rect.depth) / 300);
      for (let i = 0; i < count; i++) {
        addTree(rng.range(-0.48, 0.48) * rect.width, rng.range(-0.48, 0.48) * rect.depth, rng.range(6, 12));
      }
      return;
    }

    const lot = LOT[district];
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
        if ((inner && district !== 'white') || rng.chance(district === 'suburb' ? 0.12 : 0.06)) {
          for (let k = 0; k < 2; k++) {
            addTree(along + rng.range(-0.3, 0.3) * lotX, across + rng.range(-0.3, 0.3) * lotZ, rng.range(5, 10));
          }
          continue;
        }
        const [x, z] = place(along, across);
        if (this.isKeptClear(x, z, 25)) continue;
        this.buildings.push({ ...this.design(district, x, z, lotX, lotZ), x, y: this.terrain.heightAt(x, z), z, angle, tint: rng.next() });
        if ((district === 'suburb' || district === 'white') && rng.chance(0.5)) {
          addTree(along + lotX * 0.46, across + lotZ * rng.range(-0.4, 0.4), rng.range(4, 7));
        }
      }
    }
    if (district === 'suburb' || district === 'industry') return;
    // Street trees on the pavement.
    for (let along = -rect.width / 2 + 7; along < rect.width / 2 - 5; along += 15) {
      if (rng.chance(0.7)) addTree(along, rect.depth / 2 - 1.5, rng.range(4.5, 7));
      if (rng.chance(0.7)) addTree(along, -rect.depth / 2 + 1.5, rng.range(4.5, 7));
    }
  }

  private design(
    district: Exclude<District, 'park'>,
    x: number,
    z: number,
    lotX: number,
    lotZ: number,
  ): Pick<Building, 'width' | 'depth' | 'height' | 'kind'> {
    const { rng } = this;
    const apartment = (floors: number, fillX = 0.76, fillZ = 0.72) => ({
      kind: 'apartment' as const,
      width: lotX * fillX * rng.range(0.92, 1.08),
      depth: lotZ * fillZ * rng.range(0.92, 1.08),
      height: floors * 3.2 + 0.6,
    });
    switch (district) {
      case 'suburb':
        if (rng.chance(0.15)) return apartment(3 + rng.int(4), 0.66, 0.6);
        return {
          kind: 'house',
          width: Math.min(lotX * 0.7, rng.range(10, 15)),
          depth: Math.min(lotZ * 0.62, rng.range(8, 11)),
          height: rng.chance(0.5) ? 6.4 : 3.4,
        };
      case 'industry':
        return {
          kind: 'industrial',
          width: lotX * rng.range(0.66, 0.86),
          depth: lotZ * rng.range(0.6, 0.86),
          height: rng.range(8, 17),
        };
      case 'seafront':
        if (inland(x, z) < 260 && rng.chance(0.55)) {
          return { kind: 'hotel', width: Math.min(lotX * 0.5, 20), depth: lotZ * 0.8, height: 3.2 * (12 + rng.int(15)) };
        }
        return apartment(4 + rng.int(5));
      case 'jaffa':
        return apartment(2 + rng.int(3) + (rng.chance(0.06) ? 5 : 0), 0.8, 0.78);
      case 'white':
        // The White City: rows of three- and four-storey houses, few of them taller.
        return apartment(3 + rng.int(2) + (rng.chance(0.12) ? 2 + rng.int(4) : 0), 0.76, 0.76);
      case 'midrise':
        return apartment(3 + rng.int(6) + (rng.chance(0.1) ? 6 + rng.int(8) : 0), 0.66, 0.62);
      case 'towers': {
        const strength = towerStrength(x, z);
        if (rng.chance(0.18 + 0.5 * smoothstep(0.2, 1, strength))) {
          const size = rng.range(25, 36);
          return {
            kind: 'tower',
            width: Math.min(lotX * 0.72, size),
            depth: Math.min(lotZ * 0.72, size * rng.range(0.85, 1.1)),
            height: 3.5 * Math.round(lerp(15, 42, strength) * rng.range(0.6, 1.15)),
          };
        }
        return apartment(5 + rng.int(6), 0.72, 0.68);
      }
    }
  }

  /** Small stone houses packed around the hill, without a street grid. */
  private buildOldJaffa(): void {
    const { rng, terrain } = this;
    const placed: { x: number; z: number; size: number }[] = [];
    for (let attempt = 0; attempt < 9000 && placed.length < 1000; attempt++) {
      const direction = rng.range(0, 2 * Math.PI);
      const d = Math.sqrt(rng.next()) * (JAFFA_HILL.radius + 70);
      const x = JAFFA_HILL.x + Math.cos(direction) * d;
      const z = JAFFA_HILL.z + Math.sin(direction) * d;
      const size = rng.range(9, 17);
      // The top of the hill is left free for the church.
      if (inland(x, z) < 45 || d < 34) continue;
      // An irregular outline, with small gardens between the houses.
      if (d > (JAFFA_HILL.radius + 70) * (0.7 + 0.6 * fbm(x / 160, z / 160, 74, 2))) continue;
      if (fbm(x / 70, z / 70, 75, 2) > 0.6) {
        if (attempt % 4 === 0) this.addTree(x, z, rng.range(5, 9), rng.chance(0.25));
        continue;
      }
      if (placed.some((p) => Math.hypot(p.x - x, p.z - z) < (p.size + size) * 0.53)) continue;
      placed.push({ x, z, size });
      const width = size * rng.range(0.85, 1.1);
      const depth = size * rng.range(0.8, 1.05);
      // The base reaches into the slope.
      this.buildings.push({
        x,
        y: terrain.heightAt(x, z) - 3,
        z,
        width,
        depth,
        height: rng.range(6, 11.5) + 3,
        angle: -direction + rng.range(-0.25, 0.25),
        kind: 'stone',
        tint: rng.next(),
      });
    }
  }

  /** Well-known buildings, which can be defended and damaged like any other. */
  private buildLandmarks(): void {
    const { azrieli, roundTower, powerStation } = LANDMARKS;
    const add = (
      kind: BuildingKind,
      x: number,
      z: number,
      [width, height, depth]: [number, number, number],
      shape?: Building['shape'],
    ) =>
      this.buildings.push({
        x,
        y: this.terrain.heightAt(x, z),
        z,
        width,
        depth,
        height,
        angle: -0.3,
        kind,
        tint: 0.31,
        shape,
      });
    // The Azrieli Center: a round, a triangular and a square tower.
    add('tower', azrieli.x - 42, azrieli.z - 34, [46, 187, 46], 'round');
    add('tower', azrieli.x - 34, azrieli.z + 42, [54, 169, 54], 'triangle');
    add('tower', azrieli.x + 38, azrieli.z + 4, [38, 154, 38]);
    add('tower', roundTower.x, roundTower.z, [42, 235, 42], 'round');
    add('industrial', powerStation.x, powerStation.z, [46, 34, 120]);
    add('industrial', powerStation.x + 46, powerStation.z + 10, [30, 20, 70]);
    for (let i = 0; i < 160; i++) {
      const direction = this.rng.range(0, 2 * Math.PI);
      const d = powerStation.clear + this.rng.range(2, 38);
      const x = powerStation.x + Math.cos(direction) * d;
      const z = powerStation.z + Math.sin(direction) * d;
      if (inland(x, z) > 90) this.addTree(x, z, this.rng.range(6, 10));
    }
  }

  private plantBoulevards(): void {
    for (const edge of this.roads.edges) {
      if (edge.kind !== 'boulevard' || edge.elevated) continue;
      const margin = ROAD.boulevard.width;
      for (let s = margin; s < edge.length - margin; s += 9.5) {
        const [x, z] = alongEdge(this.roads, edge, s / edge.length);
        this.addTree(x, z, this.rng.range(7, 10));
      }
    }
  }

  private plantPalms(): void {
    for (let z = -1650; z < 2350; z += 16) {
      for (const offset of [96, 126]) {
        this.addTree(coastX(z) + offset + this.rng.range(-1, 1), z, this.rng.range(8, 11), true);
      }
    }
  }

  /** Indexes of the buildings within `radius` of a place, and how far their walls are from it. */
  near(x: number, z: number, radius: number): { index: number; distance: number }[] {
    const found = new Map<number, number>();
    for (let cx = Math.floor((x - radius) / 100); cx <= Math.floor((x + radius) / 100); cx++) {
      for (let cz = Math.floor((z - radius) / 100); cz <= Math.floor((z + radius) / 100); cz++) {
        for (const i of this.cells.get(cx * 65536 + cz) ?? []) {
          const b = this.buildings[i];
          const cos = Math.cos(b.angle);
          const sin = Math.sin(b.angle);
          const along = Math.abs((x - b.x) * cos - (z - b.z) * sin) - b.width / 2;
          const across = Math.abs((x - b.x) * sin + (z - b.z) * cos) - b.depth / 2;
          const distance = Math.hypot(Math.max(0, along), Math.max(0, across));
          if (distance < radius) found.set(i, distance);
        }
      }
    }
    return [...found].map(([index, distance]) => ({ index, distance }));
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
      if (Math.abs(along) <= b.width / 2 && Math.abs(across) <= b.depth / 2) return b;
    }
    return undefined;
  }
}
