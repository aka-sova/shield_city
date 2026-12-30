import { beforeEach, describe, expect, it } from 'vitest';
import { Budget, INTERCEPTOR_PRICE } from '../src/sim/budget';
import { Campaign, GOAL } from '../src/sim/campaign';
import { City } from '../src/sim/city';
import { Crews } from '../src/sim/crews';
import { Damage } from '../src/sim/damage';
import { Defense } from '../src/sim/defense';
import { PlacementGrid } from '../src/sim/grid';
import { buildRoads } from '../src/sim/roads';
import { Terrain } from '../src/sim/terrain';
import { Forces, isDriving, isWorking, MAGAZINE, placeOf, repairPrice, type Unit } from '../src/sim/units';

const terrain = new Terrain();
const roads = buildRoads(terrain);

function game(money = 1000) {
  const city = new City(roads, terrain);
  const grid = new PlacementGrid(terrain, roads, city);
  const damage = new Damage(city);
  const budget = new Budget(money);
  const forces = new Forces(grid, roads, city, budget);
  const crews = new Crews(damage, budget);
  const defense = new Defense(forces, terrain, city, damage, budget, 5);
  const campaign = new Campaign(defense, forces, damage, budget);
  const state = { city, grid, damage, budget, forces, crews, defense, campaign, time: 0 };
  const run = (seconds: number, each?: () => void) => {
    for (const end = state.time + seconds; state.time < end; ) {
      state.time += 0.05;
      forces.step(state.time, 0.05);
      defense.step(state.time);
      crews.step(state.time);
      campaign.step(state.time);
      damage.step(state.time);
      each?.();
    }
  };
  const build = () => {
    forces.buy('radar', grid.nearestFree(900, 1500, 1, 900)!, state.time);
    return forces.buy('battery', grid.nearestFree(500, 2500, 2, 900)!, state.time)!;
  };
  return Object.assign(state, { run, build });
}
let g: ReturnType<typeof game>;
let battery: Unit;
beforeEach(() => {
  g = game();
  battery = g.build();
});

describe('units', () => {
  it('need time to be set up', () => {
    expect(isWorking(battery, g.time)).toBe(false);
    g.run(10);
    expect(isWorking(battery, g.time)).toBe(true);
  });

  it('move through the streets, which takes time, and leave their old place free', () => {
    g.run(10);
    const old = battery.spot;
    const goal = g.grid.nearestFree(3000, 0, 2, 1500)!;
    expect(g.forces.move(battery, goal, g.time)).toBe(true);
    expect(isWorking(battery, g.time)).toBe(false);
    let before = placeOf(battery, g.time);
    let driven = 0;
    let onRoad = 0;
    g.run(200, () => {
      const now = placeOf(battery, g.time);
      const step = Math.hypot(now.x - before.x, now.z - before.z);
      expect(step).toBeLessThan(5);
      if (isDriving(battery)) {
        driven += step;
        if (!g.city.buildingAt(now.x, now.z)) onRoad += step;
      }
      before = now;
    });
    expect(driven).toBeGreaterThan(Math.hypot(goal.x - old.x, goal.z - old.z) * 0.98);
    expect(onRoad / driven).toBeGreaterThan(0.93);
    expect(battery.move).toBeNull();
    expect(battery.spot).toBe(goal);
    expect(isWorking(battery, g.time)).toBe(true);
    expect(g.grid.blockedBy(old)).toBeNull();
    expect(g.grid.blockedBy(goal)).toBe('unit');
  });

  it('load interceptors for money, and stop when there is none left', () => {
    g.run(10);
    battery.ammunition = 2;
    g.budget.money = 5 * INTERCEPTOR_PRICE;
    g.forces.setLoading(battery, true, g.time);
    g.run(30);
    expect(battery.ammunition).toBe(7);
    expect(g.budget.money).toBe(0);
    expect(battery.isLoading).toBe(false);
    g.budget.money = 100;
    g.forces.setLoading(battery, true, g.time);
    g.run(30);
    expect(battery.ammunition).toBe(MAGAZINE);
    expect(g.budget.money).toBe(100 - 13 * INTERCEPTOR_PRICE);
  });

  it('stop working when badly hit, until they are repaired', () => {
    g.run(10);
    const { x, y, z } = battery.spot;
    expect(g.forces.explode(x + 300, y, z)).toHaveLength(0);
    expect(g.forces.explode(x + 3, y, z)).toEqual([battery]);
    expect(isWorking(battery, g.time)).toBe(false);
    const { money } = g.budget;
    const price = repairPrice(battery);
    expect(g.forces.repair(battery)).toBe(true);
    expect(g.budget.money).toBe(money - price);
    g.run(35);
    expect(battery.health).toBe(1);
    expect(isWorking(battery, g.time)).toBe(true);
  });
});

describe('repair crews', () => {
  it('rebuild what was destroyed, for money', () => {
    const { city, damage, crews, campaign, budget } = g;
    const house = city.buildings.findIndex((b) => b.kind === 'house' && b.height < 4);
    const { x, y, z, height } = city.buildings[house];
    damage.explode(x, y + 1, z, g.time);
    expect(city.buildings[house].height).toBeLessThan(height);
    expect(campaign.strength).toBeLessThan(100);
    g.run(40);
    expect(damage.amount[house]).toBe(1);
    const { money } = budget;
    const { price } = crews;
    crews.isOn = true;
    g.run(120);
    expect(damage.broken.size).toBe(0);
    expect(damage.amount[house]).toBe(0);
    expect(city.buildings[house].height).toBe(height);
    expect(campaign.strength).toBe(100);
    expect(budget.money).toBe(money - price);
  });
});

describe('campaign', () => {
  it('waits for the player at first, then attacks by itself', () => {
    g.run(300);
    expect(g.defense.attack).toBeNull();
    expect(g.campaign.startAttack(g.time)).toBe(true);
    expect(g.campaign.startAttack(g.time)).toBe(false);
    g.run(150);
    expect(g.defense.isUnderAttack).toBe(false);
    expect(g.campaign.nextAttack).toBeGreaterThan(g.time);
    g.run(100);
    expect(g.defense.attack!.number).toBe(2);
  });

  it('pays for starting early', () => {
    g.run(10);
    g.campaign.startAttack(g.time);
    while (g.defense.isUnderAttack) g.run(1);
    const bonus = g.campaign.earlyBonus(g.time);
    expect(bonus).toBeGreaterThan(5);
    const { money } = g.budget;
    g.campaign.startAttack(g.time);
    expect(g.budget.money).toBe(money + bonus);
  });

  it('is lost by a player who does nothing', () => {
    g.run(10);
    g.campaign.startAttack(g.time);
    for (let i = 0; i < 200 && g.campaign.outcome === null; i++) g.run(10);
    expect(g.campaign.outcome).toBe('lost');
    expect(g.defense.attack!.number).toBeGreaterThan(2);
    expect(g.defense.attack!.number).toBeLessThan(GOAL);
  });

  it('sends rockets to a spotted battery, which miss it if it has moved', () => {
    g.run(10);
    const near = ({ x, z }: { x: number; z: number }) =>
      g.defense.rockets.filter((r) => Math.hypot(r.path.to[0] - x, r.path.to[2] - z) < 130).length;
    const old = battery.spot;
    g.defense.spotted.push({ x: old.x, z: old.z });
    battery.isSpotted = true;
    g.forces.move(battery, g.grid.nearestFree(3500, -500, 2, 1500)!, g.time);
    g.run(120);
    expect(battery.isSpotted).toBe(false);
    g.campaign.startAttack(g.time);
    g.run(30);
    expect(near(old)).toBeGreaterThanOrEqual(3);
    expect(near(battery.spot)).toBeLessThan(3);
  });
});
