import type { City } from './city';

/** Seconds that a damaged building burns. */
const BURNING_TIME = 100;
/** A blast reaches buildings this many metres away. */
const BLAST_RADIUS = 24;

export interface Fire {
  building: number;
  x: number;
  y: number;
  z: number;
  size: number;
  start: number;
  end: number;
}

/** Something that happened to a building, in order: damage, or a repair if the damage is 0. */
export interface DamageEvent {
  building: number;
  time: number;
  /** Damage after the event, 1 for a destroyed building. */
  damage: number;
  /** Height that is left, as a share of the original. */
  standing: number;
}

/** The state of the buildings after rockets hit them. */
export class Damage {
  /** 0 for an intact building, 1 for a destroyed one. */
  readonly amount: Float32Array;
  /** Everything that happened so far; only ever grows. */
  readonly events: DamageEvent[] = [];
  fires: Fire[] = [];
  /** Damaged and destroyed buildings that wait for repairs. */
  readonly broken = new Set<number>();
  /** Original heights of destroyed buildings. */
  private readonly heights = new Map<number, number>();

  constructor(private readonly city: City) {
    this.amount = new Float32Array(city.buildings.length);
  }

  /** An explosion on the ground or in a building. Returns the buildings it damaged. */
  explode(x: number, y: number, z: number, time: number): { building: number; destroyed: boolean }[] {
    return this.city.near(x, z, BLAST_RADIUS).flatMap(({ index, distance }) => {
      if (this.amount[index] >= 1) return [];
      const b = this.city.buildings[index];
      // A small house collapses from one hit; a tower survives many.
      const strength = Math.max(0.6, (b.width * b.depth * b.height) / 2200);
      const share = (1 - distance / BLAST_RADIUS) ** 1.5;
      const loss = (share * (distance < 1 ? 1 : 0.7)) / strength;
      if (loss < 0.02) return [];
      const damage = Math.min(1, this.amount[index] + loss);
      this.amount[index] = damage;
      this.broken.add(index);
      const destroyed = damage >= 1;
      const { height } = b;
      if (destroyed) {
        this.heights.set(index, height);
        b.height = Math.max(2.2, height * 0.16);
        b.ruined = true;
      }
      this.events.push({ building: index, time, damage, standing: b.height / height });
      if (loss > 0.1) {
        this.fires.push({
          building: index,
          x: distance < 1 ? x : b.x,
          y: destroyed ? b.y + b.height : Math.min(Math.max(y, b.y + 2), b.y + b.height),
          z: distance < 1 ? z : b.z,
          size: destroyed ? Math.min(18, Math.max(b.width, b.depth) * 0.7) : 5 + 5 * damage,
          start: time + (destroyed ? 1.5 : 0.2),
          end: time + BURNING_TIME * (0.7 + 0.6 * b.tint),
        });
      }
      return [{ building: index, destroyed }];
    });
  }

  /** A building is as good as new. */
  repair(index: number, time: number): void {
    const b = this.city.buildings[index];
    b.height = this.heights.get(index) ?? b.height;
    b.ruined = false;
    this.heights.delete(index);
    this.amount[index] = 0;
    this.broken.delete(index);
    this.events.push({ building: index, time, damage: 0, standing: 1 });
  }

  /** Puts out the fire in a building. */
  quench(index: number, time: number): void {
    for (const f of this.fires) if (f.building === index) f.end = Math.min(f.end, time + 6);
  }

  step(time: number): void {
    if (this.fires.some((f) => f.end < time)) this.fires = this.fires.filter((f) => f.end >= time);
  }
}
