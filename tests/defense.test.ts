import { beforeEach, describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { Damage } from '../src/sim/damage';
import { Budget } from '../src/sim/budget';
import { Defense, isFollowed, TRACKING_LIMIT } from '../src/sim/defense';
import { rocketAt } from '../src/sim/flight';
import { CELL, isOnSpot, PlacementGrid } from '../src/sim/grid';
import { buildRoads } from '../src/sim/roads';
import { Terrain } from '../src/sim/terrain';
import { Forces, MAGAZINE, UNITS, type UnitKind } from '../src/sim/units';
import { describeUnit } from '../src/ui/unitInfo';

const terrain = new Terrain();
const roads = buildRoads(terrain);

/** With the usual seed, the first attack comes within reach of a battery in the south. */
function world(seed = 3) {
  const city = new City(roads, terrain);
  const grid = new PlacementGrid(terrain, roads, city);
  const damage = new Damage(city);
  const budget = new Budget(10_000);
  const forces = new Forces(grid, roads, city, budget);
  return { city, grid, damage, budget, forces, defense: new Defense(forces, terrain, city, damage, budget, seed) };
}
let w: ReturnType<typeof world>;
beforeEach(() => (w = world()));

/** Units are ready to work at this time. */
const READY = 60;
const unit = (kind: UnitKind, { forces } = w) => forces.of(kind)[0];

/** Runs one attack to its end and returns the time. */
function attack({ defense, damage, forces }: typeof w, start = READY): number {
  expect(defense.startAttack(start)).toBe(true);
  let time = start;
  while (defense.isUnderAttack) {
    time += 0.05;
    forces.step(time, 0.05);
    defense.step(time);
    damage.step(time);
    if (time > start + 300) throw new Error('The attack never ends');
  }
  return time;
}
function placeBoth({ forces, grid }: typeof w, x = 500, z = 2500) {
  expect(forces.buy('radar', grid.nearestFree(x, z, 1, 500)!, 0)).not.toBeNull();
  expect(forces.buy('battery', grid.nearestFree(x, z, 2, 500)!, 0)).not.toBeNull();
}

describe('placement grid', () => {
  it('blocks buildings, roads and water', () => {
    const { city, grid } = w;
    for (let i = 0; i < city.buildings.length; i += 97) {
      const { x, z } = city.buildings[i];
      const [column, row] = grid.cellAt(x, z);
      if (grid.obstacleAt(column, row) !== 'edge') expect(grid.obstacleAt(column, row)).not.toBeNull();
    }
    for (const edge of roads.edges.filter((e, i) => i % 53 === 0 && !e.elevated)) {
      const a = roads.nodes[edge.a];
      const b = roads.nodes[edge.b];
      expect(grid.obstacleAt(...grid.cellAt((a.x + b.x) / 2, (a.z + b.z) / 2))).not.toBeNull();
    }
    expect(grid.obstacleAt(...grid.cellAt(-4000, 0))).toBe('water');
    expect(grid.obstacleAt(...grid.cellAt(90_000, 0))).toBe('edge');
  });

  it('suggests a free spot nearby, or says what is in the way', () => {
    const { city, forces } = w;
    placeBoth(w);
    const { spot } = unit('battery');
    expect(forces.findSpot('radar', spot.x + 10, spot.z + 10, 0).obstacle).toBe('unit');
    expect(forces.findSpot('radar', spot.x, spot.z, 400).obstacle).toBeNull();
    const tower = city.buildings.find((b) => b.height > 60)!;
    expect(forces.findSpot('battery', tower.x, tower.z, 0).obstacle).not.toBeNull();
  });

  it('finds free ground where nothing stands', () => {
    const { city, grid } = w;
    for (const [x, z] of [[-300, 500], [3000, -200], [-2000, 3300], [-400, 6500]]) {
      const spot = grid.nearestFree(x, z, 2, 1500)!;
      expect(grid.blockedBy(spot)).toBeNull();
      expect(Math.hypot(spot.x - x, spot.z - z)).toBeLessThan(1500);
      for (let dx = -CELL + 1; dx < CELL; dx += 3) {
        for (let dz = -CELL + 1; dz < CELL; dz += 3) {
          if (isOnSpot(spot, spot.x + dx, spot.z + dz)) expect(city.buildingAt(spot.x + dx, spot.z + dz)).toBeUndefined();
        }
      }
    }
  });

  it('never lets two units overlap, and takes money only for what is built', () => {
    const { forces, grid, budget } = w;
    const spot = grid.nearestFree(500, 2500, 2, 1500)!;
    expect(forces.buy('battery', spot, 0)).not.toBeNull();
    expect(budget.money).toBe(10_000 - UNITS.battery.price);
    expect(forces.buy('radar', grid.spotAt(spot.x + 8, spot.z + 8, 1), 0)).toBeNull();
    expect(budget.money).toBe(10_000 - UNITS.battery.price);
    // The money for a first radar must not be spent on something else.
    budget.money = UNITS.battery.price + UNITS.radar.price - 1;
    expect(forces.canAfford('battery')).toBe(false);
    budget.money = UNITS.radar.price - 1;
    expect(forces.buy('radar', grid.nearestFree(0, 500, 1, 1500)!, 0)).toBeNull();
    expect(forces.units).toHaveLength(1);
  });
});

describe('attack', () => {
  it('does damage when nothing stops it', () => {
    attack(w);
    const { attack: result } = w.defense;
    expect(result!.intercepted).toBe(0);
    expect(result!.hits).toBeGreaterThan(3);
    expect(result!.hits + result!.harmless).toBe(result!.rockets);
    expect(w.damage.events.length).toBeGreaterThan(0);
  });

  it('is mostly stopped by a radar and a battery in the right place', () => {
    let rockets = 0;
    let intercepted = 0;
    let dangerous = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const now = world(seed);
      placeBoth(now);
      attack(now);
      const result = now.defense.attack!;
      expect(result.intercepted + result.harmless + result.hits).toBe(result.rockets);
      expect(result.fired).toBeLessThanOrEqual(MAGAZINE);
      rockets += result.rockets;
      intercepted += result.intercepted;
      dangerous += result.intercepted + result.hits;
    }
    expect(intercepted / dangerous).toBeGreaterThan(0.7);
    // Rockets that fall on empty ground are left alone.
    expect(dangerous).toBeLessThan(rockets);
  });

  it('cannot be stopped without a radar', () => {
    w.forces.buy('battery', w.grid.nearestFree(500, 2500, 2, 500)!, 0);
    attack(w);
    expect(w.defense.attack!.fired).toBe(0);
  });

  it('is only met within reach of the battery, high above the roofs', () => {
    placeBoth(w);
    const { spot } = unit('battery');
    w.defense.startAttack(READY);
    let seen = 0;
    for (let time = READY + 0.05; w.defense.isUnderAttack; time += 0.05) {
      w.defense.step(time);
      for (const { path, rocket } of w.defense.interceptors) {
        const [x, y, z] = path.to;
        expect(Math.hypot(x - spot.x, y - spot.y, z - spot.z)).toBeLessThan(UNITS.battery.range + 50);
        expect(y).toBeGreaterThan(300);
        const met = rocketAt(rocket.path, path.start + path.duration);
        expect(Math.hypot(met[0] - x, met[1] - y, met[2] - z)).toBeLessThan(1);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('is followed by the radar a few rockets at a time, until they are harmless or gone', () => {
    placeBoth(w);
    let time = READY;
    let most = 0;
    let waited = 0;
    for (let n = 0; n < 3; n++) {
      w.defense.startAttack(time);
      while (w.defense.isUnderAttack) {
        time += 0.05;
        w.defense.step(time);
        const { rockets, interceptors } = w.defense;
        const followed = rockets.filter(isFollowed);
        most = Math.max(most, followed.length);
        const waiting = rockets.filter((r) => r.state === 'flying' && r.detected !== null && !r.tracking);
        waited = Math.max(waited, waiting.length);
        // Nobody waits while the radar has room, except when that has only just become free.
        const justStopped = rockets.filter((r) => r.tracking && r.state !== 'flying' && r.ended === time);
        if (waiting.length > 0) expect(followed.length + justStopped.length).toBeGreaterThanOrEqual(TRACKING_LIMIT);
        // What it does not follow stays unknown.
        for (const r of waiting) expect(r.danger).toBeNull();
        for (const r of followed) expect(r.danger).not.toBe(false);
        for (const i of interceptors) if (i.path.start === time) expect(isFollowed(i.rocket)).toBe(true);
      }
    }
    expect(most).toBe(TRACKING_LIMIT);
    expect(waited).toBeGreaterThan(0);
    expect(w.defense.rockets.some(isFollowed)).toBe(false);
  });

  it('gives the same result for the same orders', () => {
    const results = [world(7), world(7)].map((now) => {
      placeBoth(now);
      attack(now, attack(now) + 5);
      const { damaged, units, ...rest } = now.defense.attack!;
      return { ...rest, damaged: [...damaged], units: units.size };
    });
    expect(results[0]).toEqual(results[1]);
  });

  it('grows, and pays for every rocket that is stopped', () => {
    placeBoth(w);
    const before = w.budget.money;
    const end = attack(w);
    const first = w.defense.attack!;
    expect(first.earned).toBeGreaterThan(0);
    expect(w.budget.money).toBe(before + first.earned);
    w.defense.startAttack(end);
    expect(w.defense.attack!.rockets).toBeGreaterThan(first.rockets);
  });

  it('is shared by several batteries and radars', () => {
    placeBoth(w);
    placeBoth(w, 900, 400);
    attack(w, attack(w));
    for (const u of w.forces.units) expect(u.kind === 'radar' ? u.detected + w.defense.rockets.length : u.fired).toBeGreaterThan(0);
    // Never two interceptors for one rocket at the same time.
    expect(w.defense.attack!.fired).toBeGreaterThanOrEqual(w.defense.attack!.intercepted);
  });
});

describe('damage', () => {
  it('destroys a small house at once and only scratches a tower', () => {
    const { city, damage } = w;
    const house = city.buildings.findIndex((b) => b.kind === 'house' && b.height < 4);
    const tower = city.buildings.findIndex((b) => b.kind === 'tower' && b.height > 100);
    for (const i of [house, tower]) damage.explode(city.buildings[i].x, city.buildings[i].y + 2, city.buildings[i].z, 10);
    expect(damage.amount[house]).toBe(1);
    expect(damage.amount[tower]).toBeGreaterThan(0);
    expect(damage.amount[tower]).toBeLessThan(0.2);
    expect(damage.fires.length).toBeGreaterThan(0);
    damage.step(10_000);
    expect(damage.fires).toHaveLength(0);
  });
});

describe('unit information', () => {
  it('says when a battery has no radar', () => {
    w.forces.buy('battery', w.grid.nearestFree(500, 2500, 2, 500)!, 0);
    const info = describeUnit(unit('battery'), { ...w, time: READY });
    expect(info.alert).toBe(true);
    expect(info.status).toContain('radar');
  });

  it('follows the stock and keeps the record over several attacks', () => {
    placeBoth(w);
    const [radar, battery] = [unit('radar'), unit('battery')];
    const info = () => describeUnit(battery, { ...w, time: READY });
    expect(info()).toMatchObject({ alert: false, meters: [{ value: MAGAZINE, max: MAGAZINE }] });
    expect(new Map(info().facts).get('Location')).toBe('South Tel Aviv');

    const end = attack(w);
    const { fired, intercepted, launched } = w.defense.attack!;
    expect(fired).toBeGreaterThan(0);
    expect(battery).toMatchObject({ fired, stopped: intercepted });
    expect(radar.detected).toBe(launched);
    expect(info().meters[0].value).toBe(MAGAZINE - fired);

    attack(w, end);
    expect(battery.fired).toBe(fired + w.defense.attack!.fired);
    expect(battery.stopped).toBe(intercepted + w.defense.attack!.intercepted);
  });
});
