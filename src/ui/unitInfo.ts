import { isFollowed, MAGAZINE, TRACKING_LIMIT, UNITS, type Unit, type UnitKind } from '../sim/defense';
import type { Simulation } from '../sim/simulation';
import { SETTLEMENTS } from '../sim/world';

/** Something limited: interceptors now; fuel or the unit's own health later. */
export interface Meter {
  name: string;
  value: number;
  max: number;
  /** It is bad if this is full rather than empty. */
  isLoad?: boolean;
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
  radar: `Follows up to ${TRACKING_LIMIT} rockets at a time to work out where they will fall. The battery can only fire at those.`,
  battery: 'Fires by itself at rockets that would hit something. Refilled before each attack.',
};

export const rangeText = (kind: UnitKind) => {
  const km = `${UNITS[kind].range / 1000} km`;
  return kind === 'radar' ? `Sees ${km} far` : `Reaches ${km}`;
};

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;

/** The part of the city that a place belongs to. */
function areaOf(x: number, z: number): string {
  const share = (s: (typeof SETTLEMENTS)[number]) => Math.hypot(x - s.x, z - s.z) / s.radius;
  const area = SETTLEMENTS.reduce((best, s) => (share(s) < share(best) ? s : best));
  return share(area) < 1.4 ? area.name : `Near ${area.name}`;
}

export function describeUnit(unit: Unit, { defense }: Pick<Simulation, 'defense'>): UnitInfo {
  const { kind, spot } = unit;
  const info = { name: UNITS[kind].name, range: rangeText(kind), about: ABOUT[kind], alert: false };
  const location: [string, string] = ['Location', areaOf(spot.x, spot.z)];
  if (kind === 'radar') {
    const seen = defense.rockets.filter((r) => r.state === 'flying' && r.detected !== null);
    const followed = seen.filter(isFollowed).length;
    const waiting = seen.filter((r) => r.danger === null && !isFollowed(r)).length;
    const facts: [string, string][] = [location];
    if (defense.isUnderAttack) {
      facts.push(
        ['Dangerous', String(seen.filter((r) => r.danger).length)],
        ['Harmless', String(seen.filter((r) => r.danger === false).length)],
        ['Not clear yet', String(seen.filter((r) => r.danger === null).length)],
      );
    }
    facts.push(['Rockets found', String(unit.detected)]);
    return {
      ...info,
      status: waiting ? `Busy: ${count(waiting, 'rocket')} waiting` : followed ? `Following ${count(followed, 'rocket')}` : 'Watching the sky',
      alert: waiting > 0,
      meters: [{ name: 'Rockets followed', value: followed, max: TRACKING_LIMIT, isLoad: true }],
      facts,
    };
  }
  const inFlight = defense.interceptors.filter((i) => i.battery === unit && i.state === 'flying').length;
  const decided = unit.fired - inFlight;
  const isBlind = !defense.unit('radar');
  const isEmpty = defense.ammunition === 0;
  return {
    ...info,
    status: isBlind
      ? 'Needs a radar to find rockets'
      : inFlight
        ? `${count(inFlight, 'interceptor')} in the air`
        : isEmpty
          ? 'Out of interceptors'
          : 'Ready to fire',
    alert: isBlind || isEmpty,
    meters: [{ name: 'Interceptors', value: defense.ammunition, max: MAGAZINE }],
    facts: [
      location,
      ['Fired', String(unit.fired)],
      ['Stopped', String(unit.stopped)],
      ['Hit rate', decided ? `${Math.round((unit.stopped / decided) * 100)}%` : '–'],
    ],
  };
}
