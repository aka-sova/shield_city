/**
 * World scale. One unit is one metre and y is up; north is -z, east is +x.
 *
 * Horizontal distances are real, but altitudes are compressed: "space" begins at
 * 35 km rather than 100 km, and the planet is much smaller than Earth so that the
 * horizon visibly curves within the game's zoom range.
 */
export const SPACE_ALTITUDE = 35_000;
export const PLANET_RADIUS = 420_000;

/** Half-width of the terrain, beyond the horizon at the highest zoom level. */
export const WORLD_HALF_SIZE = 420_000;

/** Converts real coordinates to the game map. The origin is in the middle of Tel Aviv. */
export const fromLatLon = (lat: number, lon: number): [x: number, z: number] => [
  (lon - 34.781) * 94_400,
  -(lat - 32.08) * 110_900,
];

export interface Settlement {
  name: string;
  x: number;
  z: number;
  radius: number;
  /** Ground level in metres. Settlements are built on flattened land. */
  elevation: number;
  /** Suburban places have houses with gardens around a denser centre. */
  character: 'city' | 'dense' | 'suburban';
  /** Name shown on the map. Several overlapping areas may form one city. */
  label?: 'city' | 'town';
}

/**
 * Tel Aviv and its neighbours, roughly where they are in reality. Streets and
 * buildings are generated: the map should be recognizable, not an exact copy.
 */
export const SETTLEMENTS: readonly Settlement[] = [
  { name: 'Tel Aviv', x: -150, z: 0, radius: 2500, elevation: 5, character: 'city', label: 'city' },
  { name: 'Jaffa', x: -2000, z: 3150, radius: 1700, elevation: 5, character: 'city', label: 'town' },
  { name: 'South Tel Aviv', x: 100, z: 3000, radius: 1700, elevation: 5, character: 'city' },
  { name: 'North Tel Aviv', x: 1150, z: -3900, radius: 1850, elevation: 5, character: 'dense' },
  { name: 'Ramat Gan', x: 3100, z: -250, radius: 1750, elevation: 5, character: 'dense', label: 'town' },
  { name: 'Givatayim', x: 2650, z: 1250, radius: 1250, elevation: 5, character: 'dense' },
  { name: 'Bnei Brak', x: 5000, z: 250, radius: 1350, elevation: 5, character: 'dense', label: 'town' },
  { name: 'Holon', x: -400, z: 6500, radius: 1750, elevation: 5, character: 'dense', label: 'town' },
  { name: 'Bat Yam', x: -3300, z: 6300, radius: 1400, elevation: 5, character: 'dense', label: 'town' },
  // Unnamed on the map; they join the neighbouring cities into one urban area.
  { name: 'Yad Eliyahu', x: 1950, z: 2750, radius: 1150, elevation: 5, character: 'dense' },
  { name: 'Azor', x: 1750, z: 5250, radius: 1000, elevation: 5, character: 'dense' },
  { name: 'Hadar Yosef', x: 3000, z: -2850, radius: 1000, elevation: 5, character: 'dense' },
  { name: 'Ramat HaSharon', x: 3000, z: -6750, radius: 1150, elevation: 8, character: 'suburban' },
  { name: 'Kiryat Ono', x: 6700, z: 1500, radius: 1000, elevation: 14, character: 'suburban' },
  { name: 'Herzliya', x: 4100, z: -9600, radius: 1650, elevation: 12, character: 'suburban', label: 'town' },
  { name: 'Petah Tikva', x: 9500, z: 350, radius: 1800, elevation: 28, character: 'suburban', label: 'town' },
  { name: 'Rishon LeZion', x: -1500, z: 11900, radius: 1900, elevation: 14, character: 'suburban', label: 'town' },
];

/** Cities beyond the detailed map: lights at night and names from high above. */
export const DISTANT_CITIES: readonly { name: string; lat: number; lon: number; size: number; label?: boolean }[] = [
  { name: 'Haifa', lat: 32.79, lon: 35.01, size: 1, label: true },
  { name: 'Jerusalem', lat: 31.775, lon: 35.21, size: 1.2, label: true },
  { name: 'Beersheba', lat: 31.25, lon: 34.79, size: 0.7, label: true },
  { name: 'Netanya', lat: 32.32, lon: 34.86, size: 0.55 },
  { name: 'Ashdod', lat: 31.8, lon: 34.66, size: 0.6 },
  { name: 'Ashkelon', lat: 31.67, lon: 34.58, size: 0.4 },
  { name: 'Rehovot', lat: 31.89, lon: 34.81, size: 0.5 },
  { name: 'Lod', lat: 31.945, lon: 34.89, size: 0.45 },
  { name: 'Kfar Saba', lat: 32.18, lon: 34.91, size: 0.55 },
  { name: 'Modiin', lat: 31.9, lon: 35.01, size: 0.35 },
  { name: 'Hadera', lat: 32.44, lon: 34.92, size: 0.35 },
  { name: 'Nazareth', lat: 32.7, lon: 35.3, size: 0.45 },
  { name: 'Tiberias', lat: 32.79, lon: 35.53, size: 0.25 },
  { name: 'Nablus', lat: 32.22, lon: 35.26, size: 0.4 },
  { name: 'Ramallah', lat: 31.9, lon: 35.2, size: 0.4 },
  { name: 'Hebron', lat: 31.53, lon: 35.1, size: 0.4 },
  { name: 'Gaza', lat: 31.5, lon: 34.46, size: 0.6 },
  { name: 'Amman', lat: 31.95, lon: 35.92, size: 1.5 },
  { name: 'Irbid', lat: 32.55, lon: 35.85, size: 0.6 },
  { name: 'Beirut', lat: 33.88, lon: 35.53, size: 1.1 },
  { name: 'Sidon', lat: 33.55, lon: 35.38, size: 0.35 },
  { name: 'Damascus', lat: 33.51, lon: 36.29, size: 1.2 },
  { name: 'El Arish', lat: 31.12, lon: 33.8, size: 0.3 },
  { name: 'Port Said', lat: 31.2, lon: 32.3, size: 0.6 },
];

/** Old Jaffa stands on a hill above the sea. */
export const JAFFA_HILL = { x: -2650, z: 2860, radius: 270, height: 26 };

/** Clusters of towers: position, spread, and how tall and dense they are. */
export const TOWER_CLUSTERS = [
  { x: 1080, z: 640, spread: 620, strength: 1 }, // along the Ayalon highway
  { x: 1980, z: -330, spread: 430, strength: 1.1 }, // Ramat Gan business district
  { x: -800, z: 1650, spread: 420, strength: 0.6 }, // Rothschild Boulevard
  { x: 1350, z: -1150, spread: 420, strength: 0.55 },
];

export const INDUSTRY = { x: 900, z: 5000, radius: 800 };

/** Well-known places. Generated buildings and trees keep `clear` metres away. */
export const LANDMARKS = {
  azrieli: { x: 1010, z: 600, clear: 120 },
  roundTower: { x: 1990, z: -390, clear: 46 },
  powerStation: { x: -330, z: -2640, clear: 150 },
  ferrisWheel: { x: 1950, z: -2430, clear: 60 },
  marina: { z: -730 },
  jaffaPort: { z: 3230 },
} as const;
