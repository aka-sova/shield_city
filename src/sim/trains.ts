import type { Terrain } from './terrain';

const SPEED = 30;
const TRAINS_PER_DIRECTION = 4;
const CARRIAGES = 8;
export const CARRIAGE_LENGTH = 24;
const TRACK_OFFSET = 2.6;

/** Commuter trains on the line between the two halves of the Ayalon highway. */
export class Trains {
  readonly count = TRAINS_PER_DIRECTION * 2 * CARRIAGES;
  /** Position and heading of every carriage at the last and the previous tick: x, y, z, heading. */
  readonly state = new Float32Array(this.count * 4);
  readonly previous = new Float32Array(this.count * 4);
  private readonly distances: number[] = [0];
  private readonly total: number;
  private travelled = 0;

  constructor(
    private readonly line: readonly (readonly [number, number])[],
    private readonly terrain: Terrain,
  ) {
    for (let i = 1; i < line.length; i++) {
      const [x0, z0] = line[i - 1];
      const [x1, z1] = line[i];
      this.distances.push(this.distances[i - 1] + Math.hypot(x1 - x0, z1 - z0));
    }
    this.total = this.distances[this.distances.length - 1];
    this.write();
    this.previous.set(this.state);
  }

  step(dt: number): void {
    this.previous.set(this.state);
    this.travelled += SPEED * dt;
    this.write();
  }

  private write(): void {
    let carriage = 0;
    for (const direction of [1, -1]) {
      for (let t = 0; t < TRAINS_PER_DIRECTION; t++) {
        for (let c = 0; c < CARRIAGES; c++) {
          const front = this.travelled + ((t + (direction > 0 ? 0 : 0.4)) * this.total) / TRAINS_PER_DIRECTION;
          const s = (((front - c * (CARRIAGE_LENGTH + 0.8)) % this.total) + this.total) % this.total;
          this.place(carriage++, direction > 0 ? s : this.total - s, direction);
        }
      }
    }
  }

  private place(carriage: number, s: number, direction: number): void {
    let i = 1;
    while (i < this.distances.length - 1 && this.distances[i] < s) i++;
    const length = this.distances[i] - this.distances[i - 1];
    const t = (s - this.distances[i - 1]) / length;
    const [x0, z0] = this.line[i - 1];
    const [x1, z1] = this.line[i];
    const dx = ((x1 - x0) / length) * direction;
    const dz = ((z1 - z0) / length) * direction;
    // Like the traffic, trains keep to the right.
    const x = x0 + (x1 - x0) * t - dz * TRACK_OFFSET;
    const z = z0 + (z1 - z0) * t + dx * TRACK_OFFSET;
    this.state.set([x, this.terrain.heightAt(x, z), z, Math.atan2(-dz, dx)], carriage * 4);
  }
}
