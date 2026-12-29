import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Simulation } from '../src/sim/simulation';
import { inland } from '../src/sim/terrain';
import { SETTLEMENTS } from '../src/sim/world';

let sim: Simulation;
beforeAll(() => {
  sim = new Simulation();
});

describe('simulation boundary', () => {
  it('does not depend on graphics, the DOM or unseeded randomness', () => {
    for (const file of readdirSync('src/sim')) {
      const source = readFileSync(`src/sim/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
      expect(source, file).not.toMatch(/from 'three|\.\.\/(render|ui)|document\.|window\.|Math\.random/);
    }
  });
});

describe('terrain', () => {
  it('matches the grid heights exactly at grid points', () => {
    const { terrain } = sim;
    for (const [row, col] of [[10, 20], [150, 150], [170, 201]]) {
      const expected = terrain.heights[row * terrain.size + col];
      expect(terrain.heightAt(terrain.lines[col], terrain.lines[row])).toBeCloseTo(expected, 3);
    }
  });

  it('has sea to the west and flat ground under every settlement', () => {
    expect(sim.terrain.heightAt(-12_000, 0)).toBeLessThan(0);
    for (const s of SETTLEMENTS) expect(sim.terrain.heightAt(s.x, s.z)).toBeCloseTo(s.elevation, 3);
  });
});

describe('roads', () => {
  it('form one connected network that reaches every settlement', () => {
    const { nodes, edges } = sim.roads;
    const seen = new Set([0]);
    for (const n of seen) {
      for (const e of nodes[n].edges) {
        seen.add(edges[e].a);
        seen.add(edges[e].b);
      }
    }
    expect(seen.size).toBe(nodes.length);
    for (const s of SETTLEMENTS) {
      expect(nodes.some((n) => Math.hypot(n.x - s.x, n.z - s.z) < 300), s.name).toBe(true);
    }
  });

  it('stay on land', () => {
    for (const n of sim.roads.nodes) expect(inland(n.x, n.z)).toBeGreaterThan(100);
  });
});

describe('city', () => {
  it('keeps buildings off the roads', () => {
    const { nodes, edges } = sim.roads;
    let blocked = 0;
    for (const edge of edges) {
      for (const t of [0.25, 0.5, 0.75]) {
        const x = nodes[edge.a].x * (1 - t) + nodes[edge.b].x * t;
        const z = nodes[edge.a].z * (1 - t) + nodes[edge.b].z * t;
        if (sim.city.buildingAt(x, z)) blocked++;
      }
    }
    expect(blocked).toBe(0);
  });

  it('finds a building at its own centre', () => {
    const b = sim.city.buildings[1234];
    expect(sim.city.buildingAt(b.x, b.z)).toBe(b);
  });

  it('has a varied skyline of a sensible size', () => {
    const { buildings } = sim.city;
    expect(buildings.length).toBeGreaterThan(8000);
    expect(buildings.length).toBeLessThan(45_000);
    for (const kind of ['tower', 'apartment', 'house', 'industrial']) {
      expect(buildings.filter((b) => b.kind === kind).length, kind).toBeGreaterThan(50);
    }
  });
});
