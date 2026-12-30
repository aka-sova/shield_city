# Shield City

A 3D browser game about defending a city from waves of aerial threats. The city resembles Tel Aviv
and its neighbours. It is developed in phases; **phases 1 to 3** are done: the world
and a playable game with attacks, money, building, repairs, ammunition and moving units.

## Run it

On Windows, double-click `play.bat`. It needs [Node.js](https://nodejs.org). Or, in a terminal:

```
npm install
npm run dev
```

Then open http://localhost:5173.

| Control | Action |
|---|---|
| Click | Show information about a unit; or place one, after choosing Buy or Move |
| Hover | Show the state, stock and range of a unit |
| Click or drag on the minimap | Look at another place, or select a unit |
| Esc | Stop placing, or close the information |
| Drag, WASD or arrows | Move |
| Scroll, + and - | Zoom, from a street corner to space |
| Right-drag, Q/E and R/F | Turn and tilt, up into the sky when low |
| 1, 2, 3, 4 | Fly to street, city, region, space |
| Space | Pause |
| T | Next time of day |
| M | Show or hide the minimap |
| O | Graphics settings |
| I | Show performance figures |

`npm test` runs the tests, `npm run typecheck` checks the types and `npm run build` creates the
website in `dist/`.

## The city

The coast, the Yarkon river, the Ayalon highway with its railway, the neighbouring cities and the
best-known landmarks are roughly where they are in reality. Streets and other buildings are
generated, so the map is recognizable but not an exact copy. `src/sim/world.ts` holds the places;
`fromLatLon` converts real coordinates to the game map.

Time of day and weather belong to the simulation, because they will affect the defenses later.

## The game

Buy a radar and a battery, then start the first attack. Later attacks come by themselves 100 seconds
after the last one ended; starting one early pays a bonus. Each attack is larger than the one before,
and from the fourth on it aims at several parts of the city. The city's strength falls with every
damaged or destroyed building and rises again with repairs. The game is lost at 0% and won after 12
attacks, and it can go on after that.

- **Money** comes from every rocket that is stopped and from every attack survived. It pays for units,
  interceptors and repairs.
- **Batteries** hold 20 interceptors and are loaded only on the player's order. They cannot fire
  while they load.
- **Moving** a unit takes time: it packs, drives through the streets as a convoy and sets up again.
  From the second attack on, the enemy may spot a battery that fired and aims rockets at it, until it
  moves.
- **Repair crews** work on three buildings at a time, the cheap work first, for as long as they are
  switched on and there is money. Units that are hit are repaired one by one, on order.

All these numbers are constants at the top of `budget.ts`, `campaign.ts`, `crews.ts`, `units.ts` and
`defense.ts` in `src/sim/`.

## The defense

Rockets come from the south, most of them towards parts of the city that are not known in advance. A
radar has to follow a rocket for a moment before it is clear where it will fall. It can follow 8
rockets at a time, each shown by a green beam; it drops the harmless ones, and the others wait their
turn as small dots. Several radars share the work. Batteries can only fire at rockets that a radar
follows. They fire by themselves at those that would hit something (red markers) and ignore those
that fall on empty ground (grey markers). The range of a unit is a half sphere, not just a circle.

Units stand on a grid of 20 m squares that follows the streets. The radar needs one free square, the
battery 2 x 2. Roads, buildings, water, slopes, landmarks and other units block a square. The grid
is only visible around the mouse while placing, and a pin marks the chosen place from far away. The
camera never moves by itself while placing.

- In `src/sim/`, `grid.ts` knows which squares are free, `units.ts` buys, moves, loads and repairs the
  units, `route.ts` finds their way through the streets, `defense.ts` runs the attacks, `flight.ts`
  computes the paths, `damage.ts` keeps the state of the buildings, `crews.ts` repairs them, and
  `campaign.ts` decides when attacks come and when the game is won or lost.
- `src/render/battle.ts` draws it all, with smoke and fire from `particles.ts`, models from
  `units.ts`, the grid from `planning.ts`, and radar beams and range domes from `coverage.ts`. Smoke depends only on the time since something
  happened, so it needs no state of its own.
- `src/ui/command.ts` takes the player's orders. `inspector.ts` finds the unit under the mouse and
  shows it in the tooltip and the panel; `minimap.ts` draws the map.
- `src/ui/unitInfo.ts` decides what the player reads about a unit. Add new values there: a `Meter`
  for something that runs out (stock, later fuel or damage) appears in both the tooltip and the
  panel, a fact only in the panel.

The minimap shows only rockets that the radar has found. Those beyond its edge wait at the edge.

## Graphics settings

Small things such as people, parked cars and shop signs exist only near the camera. `nearField.ts`
creates them area by area, always the same for the same place, and `streetLife.ts` decides what goes
where. They are decoration: the simulation does not know about them.

Every effect that can slow the game down has a checkbox in the settings window, and the choice is
remembered. When adding a costly effect, add its option to `src/settings.ts` and to `OPTIONS` in
`src/ui/hud.ts` in the same change.

## How it is built

- `src/sim/` is the game world: terrain, roads, buildings, traffic, trains and the
  defense. It knows nothing about
  graphics, advances in fixed ticks of 1/20 s and uses only seeded randomness, so the same inputs
  always give the same result.
- `src/render/` draws the state of the simulation with Three.js and never changes it.
- `src/ui/` handles the mouse, the keyboard and the interface around the 3D view.

Units are metres, north is -z and up is +y. City distances are real, but altitudes are compressed:
space starts at 35 km. The simulation world is flat. `src/render/atmosphere.ts` bends it into a
planet while drawing. Create materials with `worldMaterial` from that file, so that they follow the
curve and share the light, haze and night lighting that `environment.ts` controls.

## Phases

1. **World and camera**: terrain, city, traffic, street-to-space zoom
   - 1.5 **Tel Aviv**: real layout, landmarks, day, sunset and night, weather, graphics settings
   - 1.6 **Close up**: street life, shops, richer walls, leafy trees, longer highways
2. **First intercept**: one rocket type, one battery, radar, building damage, placement grid
   - 2.5 **Overview**: minimap, information about units on hover and click
3. **Playable game**: waves, money, building, repairs, ammunition, moving batteries
4. Low and medium layers: drones, cruise missiles, guns, lasers, helicopters, enemy scouts
5. Air force: airfield, jets, runway damage
6. Space layer: ballistic missiles, early warning, high-altitude interceptors
7. Strategic depth: upgrades, decoys, jamming, power grid, intelligence
8. Polish and release
9. Expansions
