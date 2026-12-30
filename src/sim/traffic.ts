import { Random } from './random';
import { ROAD, type RoadClass, type RoadNetwork } from './roads';
import type { Terrain } from './terrain';
import { lerp } from './noise';

const SEED = 303;
const ACCELERATION = 3;
const BRAKING = 4.5;
const GAP = 2.2;
const SIGNAL_PERIOD = 26;
const SIGNAL_CLEARANCE = 3;

/** One lane in one direction of one road. */
interface Lane {
  from: number;
  to: number;
  edge: number;
  kind: RoadClass;
  axis: 0 | 1;
  /** Straight section, between the junctions at both ends. */
  x0: number;
  z0: number;
  dx: number;
  dz: number;
  length: number;
  /** Heights at both ends on ramps and bridges; other lanes follow the ground. */
  ramp: [number, number] | null;
  index: number;
  /** Vehicles in the lane, including those still in the junction before it; leader first. */
  queue: number[];
}

/** A vehicle crossing a junction follows a curve that ends where its lane begins. */
interface Turn {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  x2: number;
  z2: number;
  length: number;
  /** Heights at both ends when the curve is on a bridge. */
  ramp: [number, number] | null;
}

const ROUTE_WEIGHT: Record<RoadClass, number> = { street: 1, avenue: 2.6, boulevard: 2.6, highway: 4, ayalon: 7 };

/** Ambient city traffic: vehicles keep their distance and obey traffic lights. */
export class Traffic {
  readonly count: number;
  /** Position and heading of every vehicle at the last and the previous tick: x, y, z, heading. */
  readonly state: Float32Array;
  readonly previous: Float32Array;
  readonly isTruck: Uint8Array;
  readonly tint: Float32Array;

  private readonly rng = new Random(SEED);
  private readonly lanes: Lane[] = [];
  /** Lane ids by `edge * 2 + direction`, outwards from the middle of the road. */
  private readonly lanesOf: number[][] = [];
  /** Lanes with vehicles on them; most lanes are empty at any time. */
  private busy: Lane[] = [];
  private readonly signalled: Uint8Array;
  private readonly lane: Int32Array;
  private readonly next: Int32Array;
  /** Distance along the lane; negative while still crossing the junction before it. */
  private readonly travelled: Float64Array;
  private readonly speed: Float32Array;
  private readonly length: Float32Array;
  private readonly cruise: Float32Array;
  private readonly turns: Turn[];
  private time = 0;

  constructor(
    private readonly roads: RoadNetwork,
    private readonly terrain: Terrain,
    requested: number,
  ) {
    this.buildLanes();
    this.signalled = Uint8Array.from(roads.nodes, (node) => {
      const major = node.edges.filter((e) => roads.edges[e].kind !== 'street');
      return major.length >= 3 && new Set(major.map((e) => roads.edges[e].axis)).size === 2 ? 1 : 0;
    });

    // Spread vehicles over the lanes in proportion to how busy they should be.
    const slots: { lane: number; at: number }[] = [];
    const weights = this.lanes.map((l) => {
      const d = Math.hypot(l.x0, l.z0 - 600) / 2600;
      return l.length * ROUTE_WEIGHT[l.kind] * (1 + 2.5 * Math.exp(-d * d));
    });
    const total = weights.reduce((a, b) => a + b, 0);
    this.lanes.forEach((lane, id) => {
      const expected = (requested * weights[id]) / total;
      const room = Math.floor(lane.length / 18);
      const n = Math.min(room, Math.floor(expected + this.rng.next()));
      for (let i = n - 1; i >= 0; i--) {
        slots.push({ lane: id, at: ((i + 0.5) * lane.length) / n });
      }
    });

    this.count = slots.length;
    this.state = new Float32Array(this.count * 4);
    this.previous = new Float32Array(this.count * 4);
    this.isTruck = new Uint8Array(this.count);
    this.tint = new Float32Array(this.count);
    this.lane = new Int32Array(this.count);
    this.next = new Int32Array(this.count);
    this.travelled = new Float64Array(this.count);
    this.speed = new Float32Array(this.count);
    this.length = new Float32Array(this.count);
    this.cruise = new Float32Array(this.count);
    this.turns = slots.map(() => ({ x0: 0, z0: 0, x1: 0, z1: 0, x2: 0, z2: 0, length: 0, ramp: null }));
    slots.forEach((slot, v) => {
      this.lane[v] = slot.lane;
      this.travelled[v] = slot.at;
      this.isTruck[v] = this.rng.chance(0.09) ? 1 : 0;
      this.length[v] = this.isTruck[v] ? 9.5 : 4.5;
      this.tint[v] = this.rng.next();
      this.cruise[v] = this.rng.range(0.82, 1.12);
      this.speed[v] = ROAD[this.lanes[slot.lane].kind].speed * 0.6;
      this.lanes[slot.lane].queue.push(v);
      this.next[v] = this.chooseNext(slot.lane);
      this.writeState(v);
    });
    this.previous.set(this.state);
    this.busy = this.lanes.filter((lane) => lane.queue.length > 0);
  }

  private buildLanes(): void {
    const { nodes, edges } = this.roads;
    const setback = nodes.map(
      (node) => Math.max(...node.edges.map((e) => ROAD[edges[e].kind].width / 2)) + 1.5,
    );
    edges.forEach((edge, e) => {
      for (const direction of [0, 1]) {
        const from = direction === 0 ? edge.a : edge.b;
        const to = direction === 0 ? edge.b : edge.a;
        const dx = (nodes[to].x - nodes[from].x) / edge.length;
        const dz = (nodes[to].z - nodes[from].z) / edge.length;
        this.lanesOf[e * 2 + direction] = ROAD[edge.kind].lanes.map((offset, index) => {
          // Traffic drives on the right, which is (-dz, dx) with x east and z south.
          this.lanes.push({
            from,
            to,
            edge: e,
            kind: edge.kind,
            axis: edge.axis,
            x0: nodes[from].x + dx * setback[from] - dz * offset,
            z0: nodes[from].z + dz * setback[from] + dx * offset,
            dx,
            dz,
            length: Math.max(1, edge.length - setback[from] - setback[to]),
            ramp: edge.elevated
              ? [
                  lerp(nodes[from].y, nodes[to].y, setback[from] / edge.length),
                  lerp(nodes[from].y, nodes[to].y, 1 - setback[to] / edge.length),
                ]
              : null,
            index,
            queue: [],
          });
          return this.lanes.length - 1;
        });
      }
    });
  }

  private chooseNext(laneId: number): number {
    const lane = this.lanes[laneId];
    const { edges, nodes } = this.roads;
    const node = nodes[lane.to];
    const outermost = lane.index === ROAD[lane.kind].lanes.length - 1;
    /** How far right a road leads from here: 1 for a right turn, 0 straight on, -1 for a left turn. */
    const rightness = (e: number) => {
      const other = nodes[edges[e].a === lane.to ? edges[e].b : edges[e].a];
      return (lane.dx * (other.z - node.z) - lane.dz * (other.x - node.x)) / edges[e].length;
    };
    let options = node.edges.filter((e) => e !== lane.edge);
    if (node.divided) {
      // Leave the highway only from its outer lane, and join it only by turning right.
      const onMain = lane.kind === 'ayalon';
      const legal = options.filter((e) =>
        onMain && edges[e].kind === 'ayalon' ? true : rightness(e) > 0.5 && outermost,
      );
      options = legal.length > 0 || onMain ? legal : options;
    }
    if (options.length === 0) options.push(lane.edge);
    const weights = options.map(
      (e) => ROUTE_WEIGHT[edges[e].kind] * (edges[e].axis === lane.axis ? 2.5 : 1),
    );
    let pick = this.rng.next() * weights.reduce((a, b) => a + b, 0);
    let chosen = options.length - 1;
    for (let i = 0; i < options.length; i++) {
      pick -= weights[i];
      if (pick < 0) {
        chosen = i;
        break;
      }
    }
    const e = options[chosen];
    const candidates = this.lanesOf[e * 2 + (edges[e].a === lane.to ? 0 : 1)];
    const rightTurn = edges[e].axis !== lane.axis && rightness(e) > 0;
    return candidates[rightTurn ? candidates.length - 1 : Math.min(lane.index, candidates.length - 1)];
  }

  private isRed(lane: Lane): boolean {
    if (!this.signalled[lane.to]) return false;
    const t = (this.time + lane.to * 7.3) % SIGNAL_PERIOD;
    const start = lane.axis === 0 ? 0 : SIGNAL_PERIOD / 2;
    return !(t >= start && t < start + SIGNAL_PERIOD / 2 - SIGNAL_CLEARANCE);
  }

  /** Length of the curve between two lanes; also fills in `turn`. */
  private planTurn(from: Lane, to: Lane, turn: Turn): number {
    turn.x0 = from.x0 + from.dx * from.length;
    turn.z0 = from.z0 + from.dz * from.length;
    turn.x2 = to.x0;
    turn.z2 = to.z0;
    const ex = turn.x2 - turn.x0;
    const ez = turn.z2 - turn.z0;
    const chord = Math.hypot(ex, ez);
    // Aim for the point where both lanes would meet; roughly parallel lanes have none.
    const cross = from.dx * to.dz - from.dz * to.dx;
    let reach = Math.abs(cross) > 0.3 ? (ex * to.dz - ez * to.dx) / cross : chord / 2;
    reach = Math.min(Math.max(reach, 0), chord);
    turn.x1 = turn.x0 + from.dx * reach;
    turn.z1 = turn.z0 + from.dz * reach;
    const polygon = reach + Math.hypot(turn.x2 - turn.x1, turn.z2 - turn.z1);
    turn.length = Math.max(0.5, (chord + polygon) / 2);
    const ground = this.roads.nodes[from.to].y;
    turn.ramp = from.ramp || to.ramp ? [from.ramp?.[1] ?? ground, to.ramp?.[0] ?? ground] : null;
    return turn.length;
  }

  step(dt: number): void {
    this.time += dt;
    this.previous.set(this.state);
    for (const lane of this.busy) {
      const { queue } = lane;
      let ahead = -1;
      for (let q = 0; q < queue.length; q++) {
        const v = queue[q];
        let room = Infinity;
        if (ahead >= 0) {
          room =
            this.travelled[ahead] -
            this.travelled[v] -
            (this.length[ahead] + this.length[v]) / 2 -
            GAP;
        } else if (!this.mayLeave(v, lane)) {
          room = lane.length - this.travelled[v] - this.length[v] / 2;
        }
        const inTurn = this.travelled[v] < 0;
        const limit = ROAD[lane.kind].speed * this.cruise[v] * (inTurn ? this.turnSlowdown(v) : 1);
        const safe = Math.sqrt(2 * BRAKING * Math.max(0, room));
        const target = Math.min(limit, safe);
        const speed = this.speed[v];
        this.speed[v] =
          target > speed ? Math.min(target, speed + ACCELERATION * dt) : Math.max(target, speed - 9 * dt);
        this.travelled[v] += Math.min(this.speed[v] * dt, Math.max(0, room));
        ahead = v;
      }
    }
    // Move vehicles that reached the end of their lane into the next one.
    const entered: Lane[] = [];
    for (const lane of this.busy) {
      while (lane.queue.length > 0) {
        const v = lane.queue[0];
        if (this.travelled[v] < lane.length) break;
        const target = this.lanes[this.next[v]];
        const over = this.travelled[v] - lane.length;
        this.travelled[v] = over - this.planTurn(lane, target, this.turns[v]);
        lane.queue.shift();
        this.lane[v] = this.next[v];
        if (target.queue.length === 0) entered.push(target);
        target.queue.push(v);
        this.next[v] = this.chooseNext(this.lane[v]);
      }
    }
    // A lane that was left and entered in the same step must not be listed twice.
    this.busy = [...new Set([...this.busy, ...entered])].filter((lane) => lane.queue.length > 0);
    for (let v = 0; v < this.count; v++) this.writeState(v);
  }

  /** Vehicles take sharp turns slowly and go straight on at full speed. */
  private turnSlowdown(v: number): number {
    const t = this.turns[v];
    const detour = Math.hypot(t.x1 - t.x0, t.z1 - t.z0) + Math.hypot(t.x2 - t.x1, t.z2 - t.z1);
    const chord = Math.hypot(t.x2 - t.x0, t.z2 - t.z0);
    return detour > chord * 1.1 ? 0.5 : 1;
  }

  private mayLeave(v: number, lane: Lane): boolean {
    const remaining = lane.length - this.travelled[v];
    if (remaining > 60) return true;
    if (this.isRed(lane)) return false;
    // Do not block the junction when there is no space on the other side.
    const target = this.lanes[this.next[v]].queue;
    if (target.length === 0) return true;
    const last = target[target.length - 1];
    return last === v || this.travelled[last] > (this.length[last] + this.length[v]) / 2 + GAP;
  }

  private writeState(v: number): void {
    const lane = this.lanes[this.lane[v]];
    const s = this.travelled[v];
    let x: number;
    let z: number;
    let dx = lane.dx;
    let dz = lane.dz;
    let ramp = lane.ramp;
    let progress = s / lane.length;
    if (s >= 0) {
      x = lane.x0 + dx * s;
      z = lane.z0 + dz * s;
    } else {
      const turn = this.turns[v];
      const t = Math.max(0, 1 + s / turn.length);
      const u = 1 - t;
      ramp = turn.ramp;
      progress = t;
      x = u * u * turn.x0 + 2 * u * t * turn.x1 + t * t * turn.x2;
      z = u * u * turn.z0 + 2 * u * t * turn.z1 + t * t * turn.z2;
      dx = u * (turn.x1 - turn.x0) + t * (turn.x2 - turn.x1);
      dz = u * (turn.z1 - turn.z0) + t * (turn.z2 - turn.z1);
    }
    const i = v * 4;
    this.state[i] = x;
    this.state[i + 1] = ramp ? lerp(ramp[0], ramp[1], progress) : this.terrain.heightAt(x, z);
    this.state[i + 2] = z;
    this.state[i + 3] = Math.atan2(-dz, dx);
  }

  averageSpeed(): number {
    return this.speed.reduce((a, b) => a + b, 0) / this.count;
  }
}
