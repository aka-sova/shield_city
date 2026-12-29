import { expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';

it('traffic keeps flowing, stays on the roads and is reproducible', () => {
  const a = new Simulation(2500);
  const b = new Simulation(2500);
  expect(a.traffic.count).toBeGreaterThan(1500);
  let largestJump = 0;
  for (let i = 0; i < 20 * 240; i++) {
    a.step();
    if (i < 400) b.step();
    if (i === 399) expect(a.traffic.state).toEqual(b.traffic.state);
    if (i % 20 === 0) {
      const { state, previous } = a.traffic;
      for (let v = 0; v < state.length; v += 4) {
        largestJump = Math.max(
          largestJump,
          Math.hypot(state[v] - previous[v], state[v + 2] - previous[v + 2]),
        );
      }
    }
  }
  expect(a.traffic.state.every(Number.isFinite)).toBe(true);
  // The fastest vehicle covers about 1.4 m per tick; anything more would look like teleporting.
  expect(largestJump).toBeLessThan(2.5);
  expect(a.traffic.averageSpeed()).toBeGreaterThan(5);
  for (let v = 0; v < a.traffic.state.length; v += 4) {
    expect(a.city.buildingAt(a.traffic.state[v], a.traffic.state[v + 2])).toBeUndefined();
  }
}, 60_000);

it('pausing stops time and slow motion scales it', () => {
  const sim = new Simulation(200);
  sim.speed = 0;
  sim.advance(0.5);
  expect(sim.time).toBe(0);
  sim.speed = 0.5;
  for (let i = 0; i < 20; i++) sim.advance(0.1);
  expect(sim.time).toBeCloseTo(1, 1);
});
