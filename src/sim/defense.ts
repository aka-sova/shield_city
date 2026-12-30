import { REWARD, type Budget } from './budget';
import type { City } from './city';
import type { Damage } from './damage';
import { interceptorAt, interceptorPath, rocketAt, type InterceptorPath, type Point, type RocketPath } from './flight';
import { Random } from './random';
import { fromGrid } from './roads';
import type { Terrain } from './terrain';
import { isWorking, MAGAZINE, UNITS, type Forces, type Unit } from './units';
import { SETTLEMENTS } from './world';

const ROCKET_FLIGHT = 60;
const ROCKET_RANGE = 33_000;
/** Seconds that the radar must follow a rocket to know where it will fall. */
const TRACKING_TIME = 2.5;
/** Rockets that a radar can follow at the same time. */
export const TRACKING_LIMIT = 8;
/** A rocket is a danger if it falls this close to a building. */
const DANGER_RADIUS = 35;

const FIRE_INTERVAL = 0.7;
const INTERCEPTOR_SPEED = 750;
/** Interceptions lower than this would shower the city with debris. */
const LOWEST_INTERCEPTION = 350;
const HIT_CHANCE = 0.9;
/** The launch rails, relative to the centre of the battery along the grid. */
export const LAUNCHERS: [along: number, across: number][] = [[-11, -9], [-11, 9], [11, 9]];

/** Rockets in the first attack, how many more come each time, and the most there can be. */
const FIRST_ATTACK = 11;
const GROWTH = 6;
const MOST_ROCKETS = 90;
/** From this attack on, the enemy may find batteries that fired, and then aims some rockets at them. */
const FIRST_SPOTTING = 2;
const SPOTTING_CHANCE = 0.5;
const ROCKETS_PER_BATTERY = 4;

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
  /** The parts of the city that most rockets are aimed at. */
  areas: { name: string; x: number; z: number }[];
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
  /** Money for the rockets that were stopped. */
  earned: number;
  /** Units that were hit. */
  units: Set<Unit>;
  start: number;
  /** Null while the attack goes on. */
  end: number | null;
}

/** Attacks, and how the units stop them. */
export class Defense {
  rockets: Rocket[] = [];
  interceptors: Interceptor[] = [];
  blasts: Blast[] = [];
  /** The current attack, or the last one. */
  attack: Attack | null = null;
  /** Batteries that the enemy found, where they stood at that moment. */
  spotted: { x: number; z: number }[] = [];
  private readonly rng: Random;
  private launches: { time: number; path: RocketPath }[] = [];
  /** Batteries that fired in this attack. */
  private readonly fought = new Set<Unit>();
  private ids = 0;

  constructor(
    private readonly forces: Forces,
    private readonly terrain: Terrain,
    private readonly city: City,
    private readonly damage: Damage,
    private readonly budget: Budget,
    seed = 909,
  ) {
    this.rng = new Random(seed);
  }

  get isUnderAttack(): boolean {
    return this.attack !== null && this.attack.end === null;
  }

  /** Rockets are launched in the south, most of them at one part of the city, or a few of them later on. */
  startAttack(time: number): boolean {
    if (this.isUnderAttack) return false;
    const { rng } = this;
    const number = (this.attack?.number ?? 0) + 1;
    const possible = SETTLEMENTS.filter((s) => Math.hypot(s.x, s.z) < 7500);
    const areas = Array.from({ length: number < 4 ? 1 : number < 8 ? 2 : 3 }, () => possible.splice(rng.int(possible.length), 1)[0]);
    const rockets = Math.min(MOST_ROCKETS, FIRST_ATTACK + GROWTH * (number - 1));
    /** Rockets aimed at batteries, spread over the attack. */
    const aimed = this.spotted.slice(0, 3).flatMap((place) => Array.from({ length: ROCKETS_PER_BATTERY }, () => place));
    this.spotted = [];
    const bearing = rng.range(-0.25, 0.4);
    let delay = 1;
    for (let i = 0; i < rockets; i++) {
      // Rockets come in groups with pauses between them.
      delay += rng.chance(0.25) ? rng.range(2, 5) : rng.range(0.25, 0.9);
      const stray = rng.chance(0.3);
      const battery = i % 3 === 2 ? aimed.pop() : undefined;
      const at = battery
        ? { ...battery, radius: 110 }
        : stray
          ? { x: rng.range(-6000, 6000), z: rng.range(-5000, 9000), radius: 1500 }
          : areas[rng.int(areas.length)];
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
    this.attack = {
      number,
      areas: areas.map(({ name, x, z }) => ({ name, x, z })),
      origin: { x: Math.sin(bearing) * ROCKET_RANGE, z: Math.cos(bearing) * ROCKET_RANGE },
      rockets,
      launched: 0,
      intercepted: 0,
      harmless: 0,
      hits: 0,
      fired: 0,
      damaged: new Set(),
      destroyed: 0,
      earned: 0,
      units: new Set(),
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
    for (const rocket of this.rockets) {
      if (rocket.state !== 'flying') continue;
      rocket.previous = rocket.position;
      rocket.position = rocketAt(rocket.path, time);
      this.checkImpact(rocket, time);
    }
    this.watch(time);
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
      this.spot(attack.number);
    }
  }

  /** The enemy finds some of the batteries by the smoke of their launches. */
  private spot(number: number): void {
    for (const unit of this.forces.of('battery')) {
      const isFound = number >= FIRST_SPOTTING && this.fought.has(unit) && this.rng.chance(SPOTTING_CHANCE);
      // Once found, a battery stays known until it moves.
      unit.isSpotted = !unit.move && (unit.isSpotted || isFound);
      if (!unit.isSpotted) continue;
      this.spotted.push({ x: unit.spot.x, z: unit.spot.z });
    }
    this.fought.clear();
  }

  /** Radars find every rocket within their range, but each can only follow some of them. */
  private watch(time: number): void {
    /** How many rockets each radar follows. */
    const load = new Map(this.forces.of('radar').filter((u) => isWorking(u, time)).map((u) => [u, 0]));
    const distance = ({ spot: { x, y, z } }: Unit, { position: [rx, ry, rz] }: Rocket) => Math.hypot(rx - x, ry - y, rz - z);
    const sees = (radar: Unit, rocket: Rocket) => distance(radar, rocket) < UNITS.radar.range;
    const waiting: { rocket: Rocket; radars: Unit[]; away: number }[] = [];
    for (const rocket of this.rockets) {
      const { tracking } = rocket;
      const isFlying = rocket.state === 'flying';
      const radars = isFlying ? [...load.keys()].filter((r) => sees(r, rocket)) : [];
      if (radars.length > 0 && rocket.detected === null) {
        rocket.detected = time;
        radars[0].detected++;
      }
      if (tracking && tracking.until === null) {
        const { radar } = tracking;
        if (rocket.danger === null && time > tracking.since + TRACKING_TIME) rocket.danger = this.isDangerous(rocket);
        // Harmless rockets need no more attention.
        if (!radars.includes(radar) || rocket.danger === false) tracking.until = time;
        else load.set(radar, load.get(radar)! + 1);
      } else if (radars.length > 0 && rocket.danger !== false) {
        waiting.push({ rocket, radars, away: Math.min(...radars.map((r) => distance(r, rocket))) });
      }
    }
    waiting.sort((a, b) => a.away - b.away);
    for (const { rocket, radars } of waiting) {
      const radar = radars.reduce((a, b) => (load.get(b)! < load.get(a)! ? b : a));
      if (load.get(radar)! >= TRACKING_LIMIT) continue;
      load.set(radar, load.get(radar)! + 1);
      rocket.tracking = { radar, since: time, until: null };
    }
  }

  /** Whether a rocket will hit a building or a unit. */
  private isDangerous({ path: { to: [x, , z] } }: Rocket): boolean {
    return (
      this.city.near(x, z, DANGER_RADIUS).length > 0 ||
      this.forces.units.some((u) => !u.move && Math.hypot(u.spot.x - x, u.spot.z - z) < DANGER_RADIUS)
    );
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
      const units = this.forces.explode(x, y, z);
      for (const unit of units) attack.units.add(unit);
      if (affected.length > 0 || units.length > 0) attack.hits++;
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

  /** Batteries engage by themselves: the most urgent danger first, one interceptor at a time for each. */
  private fire(time: number): void {
    const batteries = this.forces
      .of('battery')
      .filter((u) => u.ammunition > 0 && !u.isLoading && time >= u.nextShot && isWorking(u, time));
    if (batteries.length === 0) return;
    const dangers = this.rockets
      .filter((r) => isFollowed(r) && r.danger && !r.target)
      .sort((a, b) => a.path.start + a.path.duration - b.path.start - b.path.duration);
    // The fullest battery goes first, so that they share the work.
    for (const battery of batteries.sort((a, b) => b.ammunition - a.ammunition)) this.engage(battery, dangers, time);
  }

  private engage(battery: Unit, dangers: Rocket[], time: number): void {
    const launcher = (MAGAZINE - battery.ammunition) % LAUNCHERS.length;
    const from = launchPoint(battery, launcher);
    for (const rocket of dangers) {
      if (rocket.target) continue;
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
      battery.ammunition--;
      battery.fired++;
      battery.nextShot = time + FIRE_INTERVAL;
      this.attack!.fired++;
      this.fought.add(battery);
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
    this.attack!.earned += REWARD;
    this.budget.earn(REWARD);
  }
}

/** Whether a radar is following a rocket right now. */
export const isFollowed = ({ state, tracking }: Rocket) => state === 'flying' && tracking !== null && tracking.until === null;

/** Where interceptors leave a battery. */
export function launchPoint({ spot }: Unit, launcher: number): Point {
  const [dx, dz] = fromGrid(...LAUNCHERS[launcher]);
  return [spot.x + dx, spot.y + 5, spot.z + dz];
}
