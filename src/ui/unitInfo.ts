import { isFollowed, TRACKING_LIMIT } from '../sim/defense';
import type { Simulation } from '../sim/simulation';
import { isDriving, isWorking, MAGAZINE, placeOf, UNITS, type Unit, type UnitKind } from '../sim/units';
import { SETTLEMENTS } from '../sim/world';

/** Something limited, such as interceptors, or later fuel. */
export interface Meter {
  name: string;
  value: number;
  max: number;
  /** It is bad if this is full rather than empty. */
  isLoad?: boolean;
  /** Written instead of the numbers. */
  text?: string;
}

/** What the player can learn about a unit. */
export interface UnitInfo {
  name: string;
  /** What it does right now. */
  status: string;
  /** Something is wrong with it. */
  alert: boolean;
  range: string;
  meters: Meter[];
  /** Shown only after a click, like the facts. */
  about: string;
  facts: [name: string, value: string][];
}

const ABOUT: Record<UnitKind, string> = {
  radar: `Follows up to ${TRACKING_LIMIT} rockets at a time to work out where they will fall. Batteries can only fire at those.`,
  battery: 'Fires by itself at rockets that would hit something, but not while it loads interceptors.',
};

export const unitName = ({ kind, number }: Unit) => `${UNITS[kind].name} ${number}`;
/** Money is counted in millions. */
export const moneyText = (amount: number) => `$${amount}M`;

export const rangeText = (kind: UnitKind) => {
  const km = `${UNITS[kind].range / 1000} km`;
  return kind === 'radar' ? `Sees ${km} far` : `Reaches ${km}`;
};

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;

/** The part of the city that a place belongs to. */
function areaOf({ x, z }: { x: number; z: number }): string {
  const share = (s: (typeof SETTLEMENTS)[number]) => Math.hypot(x - s.x, z - s.z) / s.radius;
  const area = SETTLEMENTS.reduce((best, s) => (share(s) < share(best) ? s : best));
  return share(area) < 1.4 ? area.name : `Near ${area.name}`;
}

/** Why a unit does not work at the moment, if so. */
function pause(unit: Unit, time: number): { status: string; alert: boolean } | null {
  const { move, readyAt, isRepairing } = unit;
  const left = (t: number) => `${Math.max(1, Math.ceil(t - time))} s`;
  if (move) return { status: isDriving(unit) ? `Driving, arrives in ${left(move.arrives)}` : 'Packing up', alert: false };
  if (time < readyAt) return { status: `Setting up, ready in ${left(readyAt)}`, alert: false };
  if (isRepairing) return { status: isWorking(unit, time) ? 'Working while under repair' : 'Under repair', alert: false };
  if (!isWorking(unit, time)) return { status: 'Out of action, needs repair', alert: true };
  return null;
}

export function describeUnit(unit: Unit, { defense, forces, time }: Pick<Simulation, 'defense' | 'forces' | 'time'>): UnitInfo {
  const { kind, health } = unit;
  const info = { name: unitName(unit), range: rangeText(kind), about: ABOUT[kind] };
  const paused = pause(unit, time);
  const facts: [string, string][] = [['Location', areaOf(placeOf(unit, time))]];
  const condition: Meter[] = health < 1 ? [{ name: 'Condition', value: health, max: 1, text: `${Math.round(health * 100)}%` }] : [];
  if (kind === 'radar') {
    const seen = defense.rockets.filter((r) => r.state === 'flying' && r.detected !== null);
    const followed = seen.filter((r) => isFollowed(r) && r.tracking!.radar === unit).length;
    const waiting = seen.filter((r) => r.danger === null && !isFollowed(r)).length;
    if (defense.isUnderAttack) {
      facts.push(
        ['Dangerous', String(seen.filter((r) => r.danger).length)],
        ['Harmless', String(seen.filter((r) => r.danger === false).length)],
        ['Not clear yet', String(seen.filter((r) => r.danger === null).length)],
      );
    }
    facts.push(['Rockets found', String(unit.detected)]);
    const isBusy = followed === TRACKING_LIMIT && waiting > 0;
    return {
      ...info,
      status: isBusy ? `Busy: ${count(waiting, 'rocket')} waiting` : followed ? `Following ${count(followed, 'rocket')}` : 'Watching the sky',
      alert: isBusy,
      ...paused,
      meters: [{ name: 'Rockets followed', value: followed, max: TRACKING_LIMIT, isLoad: true }, ...condition],
      facts,
    };
  }
  const inFlight = defense.interceptors.filter((i) => i.battery === unit && i.state === 'flying').length;
  const decided = unit.fired - inFlight;
  const isBlind = !forces.of('radar').some((r) => isWorking(r, time));
  const isEmpty = unit.ammunition === 0;
  const status = unit.isLoading
    ? 'Loading, cannot fire'
    : isBlind
      ? 'Needs a working radar'
      : isEmpty
        ? 'Out of interceptors'
        : inFlight
          ? `${count(inFlight, 'interceptor')} in the air`
          : unit.isSpotted
            ? 'Spotted by the enemy, move it'
            : 'Ready to fire';
  facts.push(
    ['Fired', String(unit.fired)],
    ['Stopped', String(unit.stopped)],
    ['Hit rate', decided ? `${Math.round((unit.stopped / decided) * 100)}%` : '–'],
  );
  return {
    ...info,
    status,
    alert: !unit.isLoading && (isBlind || isEmpty || unit.isSpotted),
    ...paused,
    meters: [{ name: 'Interceptors', value: unit.ammunition, max: MAGAZINE }, ...condition],
    facts,
  };
}
