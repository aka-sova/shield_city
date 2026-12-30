import { INTERCEPTOR_PRICE, type Budget } from './budget';
import type { City } from './city';
import { isOnSpot, type Obstacle, type PlacementGrid, type Spot } from './grid';
import type { RoadNetwork } from './roads';
import { findRoute, routeAt, type Route } from './route';

export type UnitKind = 'radar' | 'battery';

export const UNITS: Record<UnitKind, { name: string; size: number; range: number; price: number }> = {
  /** Sees rockets this far away. */
  radar: { name: 'Radar', size: 1, range: 14_000, price: 40 },
  /** Its interceptors fly this far. */
  battery: { name: 'Battery', size: 2, range: 6000, price: 60 },
};

/** Interceptors in a battery. */
export const MAGAZINE = 20;
/** Seconds to load one interceptor. The battery cannot fire meanwhile. */
const LOADING_TIME = 1;

/** Seconds to set up a new unit, to pack one for a move, and to set it up again. */
const BUILDING_TIME = 8;
const PACKING_TIME = 5;
const SETUP_TIME = 6;
/** Faster than real lorries, as the time between attacks is short too. */
const CONVOY_SPEED = 45;

/** Below this health a unit does not work. */
const WORKING_HEALTH = 0.5;
/** Seconds to repair a completely destroyed unit, and the price as a share of a new one. */
const REPAIR_TIME = 30;
const REPAIR_SHARE = 0.5;
/** A blast damages units this many metres away. */
export const UNIT_BLAST_RADIUS = 45;

export interface Move {
  /** Null once the convoy is on its way: the old place is free then. */
  from: Spot | null;
  to: Spot;
  route: Route;
  leaves: number;
  arrives: number;
}

export interface Unit {
  id: number;
  kind: UnitKind;
  /** Counts the units of its kind, from 1. */
  number: number;
  /** Where it stands, or where it is going once it is on its way. */
  spot: Spot;
  /** When it is set up and starts to work. */
  readyAt: number;
  move: Move | null;
  /** 1 when intact, 0 when destroyed. */
  health: number;
  isRepairing: boolean;
  /** Interceptors ready to launch. */
  ammunition: number;
  isLoading: boolean;
  /** When the next interceptor is loaded, and when the next one can be fired. */
  nextLoad: number;
  nextShot: number;
  /** The enemy knows where it stands. */
  isSpotted: boolean;
  /** What the unit did since it was built. */
  detected: number;
  fired: number;
  stopped: number;
}

/** Too badly damaged to work. */
export const isDisabled = ({ health }: Unit) => health < WORKING_HEALTH;
export const isDriving = ({ move }: Unit) => move !== null && move.from === null;
/** Whether it stands in its place, ready to do its work. */
export const isWorking = (unit: Unit, time: number) => !unit.move && time >= unit.readyAt && !isDisabled(unit);
export const repairPrice = ({ kind, health }: Unit) => Math.ceil(UNITS[kind].price * REPAIR_SHARE * (1 - health));

/** Where a unit is right now. */
export function placeOf(unit: Unit, time: number): { x: number; y: number; z: number } {
  return isDriving(unit) ? routeAt(unit.move!.route, (time - unit.move!.leaves) * CONVOY_SPEED) : unit.spot;
}

/** Position of each lorry of a convoy, some metres behind the first one. */
export const convoyAt = ({ route, leaves }: Move, time: number, behind: number) => routeAt(route, (time - leaves) * CONVOY_SPEED - behind);

/** The player's units: buying, moving, loading and repairing them. */
export class Forces {
  readonly units: Unit[] = [];
  /** Trees removed to make room for units; only ever grows. */
  readonly clearedTrees: number[] = [];
  private ids = 0;

  constructor(
    private readonly grid: PlacementGrid,
    private readonly roads: RoadNetwork,
    private readonly city: City,
    private readonly budget: Budget,
  ) {}

  of(kind: UnitKind): Unit[] {
    return this.units.filter((u) => u.kind === kind);
  }

  /** The unit that stands at a place. */
  unitAt(x: number, z: number, margin = 0): Unit | undefined {
    return this.units.find((u) => !isDriving(u) && isOnSpot(u.spot, x, z, margin));
  }

  /** The best spot near a place for a new unit, or for `unit` to move to: a free one if there is any within `reach`. */
  findSpot(kind: UnitKind, x: number, z: number, reach: number): { spot: Spot; obstacle: Obstacle | null } {
    const { size } = UNITS[kind];
    const free = this.grid.nearestFree(x, z, size, reach);
    const spot = free ?? this.grid.spotAt(x, z, size);
    return { spot, obstacle: free ? null : this.grid.blockedBy(spot) };
  }

  /** What must be left over after buying a unit: without at least one of each kind, no attack could be stopped. */
  reserveFor(kind: UnitKind): number {
    const others = (Object.keys(UNITS) as UnitKind[]).filter((k) => k !== kind && this.of(k).length === 0);
    return others.reduce((sum, k) => sum + UNITS[k].price, 0);
  }

  canAfford(kind: UnitKind): boolean {
    return this.budget.money >= UNITS[kind].price + this.reserveFor(kind);
  }

  buy(kind: UnitKind, spot: Spot, time: number): Unit | null {
    if (spot.size !== UNITS[kind].size || this.grid.blockedBy(spot) || !this.canAfford(kind)) return null;
    this.budget.spend(UNITS[kind].price);
    this.settle(spot);
    const unit: Unit = {
      id: this.ids++,
      kind,
      number: this.of(kind).length + 1,
      spot,
      readyAt: time + BUILDING_TIME,
      move: null,
      health: 1,
      isRepairing: false,
      ammunition: kind === 'battery' ? MAGAZINE : 0,
      isLoading: false,
      nextLoad: 0,
      nextShot: 0,
      isSpotted: false,
      detected: 0,
      fired: 0,
      stopped: 0,
    };
    this.units.push(unit);
    return unit;
  }

  /** Sends a unit to another place. It packs, drives through the streets and sets up again. */
  move(unit: Unit, spot: Spot, time: number): boolean {
    if (unit.move || time < unit.readyAt || spot.size !== UNITS[unit.kind].size || this.grid.blockedBy(spot)) return false;
    this.settle(spot);
    const { x, y, z } = unit.spot;
    const route = findRoute(this.roads, [x, y, z], [spot.x, spot.y, spot.z]);
    const leaves = time + PACKING_TIME;
    unit.move = { from: unit.spot, to: spot, route, leaves, arrives: leaves + route.length / CONVOY_SPEED };
    unit.isLoading = false;
    return true;
  }

  /** Reserves a spot and clears its trees. */
  private settle(spot: Spot): void {
    this.grid.occupy(spot);
    this.city.trees.forEach((tree, i) => {
      if (isOnSpot(spot, tree.x, tree.z, tree.size * 0.3)) this.clearedTrees.push(i);
    });
  }

  /** Starts to load a battery, or stops it so that it can fire. */
  setLoading(unit: Unit, isOn: boolean, time: number): void {
    unit.isLoading = isOn && unit.kind === 'battery' && unit.ammunition < MAGAZINE && isWorking(unit, time);
    unit.nextLoad = time + LOADING_TIME;
  }

  repair(unit: Unit): boolean {
    if (unit.isRepairing || unit.move || unit.health === 1 || !this.budget.spend(repairPrice(unit))) return false;
    unit.isRepairing = true;
    return true;
  }

  /** An explosion on the ground. Returns the units it damaged. */
  explode(x: number, y: number, z: number): Unit[] {
    return this.units.filter((unit) => {
      if (isDriving(unit) || unit.health === 0) return false;
      const away = Math.hypot(unit.spot.x - x, unit.spot.y - y, unit.spot.z - z);
      if (away >= UNIT_BLAST_RADIUS) return false;
      unit.health = Math.max(0, unit.health - 0.9 * (1 - away / UNIT_BLAST_RADIUS));
      unit.isRepairing = false;
      if (isDisabled(unit)) unit.isLoading = false;
      return true;
    });
  }

  step(time: number, tick: number): void {
    for (const unit of this.units) {
      const { move } = unit;
      if (move?.from && time >= move.leaves) {
        this.grid.release(move.from);
        move.from = null;
        unit.spot = move.to;
        unit.isSpotted = false;
      }
      if (move && time >= move.arrives) {
        unit.move = null;
        unit.readyAt = time + SETUP_TIME;
      }
      if (unit.isRepairing) {
        unit.health = Math.min(1, unit.health + tick / REPAIR_TIME);
        unit.isRepairing = unit.health < 1;
      }
      if (unit.isLoading && time >= unit.nextLoad) {
        if (this.budget.spend(INTERCEPTOR_PRICE)) unit.ammunition++;
        else unit.isLoading = false;
        unit.nextLoad = time + LOADING_TIME;
        if (unit.ammunition === MAGAZINE) unit.isLoading = false;
      }
    }
  }
}
