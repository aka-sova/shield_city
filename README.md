# Shield City

A 3D browser game about defending a city from waves of aerial threats. It is developed in phases;
this is **phase 1: the world and the camera**.

## Run it

```
npm install
npm run dev
```

Then open http://localhost:5173.

| Control | Action |
|---|---|
| Drag, WASD or arrows | Move |
| Scroll, + and - | Zoom, from a street corner to space |
| Right-drag, Q/E and R/F | Turn and tilt |
| 1, 2, 3, 4 | Fly to street, city, region, space |
| Space | Pause |
| I | Show performance figures |

`npm test` runs the tests, `npm run typecheck` checks the types and `npm run build` creates the
website in `dist/`.

## How it is built

- `src/sim/` is the game world: terrain, roads, buildings and traffic. It knows nothing about
  graphics, advances in fixed ticks of 1/20 s and uses only seeded randomness, so the same inputs
  always give the same result.
- `src/render/` draws the state of the simulation with Three.js and never changes it.
- `src/ui/` handles the mouse, the keyboard and the interface around the 3D view.

Units are metres, north is -z and up is +y. City distances are real, but altitudes are compressed:
space starts at 35 km. The simulation world is flat. `src/render/atmosphere.ts` bends it into a
planet while drawing, so anything drawn with a built-in Three.js material follows the curve.

## Phases

1. **World and camera**: terrain, city, traffic, street-to-space zoom
2. First intercept: one rocket type, one battery, radar, building damage
3. Playable game: waves, money, building, repairs, ammunition, moving batteries
4. Low and medium layers: drones, cruise missiles, guns, lasers, helicopters, enemy scouts
5. Air force: airfield, jets, runway damage
6. Space layer: ballistic missiles, early warning, high-altitude interceptors
7. Strategic depth: upgrades, decoys, jamming, power grid, intelligence
8. Polish and release
9. Expansions
