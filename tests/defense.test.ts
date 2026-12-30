import { beforeEach, describe, expect, it } from 'vitest';
import { City } from '../src/sim/city';
import { Damage } from '../src/sim/damage';
import { Defense, isFollowed, MAGAZINE, TRACKING_LIMIT, UNITS } from '../src/sim/defense';
import { rocketAt } from '../src/sim/flight';
import { CELL, isOnSpot, PlacementGrid } from '../src/sim/grid';
import { buildRoads } from '../src/sim/roads';
import { Terrain } from '../src/sim/terrain';
import { describeUnit } from '../src/ui/unitInfo';

const terrain = new Terrain();
const roads = buildRoads(terrain);

function world(seed?: number) {
  const city = new City(roads, terrain);
  const grid = new PlacementGrid(terrain, roads, city);
  const damage = new Damage(city);
  return { city, grid, damage, defense: new Defense(grid, terrain, city, damage, seed) };
}
let w: ReturnType<typeof world>;
beforeEach(() => (w = world()));

/** Runs one attack to its end and returns the time. */
function attack({ defense, damage }: typeof w, start = 0): number {
  expect(defense.startAttack(start)).toBe(true);
  let time = start;
  while (defense.isUnderAttack) {
    time += 0.05;
    defense.step(time);
    damage.step(time);
    if (time > start + 300) throw new Error('The attack never ends');
  }
  return time;
}
function placeBoth({ defense, grid }: typeof w, x = 500, z = 2500) {
  expect(defense.place('radar', grid.nearestFree(x, z, 1, 500)!)).toBe(true);
  expect(defense.place('battery', grid.nearestFree(x, z, 2, 500)!)).toBe(true);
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
    const { city, defense } = w;
    placeBoth(w);
    const { spot } = defense.unit('battery')!;
    // A unit is not in its own way, but the other one is.
    expect(defense.findSpot('battery', spot.x, spot.z, 25)).toEqual({ spot, obstacle: null });
    expect(defense.findSpot('radar', spot.x + 10, spot.z + 10, 0).obstacle).toBe('unit');
    const tower = city.buildings.find((b) => b.height > 60)!;
    expect(defense.findSpot('battery', tower.x, tower.z, 0).obstacle).not.toBeNull();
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

  it('lets a unit move but never lets two overlap', () => {
    const { defense, grid } = w;
    const spot = grid.nearestFree(500, 2500, 2, 1500)!;
    expect(defense.place('battery', spot)).toBe(true);
    expect(grid.blockedBy(spot)).toBe('unit');
    expect(defense.place('radar', grid.spotAt(spot.x + 8, spot.z + 8, 1))).toBe(false);
    expect(defense.place('battery', grid.nearestFree(-300, 500, 2, 1500)!)).toBe(true);
    expect(grid.blockedBy(spot)).toBeNull();
    expect(defense.units).toHaveLength(1);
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
    w.defense.place('battery', w.grid.nearestFree(500, 2500, 2, 500)!);
    attack(w);
    expect(w.defense.attack!.fired).toBe(0);
  });

  it('is only met within reach of the battery, high above the roofs', () => {
    placeBoth(w);
    const { spot } = w.defense.unit('battery')!;
    w.defense.startAttack(0);
    let seen = 0;
    for (let time = 0.05; w.defense.isUnderAttack; time += 0.05) {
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
    let time = 0;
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
      const { damaged, ...rest } = now.defense.attack!;
      return { ...rest, damaged: [...damaged] };
    });
    expect(results[0]).toEqual(results[1]);
  });

  it('grows, and units cannot be moved while it lasts', () => {
    placeBoth(w);
    const end = attack(w);
    const first = w.defense.attack!.rockets;
    w.defense.startAttack(end);
    expect(w.defense.attack!.rockets).toBeGreaterThan(first);
    expect(w.defense.ammunition).toBe(MAGAZINE);
    expect(w.defense.place('battery', w.grid.nearestFree(3000, 0, 2, 1500)!)).toBe(false);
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
    w.defense.place('battery', w.grid.nearestFree(500, 2500, 2, 500)!);
    const info = describeUnit(w.defense.unit('battery')!, w);
    expect(info.alert).toBe(true);
    expect(info.status).toContain('radar');
  });

  it('follows the stock and keeps the record over several attacks', () => {
    placeBoth(w);
    const radar = w.defense.unit('radar')!;
    const battery = w.defense.unit('battery')!;
    expect(describeUnit(battery, w)).toMatchObject({ alert: false, meters: [{ value: MAGAZINE, max: MAGAZINE }] });
    expect(new Map(describeUnit(battery, w).facts).get('Location')).toBe('South Tel Aviv');

    const end = attack(w);
    const { fired, intercepted, launched } = w.defense.attack!;
    expect(fired).toBeGreaterThan(0);
    expect(battery).toMatchObject({ fired, stopped: intercepted });
    expect(radar.detected).toBe(launched);
    expect(describeUnit(battery, w).meters[0].value).toBe(MAGAZINE - fired);

    attack(w, end);
    expect(battery.fired).toBe(fired + w.defense.attack!.fired);
    expect(battery.stopped).toBe(intercepted + w.defense.attack!.intercepted);
  });
});
