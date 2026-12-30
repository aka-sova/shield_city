import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HIGHWAY_END } from '../src/sim/roads';
import { Simulation } from '../src/sim/simulation';
import { distanceToRiver, inland } from '../src/sim/terrain';
import { Trains } from '../src/sim/trains';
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
    for (const [row, col] of [[10, 20], [190, 195], [200, 230]]) {
      const expected = terrain.heights[row * terrain.size + col];
      expect(terrain.heightAt(terrain.lines[col], terrain.lines[row])).toBeCloseTo(expected, 3);
    }
  });

  it('has sea to the west and flat ground under every settlement', () => {
    expect(sim.terrain.heightAt(-12_000, 0)).toBeLessThan(0);
    for (const s of SETTLEMENTS) expect(sim.terrain.heightAt(s.x, s.z), s.name).toBeCloseTo(s.elevation, 1);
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

  it('carry the highway far past the neighbouring cities without gaps', () => {
    const { nodes, edges, railway } = sim.roads;
    const highway = edges.filter((e) => e.kind === 'ayalon');
    for (const direction of [-1, 1]) {
      expect(Math.max(...highway.map((e) => nodes[e.a].z * direction))).toBeGreaterThan(HIGHWAY_END - 400);
    }
    for (const e of highway) expect(e.length).toBeLessThan(400);
    for (let i = 1; i < railway.length; i++) expect(railway[i][1]).toBeGreaterThan(railway[i - 1][1]);
  });

  it('cross the highway only on bridges', () => {
    const { nodes, edges } = sim.roads;
    for (const n of nodes.filter((n) => n.divided)) {
      for (const e of n.edges) expect(['ayalon', 'street']).toContain(edges[e].kind);
    }
    expect(edges.filter((e) => e.elevated).length).toBeGreaterThan(20);
  });
});

describe('city', () => {
  it('keeps buildings off the roads', () => {
    const { nodes, edges } = sim.roads;
    let blocked = 0;
    for (const edge of edges) {
      for (const t of [0.1, 0.25, 0.5, 0.75, 0.9]) {
        const x = nodes[edge.a].x * (1 - t) + nodes[edge.b].x * t;
        const z = nodes[edge.a].z * (1 - t) + nodes[edge.b].z * t;
        if (sim.city.buildingAt(x, z)) blocked++;
      }
    }
    expect(blocked).toBe(0);
  });

  it('keeps buildings and trees out of the river and off the beach', () => {
    for (const b of sim.city.buildings) {
      expect(distanceToRiver(b.x, b.z)).toBeGreaterThan(30);
      expect(inland(b.x, b.z)).toBeGreaterThan(40);
    }
    for (const t of sim.city.trees) expect(distanceToRiver(t.x, t.z)).toBeGreaterThan(23);
  });

  it('finds a building at its own centre', () => {
    const b = sim.city.buildings[1234];
    expect(sim.city.buildingAt(b.x, b.z)).toBe(b);
  });

  it('has a varied skyline of a sensible size', () => {
    const { buildings } = sim.city;
    expect(buildings.length).toBeGreaterThan(8000);
    expect(buildings.length).toBeLessThan(70_000);
    for (const kind of ['tower', 'hotel', 'apartment', 'house', 'industrial', 'stone']) {
      expect(buildings.filter((b) => b.kind === kind).length, kind).toBeGreaterThan(20);
    }
  });
});

describe('trains', () => {
  it('run along the railway', () => {
    const { roads, terrain } = sim;
    const trains = new Trains(roads.railway, terrain);
    const start = trains.state.slice();
    for (let i = 0; i < 400; i++) trains.step(1 / 20);
    for (let c = 0; c < trains.count; c++) {
      const [x, , z] = trains.state.subarray(c * 4, c * 4 + 3);
      const nearest = Math.min(...roads.railway.map(([rx, rz]) => Math.hypot(rx - x, rz - z)));
      expect(nearest).toBeLessThan(100); // Points on the line are up to 170 m apart.
      expect(Math.hypot(x - start[c * 4], z - start[c * 4 + 2])).toBeGreaterThan(400);
    }
  });
});
