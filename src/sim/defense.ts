import type { City } from './city';
import type { Damage } from './damage';
import { interceptorAt, interceptorPath, rocketAt, type InterceptorPath, type Point, type RocketPath } from './flight';
import { fromGrid } from './roads';
import { isOnSpot, type Obstacle, type PlacementGrid, type Spot } from './grid';
import { Random } from './random';
import type { Terrain } from './terrain';
import { SETTLEMENTS } from './world';

export type UnitKind = 'radar' | 'battery';

export const UNITS: Record<UnitKind, { name: string; size: number; range: number }> = {
  /** Sees rockets this far away. */
  radar: { name: 'Radar', size: 1, range: 14_000 },
  /** Its interceptors fly this far. */
  battery: { name: 'Battery', size: 2, range: 6000 },
};

export interface Unit {
  kind: UnitKind;
  spot: Spot;
  /** What the unit did since it was built. */
  detected: number;
  fired: number;
  stopped: number;
}

const ROCKET_FLIGHT = 60;
const ROCKET_RANGE = 33_000;
/** Seconds that the radar must follow a rocket to know where it will fall. */
const TRACKING_TIME = 2.5;
/** Rockets that a radar can follow at the same time. */
export const TRACKING_LIMIT = 8;
/** A rocket is a danger if it falls this close to a building. */
const DANGER_RADIUS = 35;

export const MAGAZINE = 20;
const FIRE_INTERVAL = 0.7;
const INTERCEPTOR_SPEED = 750;
/** Interceptions lower than this would shower the city with debris. */
const LOWEST_INTERCEPTION = 350;
const HIT_CHANCE = 0.9;
/** The launch rails, relative to the centre of the battery along the grid. */
export const LAUNCHERS: [along: number, across: number][] = [[-11, -9], [-11, 9], [11, 9]];

/** How long finished things stay in the lists, so that their smoke can drift away. */
const AFTERMATH = 16;

export interface Rocket {
  id: number;
  path: RocketPath;
  /** Position now and one tick ago. */
  position: Point;
  previous: Point;
  state: 'flying' | 'intercepted' | 'landed';
  detected: number | null;
  /** The radar follows it, or did until some moment. It can only follow a few rockets at a time. */
  tracking: { radar: Unit; since: number; until: number | null } | null;
  /** Known once the radar has followed it for a moment: will it hit something? */
  danger: boolean | null;
  target: Interceptor | null;
  ended: number;
}

export interface Interceptor {
  id: number;
  path: InterceptorPath;
  /** The battery that fired it. */
  battery: Unit;
  rocket: Rocket;
  launcher: number;
  state: 'flying' | 'hit' | 'missed';
  ended: number;
}

export type BlastKind = 'air' | 'miss' | 'ground' | 'water' | 'building' | 'collapse';

export interface Blast {
  id: number;
  kind: BlastKind;
  x: number;
  y: number;
  z: number;
  time: number;
  size: number;
}

export interface Attack {
  number: number;
  /** The part of the city that most rockets are aimed at. */
  area: string;
  target: { x: number; z: number };
  /** Where the rockets are launched. */
  origin: { x: number; z: number };
  rockets: number;
  launched: number;
  intercepted: number;
  /** Fell where they did no harm. */
  harmless: number;
  hits: number;
  fired: number;
  damaged: Set<number>;
  destroyed: number;
  start: number;
  /** Null while the attack goes on. */
  end: number | null;
}

/** Rockets, and the units that stop them. */
export class Defense {
  readonly units: Unit[] = [];
  rockets: Rocket[] = [];
  interceptors: Interceptor[] = [];
  blasts: Blast[] = [];
  /** The current attack, or the last one. */
  attack: Attack | null = null;
  /** Interceptors ready to launch. */
  ammunition = MAGAZINE;
  /** Trees removed to make room for units; only ever grows. */
  readonly clearedTrees: number[] = [];
  private readonly rng: Random;
  private launches: { time: number; path: RocketPath }[] = [];
  private nextShot = 0;
  private ids = 0;

  constructor(
    private readonly grid: PlacementGrid,
    private readonly terrain: Terrain,
    private readonly city: City,
    private readonly damage: Damage,
    seed = 909,
  ) {
    this.rng = new Random(seed);
  }

  get isUnderAttack(): boolean {
    return this.attack !== null && this.attack.end === null;
  }

  unit(kind: UnitKind): Unit | undefined {
    return this.units.find((u) => u.kind === kind);
  }

  unitAt(x: number, z: number, margin = 0): Unit | undefined {
    return this.units.find((u) => isOnSpot(u.spot, x, z, margin));
  }

  /** The best spot for a unit near a place: a free one if there is any within `reach`. */
  findSpot(kind: UnitKind, x: number, z: number, reach: number): { spot: Spot; obstacle: Obstacle | null } {
    // A unit does not block itself when it moves by a few metres.
    const current = this.unit(kind);
    if (current) this.grid.release(current.spot);
    const { size } = UNITS[kind];
    const free = this.grid.nearestFree(x, z, size, reach);
    const spot = free ?? this.grid.spotAt(x, z, size);
    const obstacle = free ? null : this.grid.blockedBy(spot);
    if (current) this.grid.occupy(current.spot);
    return { spot, obstacle };
  }

  /** Places a unit, or moves it if it is already on the map. Not possible during an attack. */
  place(kind: UnitKind, spot: Spot): boolean {
    if (this.isUnderAttack) return false;
    const current = this.unit(kind);
    if (current) this.grid.release(current.spot);
    if (spot.size !== UNITS[kind].size || this.grid.blockedBy(spot)) {
      if (current) this.grid.occupy(current.spot);
      return false;
    }
    this.grid.occupy(spot);
    if (current) current.spot = spot;
    else this.units.push({ kind, spot, detected: 0, fired: 0, stopped: 0 });
    this.city.trees.forEach((tree, i) => {
      if (isOnSpot(spot, tree.x, tree.z, tree.size * 0.3)) this.clearedTrees.push(i);
    });
    return true;
  }

  /** Rockets are launched in the south, most of them at one part of the city. */
  startAttack(time: number): boolean {
    if (this.isUnderAttack) return false;
    const { rng } = this;
    const areas = SETTLEMENTS.filter((s) => Math.hypot(s.x, s.z) < 7500);
    const area = areas[rng.int(areas.length)];
    const number = (this.attack?.number ?? 0) + 1;
    const rockets = Math.min(30, 8 + 3 * number);
    const bearing = rng.range(-0.25, 0.4);
    let delay = 1;
    for (let i = 0; i < rockets; i++) {
      // Rockets come in groups with pauses between them.
      delay += rng.chance(0.25) ? rng.range(2, 5) : rng.range(0.25, 0.9);
      const stray = rng.chance(0.3);
      const at = stray ? { x: rng.range(-6000, 6000), z: rng.range(-5000, 9000), radius: 1500 } : area;
      const direction = rng.range(0, 2 * Math.PI);
      const d = Math.sqrt(rng.next()) * at.radius * 0.95;
      const x = at.x + Math.cos(direction) * d;
      const z = at.z + Math.sin(direction) * d;
      const from = bearing + rng.range(-0.04, 0.04);
      const range = ROCKET_RANGE * rng.range(0.97, 1.03);
      const fromX = x + Math.sin(from) * range;
      const fromZ = z + Math.cos(from) * range;
      this.launches.push({
        time: time + delay,
        path: {
          from: [fromX, Math.max(0, this.terrain.heightAt(fromX, fromZ)), fromZ],
          to: [x, Math.max(0, this.terrain.heightAt(x, z)), z],
          start: time + delay,
          duration: ROCKET_FLIGHT * rng.range(0.98, 1.02),
        },
      });
    }
    this.ammunition = MAGAZINE;
    this.attack = {
      number,
      area: area.name,
      target: { x: area.x, z: area.z },
      origin: { x: Math.sin(bearing) * ROCKET_RANGE, z: Math.cos(bearing) * ROCKET_RANGE },
      rockets,
      launched: 0,
      intercepted: 0,
      harmless: 0,
      hits: 0,
      fired: 0,
      damaged: new Set(),
      destroyed: 0,
      start: time,
      end: null,
    };
    return true;
  }

  step(time: number): void {
    while (this.launches.length > 0 && this.launches[0].time <= time) {
      const { path } = this.launches.shift()!;
      this.rockets.push({
        id: this.ids++,
        path,
        position: rocketAt(path, time),
        previous: rocketAt(path, time),
        state: 'flying',
        detected: null,
        tracking: null,
        danger: null,
        target: null,
        ended: 0,
      });
      this.attack!.launched++;
    }
    const radar = this.unit('radar');
    for (const rocket of this.rockets) {
      if (rocket.state !== 'flying') continue;
      rocket.previous = rocket.position;
      rocket.position = rocketAt(rocket.path, time);
      this.checkImpact(rocket, time);
    }
    if (radar) this.watch(radar, time);
    this.fire(time);
    for (const interceptor of this.interceptors) {
      if (interceptor.state === 'flying' && time >= interceptor.path.start + interceptor.path.duration) this.meet(interceptor, time);
    }
    const isRecent = (t: number) => t > time - AFTERMATH;
    this.rockets = this.rockets.filter((r) => r.state === 'flying' || isRecent(r.ended));
    this.interceptors = this.interceptors.filter((i) => i.state === 'flying' || isRecent(i.ended));
    this.blasts = this.blasts.filter((b) => isRecent(b.time));
    const { attack } = this;
    if (
      attack &&
      attack.end === null &&
      this.launches.length === 0 &&
      ![...this.rockets, ...this.interceptors].some((o) => o.state === 'flying')
    ) {
      attack.end = time;
    }
  }

  /** The radar finds every rocket within its range, but can only follow some of them. */
  private watch(radar: Unit, time: number): void {
    const { x, y, z } = radar.spot;
    const distanceTo = ({ position: [rx, ry, rz] }: Rocket) => Math.hypot(rx - x, ry - y, rz - z);
    const waiting: Rocket[] = [];
    let followed = 0;
    for (const rocket of this.rockets) {
      const { tracking } = rocket;
      const isVisible = rocket.state === 'flying' && distanceTo(rocket) < UNITS.radar.range;
      if (isVisible && rocket.detected === null) {
        rocket.detected = time;
        radar.detected++;
      }
      if (tracking && tracking.until === null) {
        if (rocket.danger === null && time > tracking.since + TRACKING_TIME) {
          const [tx, , tz] = rocket.path.to;
          rocket.danger = this.city.near(tx, tz, DANGER_RADIUS).length > 0;
        }
        // Harmless rockets need no more attention.
        if (!isVisible || rocket.danger === false) tracking.until = time;
        else followed++;
      } else if (isVisible && rocket.danger !== false) waiting.push(rocket);
    }
    if (waiting.length === 0 || followed >= TRACKING_LIMIT) return;
    waiting.sort((a, b) => distanceTo(a) - distanceTo(b));
    for (const rocket of waiting.slice(0, TRACKING_LIMIT - followed)) rocket.tracking = { radar, since: time, until: null };
  }

  private checkImpact(rocket: Rocket, time: number): void {
    const { position, previous } = rocket;
    if (position[1] > 420) return;
    // A rocket covers about 30 m per tick, further than many buildings are wide.
    const steps = 8;
    for (let s = 1; s <= steps; s++) {
      const [x, y, z] = [0, 1, 2].map((k) => previous[k] + ((position[k] - previous[k]) * s) / steps);
      const building = this.city.buildingAt(x, z);
      const ground = this.terrain.heightAt(x, z);
      const isLast = s === steps && time >= rocket.path.start + rocket.path.duration;
      const inBuilding = building !== undefined && y <= building.y + building.height;
      if (!inBuilding && y > Math.max(0, ground) && !isLast) continue;
      rocket.state = 'landed';
      rocket.ended = time;
      rocket.position = [x, y, z];
      const attack = this.attack!;
      const affected = this.damage.explode(x, y, z, time);
      if (affected.length > 0) attack.hits++;
      else attack.harmless++;
      for (const { building: index, destroyed } of affected) {
        attack.damaged.add(index);
        if (!destroyed) continue;
        attack.destroyed++;
        const b = this.city.buildings[index];
        this.addBlast('collapse', [b.x, b.y, b.z], time + 0.1, Math.max(b.width, b.depth));
      }
      this.addBlast(ground < 0 && !inBuilding ? 'water' : inBuilding ? 'building' : 'ground', [x, Math.max(y, 0), z], time, 24);
      return;
    }
  }

  private addBlast(kind: BlastKind, [x, y, z]: Point, time: number, size: number): void {
    this.blasts.push({ id: this.ids++, kind, x, y, z, time, size });
  }

  /** The battery engages by itself: the most urgent danger first, one interceptor at a time for each. */
  private fire(time: number): void {
    const battery = this.unit('battery');
    if (!battery || this.ammunition === 0 || time < this.nextShot) return;
    const dangers = this.rockets
      .filter((r) => isFollowed(r) && r.danger && !r.target)
      .sort((a, b) => a.path.start + a.path.duration - b.path.start - b.path.duration);
    for (const rocket of dangers) {
      const launcher = (MAGAZINE - this.ammunition) % LAUNCHERS.length;
      const from = launchPoint(battery, launcher);
      const duration = this.timeToMeet(rocket, from, time);
      if (duration === null) continue;
      const interceptor: Interceptor = {
        id: this.ids++,
        path: interceptorPath(from, rocketAt(rocket.path, time + duration), time, duration),
        battery,
        rocket,
        launcher,
        state: 'flying',
        ended: 0,
      };
      this.interceptors.push(interceptor);
      rocket.target = interceptor;
      this.ammunition--;
      this.attack!.fired++;
      battery.fired++;
      this.nextShot = time + FIRE_INTERVAL;
      return;
    }
  }

  /** Flight time to the first place where an interceptor launched now meets the rocket, or null. */
  private timeToMeet(rocket: Rocket, from: Point, time: number): number | null {
    const { path } = rocket;
    for (let t = 2; time + t < path.start + path.duration; t += 0.2) {
      const [x, y, z] = rocketAt(path, time + t);
      const distance = Math.hypot(x - from[0], y - from[1], z - from[2]);
      if (distance > UNITS.battery.range || y < LOWEST_INTERCEPTION) continue;
      const needed = 1.5 + distance / INTERCEPTOR_SPEED;
      if (needed > t) continue;
      // Too early: wait until the rocket has come closer.
      return t < needed + 0.5 ? t : null;
    }
    return null;
  }

  private meet(interceptor: Interceptor, time: number): void {
    const { rocket } = interceptor;
    interceptor.ended = time;
    rocket.target = null;
    const isHit = rocket.state === 'flying' && this.rng.chance(HIT_CHANCE);
    interceptor.state = isHit ? 'hit' : 'missed';
    this.addBlast(isHit ? 'air' : 'miss', interceptorAt(interceptor.path, time), time, isHit ? 30 : 12);
    if (!isHit) return;
    rocket.state = 'intercepted';
    rocket.ended = time;
    this.attack!.intercepted++;
    interceptor.battery.stopped++;
  }
}

/** Whether a radar is following a rocket right now. */
export const isFollowed = ({ state, tracking }: Rocket) => state === 'flying' && tracking !== null && tracking.until === null;

/** Where interceptors leave a battery. */
export function launchPoint({ spot }: Unit, launcher: number): Point {
  const [dx, dz] = fromGrid(...LAUNCHERS[launcher]);
  return [spot.x + dx, spot.y + 5, spot.z + dz];
}
