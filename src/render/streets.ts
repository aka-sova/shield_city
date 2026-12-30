import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Mesh,
  type Texture,
} from 'three';
import type { City, District } from '../sim/city';
import { hash2 } from '../sim/noise';
import { alongEdge, ROAD, roadHeight, type RoadClass, type RoadNetwork } from '../sim/roads';
import { distanceToRiver, type Terrain } from '../sim/terrain';
import { worldMaterial } from './atmosphere';
import { shadedShape } from './buildings';
import { Chunks } from './instances';
import { junctionSetbacks, LAMP_HEIGHT, LAMP_SPACING, type Lamp } from './lights';

/** Both lie on the ground, in front of the terrain but behind anything standing on them. */
const LAID_ON_GROUND = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 };

const KIND: Record<RoadClass, number> = { street: 0, avenue: 1, boulevard: 2, highway: 3, ayalon: 4 };

/** How far the open span of a bridge reaches from the middle of the highway. */
const SPAN = 31;

export function createRoadMesh(roads: RoadNetwork, terrain: Terrain): Mesh {
  const position: number[] = [];
  const normal: number[] = [];
  const road: number[] = [];
  const more: number[] = [];
  const index: number[] = [];
  const setback = junctionSetbacks(roads);
  for (const edge of roads.edges) {
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const kind = ROAD[edge.kind];
    const half = kind.width / 2;
    const dx = (b.x - a.x) / edge.length;
    const dz = (b.z - a.z) / edge.length;
    const pieces = Math.ceil(edge.length / (edge.elevated ? 8 : edge.kind === 'street' ? 60 : 25));
    // Roads reach half a width past each junction so that corners are filled.
    const overlap = half / edge.length;
    const bridgeEnd = a.y > terrain.heightAt(a.x, a.z) + 1 ? 0 : 1;
    const push = (x: number, y: number, z: number, n: [number, number, number], side: number, along: number, code: number) => {
      position.push(x, y, z);
      normal.push(...n);
      road.push(side, along - setback[edge.a], edge.length - along - setback[edge.b], half);
      more.push(along, code);
    };
    for (let p = 0; p <= pieces; p++) {
      const t = -overlap + (p / pieces) * (1 + 2 * overlap);
      const [x, z] = alongEdge(roads, edge, t);
      const along = t * edge.length;
      const first = position.length / 3;
      for (const side of [-half, half]) {
        const px = x - dz * side;
        const pz = z + dx * side;
        push(px, roadHeight(roads, terrain, edge, t, px, pz) + 0.05, pz, [0, 1, 0], side, along, KIND[edge.kind]);
      }
      if (edge.elevated) {
        // Sides of the ramp: solid next to the highway, a thin deck above it.
        const fromMiddle = Math.abs(along - bridgeEnd * edge.length);
        for (const side of [-half, half]) {
          const px = x - dz * side;
          const pz = z + dx * side;
          const top = roadHeight(roads, terrain, edge, t, px, pz);
          const bottom = fromMiddle < SPAN ? top - 1.3 : terrain.heightAt(px, pz) - 0.5;
          const n: [number, number, number] = [-dz * Math.sign(side), 0, dx * Math.sign(side)];
          push(px, top + 0.95, pz, n, side, along, 9);
          push(px, bottom, pz, n, side, along, 9);
        }
      }
      if (p === pieces) continue;
      const row = edge.elevated ? 6 : 2;
      const i = first;
      const j = first + row;
      index.push(i, i + 1, j, j, i + 1, j + 1);
      if (edge.elevated) {
        // Both faces of each side are visible, and the deck has an underside.
        for (const s of [2, 4]) index.push(i + s, j + s, i + s + 1, i + s + 1, j + s, j + s + 1);
        for (const s of [2, 4]) index.push(i + s, i + s + 1, j + s, i + s + 1, j + s + 1, j + s);
        index.push(i + 3, j + 3, i + 5, i + 5, j + 3, j + 5);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setAttribute('aRoad', new Float32BufferAttribute(road, 4));
  geometry.setAttribute('aMore', new Float32BufferAttribute(more, 2));
  geometry.setIndex(index);

  const material = worldMaterial(
    'road',
    { color: 0x63625f, ...LAID_ON_GROUND },
    {
      vertexHead: 'attribute vec4 aRoad;\nattribute vec2 aMore;\nvarying vec4 vRoad;\nvarying vec2 vMore;',
      vertexMain: 'vRoad = aRoad;\nvMore = aMore;',
      fragmentHead: /* glsl */ `
        varying vec4 vRoad;
        varying vec2 vMore;
        // A painted line, blurred to its average brightness when thinner than a pixel.
        float line(float at, float center, float width, float pixel) {
          float w = max(width, pixel);
          return (1.0 - smoothstep(w * 0.5 - pixel * 0.5, w * 0.5 + pixel * 0.5, abs(at - center))) * width / w;
        }`,
      color: /* glsl */ `
        float across = abs(vRoad.x);
        float px = fwidth(vRoad.x) + 1e-4;
        float kind = vMore.y;
        float toJunction = min(vRoad.y, vRoad.z);
        float lamps = 0.0;
        if (kind > 8.5) {
          diffuseColor.rgb = vec3(0.50, 0.48, 0.44);
        } else {
          float dash = smoothstep(0.42, 0.46, abs(fract(vRoad.y / 9.0) - 0.5) * 2.0);
          dash = mix(dash, 0.55, smoothstep(2.0, 7.0, fwidth(vRoad.y)));
          float paint = 0.0;
          bool crossing = false;
          if (kind < 0.5) {
            paint = line(across, 0.0, 0.16, px) * dash + line(across, 4.4, 0.12, px) * 0.6;
            diffuseColor.rgb *= mix(1.0, 1.1, smoothstep(4.4, 4.5, across));
          } else if (kind < 1.5) {
            paint = line(across, 0.22, 0.14, px) + line(across, 4.2, 0.15, px) * dash;
            crossing = true;
          } else if (kind < 2.5) {
            // A walk between the trees in the middle.
            paint = line(across, 8.2, 0.15, px) * dash + line(across, 4.85, 0.15, px);
            crossing = across > 4.6;
            float median = (1.0 - smoothstep(4.5, 4.5 + px, across)) * step(2.0, toJunction);
            float path = 1.0 - smoothstep(1.5, 1.5 + px, across);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.13, 0.19, 0.06), vec3(0.46, 0.38, 0.27), path), median);
            paint *= 1.0 - median;
          } else if (kind < 3.5) {
            paint = line(across, 1.2, 0.2, px) + line(across, 5.8, 0.18, px) * dash + line(across, 10.6, 0.2, px);
            float median = 1.0 - smoothstep(0.7, 0.8 + px, across);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.36), median * step(4.0, toJunction));
          } else {
            paint = (line(across, 12.3, 0.18, px) + line(across, 15.9, 0.18, px) + line(across, 19.5, 0.18, px)) * dash
              + line(across, 8.7, 0.2, px) + line(across, 23.3, 0.2, px);
            // Railway: ballast, sleepers and two pairs of rails.
            float bed = 1.0 - smoothstep(7.0, 7.0 + px, across);
            float track = abs(across - 2.6);
            vec3 ballast = vec3(0.23, 0.20, 0.17);
            float sleeper = step(track, 1.25) * smoothstep(0.45, 0.55, abs(fract(vMore.x / 0.65) - 0.5) * 2.0);
            ballast = mix(ballast, vec3(0.38, 0.36, 0.33), sleeper * (1.0 - smoothstep(0.15, 0.5, fwidth(vMore.x))));
            ballast = mix(ballast, vec3(0.62, 0.62, 0.64), line(track, 0.72, 0.12, px));
            diffuseColor.rgb = mix(diffuseColor.rgb, ballast, bed);
            float wall = line(across, 7.5, 0.6, px);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.49, 0.46), wall);
            toJunction = 99.0;
          }
          paint *= step(4.5, toJunction);
          if (crossing && toJunction > 0.8 && toJunction < 3.8) {
            paint = mix(step(0.5, fract(across / 1.3)), 0.5, smoothstep(0.4, 1.3, px));
          }
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72), clamp(paint, 0.0, 1.0) * 0.8);
          diffuseColor.rgb *= 1.0 - 0.45 * uWet;

          // Pools of light under the lamps, which stand where lights.ts places them.
          float lamp = floor(vMore.x / ${LAMP_SPACING.toFixed(1)});
          float away = vMore.x - (lamp + 0.5) * ${LAMP_SPACING.toFixed(1)};
          float side = kind < 0.5 ? vRoad.w * (mod(lamp, 2.0) > 0.5 ? 1.0 : -1.0) - vRoad.x : vRoad.w - across;
          float pool = exp(-(away * away + side * side) / 120.0) + 0.5 * exp(-(away * away + side * side) / 520.0);
          lamps = mix(pool, 0.42, smoothstep(10.0, 40.0, fwidth(vMore.x)));
        }`,
      emissive: /* glsl */ `
        totalEmissiveRadiance += (diffuseColor.rgb * 0.85 + 0.02) * vec3(1.0, 0.58, 0.27) * (lamps * 1.5 + 0.1) * uNight
          // From orbit, single points of light replace the even glow of the ground.
          * (1.0 - 0.72 * smoothstep(22000.0, 60000.0, distance(vWorld, cameraPosition)));
        // Wet asphalt mirrors the sky.
        vec3 toRoad = normalize(vWorld - cameraPosition);
        float shine = pow(1.0 - max(-toRoad.y, 0.0), 4.0);
        totalEmissiveRadiance += uAirLow * shine * 0.45 * uWet * step(vMore.y, 8.5);`,
    },
  );
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

/** Lamp posts, and the pillars that carry bridges over the highway. */
export function createStreetFurniture(roads: RoadNetwork, terrain: Terrain, lamps: Lamp[]): Chunks[] {
  const color = new Color(0x8f8d86);
  const posts = lamps.map((l) => ({ ...l, width: 1, height: 1, depth: 1, angle: 0, color }));
  const post = shadedShape([
    [new CylinderGeometry(0.07, 0.11, LAMP_HEIGHT, 5, 1, true).translate(0, LAMP_HEIGHT / 2, 0), 0.5, 0.5, 0.5],
    [new BoxGeometry(0.9, 0.12, 0.3).translate(0, LAMP_HEIGHT, 0), 0.8, 0.8, 0.8],
  ]);
  const pillars = roads.edges.flatMap((edge) => {
    if (!edge.elevated) return [];
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const fromA = a.y > terrain.heightAt(a.x, a.z) + 1;
    return [7.4, SPAN - 4].map((s) => {
      const t = fromA ? s / edge.length : 1 - s / edge.length;
      const [x, z] = alongEdge(roads, edge, t);
      const y = terrain.heightAt(x, z);
      const height = roadHeight(roads, terrain, edge, t, x, z) - y - 0.6;
      const angle = Math.atan2(-(b.z - a.z), b.x - a.x);
      return { x, y, z, width: 1.1, depth: ROAD[edge.kind].width * 0.7, height, angle, color };
    });
  });
  const material = worldMaterial('shaded-furniture', { vertexColors: true }, {
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.2 * uNight;',
  });
  const box = shadedShape([[new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), 1, 1, 1]]);
  return [
    new Chunks(posts, post, material, { size: 500, far: 800, shadowRange: 220 }),
    new Chunks(pillars, box, material, { size: 3000, far: 6000 }),
  ];
}

const PAVEMENT = new Color(0xa39f95);
const YARD: Record<District, number> = {
  towers: 0x98958c,
  seafront: 0x959271,
  white: 0x7d8456,
  jaffa: 0xa3957a,
  midrise: 0x7f8558,
  suburb: 0x7c8354,
  industry: 0x8b8880,
  park: 0x5f7a3a,
};

/** City blocks: a pavement around the edge and a yard inside. */
export function createBlockMesh(city: City, terrain: Terrain, noise: Texture): Mesh {
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  const c = new Color();
  city.blocks.forEach((block, n) => {
    // The river flows through its park.
    if (block.district === 'park' && block.corners.some(([x, z]) => distanceToRiver(x, z) < 95)) return;
    const first = position.length / 3;
    const cx = block.corners.reduce((s, p) => s + p[0], 0) / 4;
    const cz = block.corners.reduce((s, p) => s + p[1], 0) / 4;
    const push = (x: number, z: number, tint: Color) => {
      position.push(x, terrain.heightAt(x, z) + 0.16, z);
      color.push(tint.r, tint.g, tint.b);
    };
    const isPark = block.district === 'park';
    c.set(YARD[block.district]).multiplyScalar(isPark ? 1 : 0.8 + 0.4 * hash2(n, 0, 91));
    const edge = isPark ? c : PAVEMENT;
    for (const [x, z] of block.corners) push(x, z, edge);
    // Pavement and yard have separate vertices along their border, so the edge is crisp.
    for (const tint of [edge, c]) {
      for (const [x, z] of block.corners) {
        const shrink = 1 - 4.2 / Math.hypot(x - cx, z - cz);
        push(cx + (x - cx) * shrink, cz + (z - cz) * shrink, tint);
      }
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      index.push(first + i, first + 4 + i, first + j, first + j, first + 4 + i, first + 4 + j);
    }
    index.push(first + 8, first + 11, first + 9, first + 9, first + 11, first + 10);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('color', new Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  const material = worldMaterial(
    'blocks',
    { vertexColors: true, ...LAID_ON_GROUND },
    {
      uniforms: { uNoise: { value: noise } },
      fragmentHead: 'uniform sampler2D uNoise;',
      color: 'diffuseColor.rgb *= (0.78 + 0.45 * texture2D(uNoise, vWorld.xz / 83.0).b) * (1.0 - 0.3 * uWet);',
      emissive: /* glsl */ `
        float lampLight = smoothstep(0.3, 0.75, texture2D(uNoise, vWorld.xz / 310.0).b);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.60, 0.30) * (0.10 + 0.28 * lampLight) * uNight
          * (1.0 - 0.9 * smoothstep(22000.0, 60000.0, distance(vWorld, cameraPosition)));`,
    },
  );
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
