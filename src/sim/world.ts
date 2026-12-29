/**
 * World scale. One unit is one metre and y is up; north is -z, east is +x.
 *
 * Horizontal city distances are real, but altitudes are compressed: "space"
 * begins at 35 km rather than 100 km, and the planet is much smaller than Earth
 * so that the horizon visibly curves within the game's zoom range.
 */
export const SPACE_ALTITUDE = 35_000;
export const PLANET_RADIUS = 420_000;

/** Half-width of the terrain, beyond the horizon at the highest zoom level. */
export const WORLD_HALF_SIZE = 420_000;

export interface Settlement {
  name: string;
  x: number;
  z: number;
  radius: number;
  /** Ground level in metres. Settlements are built on flattened land. */
  elevation: number;
  kind: 'city' | 'town';
}

/** The first settlement is the city the player defends. */
export const SETTLEMENTS: readonly Settlement[] = [
  { name: 'Shield City', x: 0, z: 0, radius: 4700, elevation: 5, kind: 'city' },
  { name: 'Northmoor', x: 1500, z: -11800, radius: 1250, elevation: 22, kind: 'town' },
  { name: 'Eastgate', x: 11800, z: 0, radius: 1450, elevation: 46, kind: 'town' },
  { name: 'Southwell', x: 1500, z: 11200, radius: 1050, elevation: 18, kind: 'town' },
];

/** Centre and radius of the high-rise district. */
export const DOWNTOWN = { x: -1900, z: -300, radius: 1500 };

/** Centre and half-extents of the large city park. */
export const CENTRAL_PARK = { x: 700, z: -1500, halfX: 420, halfZ: 620 };

/** The port and industrial zone on the southern shore. */
export const INDUSTRY = { x: -2900, z: 3000, radius: 1350 };
