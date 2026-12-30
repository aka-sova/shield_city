import { Budget } from './budget';
import { Campaign } from './campaign';
import { City } from './city';
import { Crews } from './crews';
import { Damage } from './damage';
import { Defense } from './defense';
import { PlacementGrid } from './grid';
import { buildRoads, type RoadNetwork } from './roads';
import { Terrain } from './terrain';
import { Traffic } from './traffic';
import { Trains } from './trains';
import { Forces } from './units';

export const TICK = 1 / 20;
const MAX_TICKS_PER_FRAME = 12;

export type TimeOfDay = 'day' | 'sunset' | 'night';
export type Weather = 'clear' | 'cloudy' | 'rain';

/**
 * The whole game world, independent of graphics. It advances in fixed ticks, so
 * the same inputs always give the same result whatever the frame rate.
 */
export class Simulation {
  readonly terrain = new Terrain();
  readonly roads: RoadNetwork = buildRoads(this.terrain);
  readonly city = new City(this.roads, this.terrain);
  readonly grid = new PlacementGrid(this.terrain, this.roads, this.city);
  readonly damage = new Damage(this.city);
  readonly budget = new Budget();
  readonly forces = new Forces(this.grid, this.roads, this.city, this.budget);
  readonly crews = new Crews(this.damage, this.budget);
  readonly defense: Defense;
  readonly campaign: Campaign;
  readonly traffic: Traffic;
  readonly trains = new Trains(this.roads.railway, this.terrain);
  /** Conditions belong to the simulation because they will affect defenses later. */
  timeOfDay: TimeOfDay = 'day';
  weather: Weather = 'clear';
  /** Game seconds per real second; 0 pauses. */
  speed = 1;
  time = 0;
  private pending = 0;

  /** `seed` decides about the attacks; the city is always the same. */
  constructor(vehicles = 6500, seed?: number) {
    this.defense = new Defense(this.forces, this.terrain, this.city, this.damage, this.budget, seed);
    this.campaign = new Campaign(this.defense, this.forces, this.damage, this.budget);
    this.traffic = new Traffic(this.roads, this.terrain, vehicles);
  }

  step(): void {
    this.time += TICK;
    this.traffic.step(TICK);
    this.trains.step(TICK);
    this.forces.step(this.time, TICK);
    this.defense.step(this.time);
    this.crews.step(this.time);
    this.campaign.step(this.time);
    this.damage.step(this.time);
  }

  /** Advances by real time. Returns how far we are between the last two ticks, in [0, 1). */
  advance(realSeconds: number): number {
    this.pending += realSeconds * this.speed;
    // After a long stall, skip the lost time instead of freezing while catching up.
    this.pending = Math.min(this.pending, TICK * MAX_TICKS_PER_FRAME);
    while (this.pending >= TICK) {
      this.pending -= TICK;
      this.step();
    }
    return this.pending / TICK;
  }
}
