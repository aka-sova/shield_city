import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  Points,
  ShaderMaterial,
} from 'three';
import { Random } from '../sim/random';
import { alongEdge, ROAD, roadHeight, type RoadNetwork } from '../sim/roads';
import type { Simulation } from '../sim/simulation';
import { coastX, inland } from '../sim/terrain';
import { DISTANT_CITIES, fromLatLon } from '../sim/world';
import { world } from './atmosphere';

export interface Light {
  x: number;
  y: number;
  z: number;
  /** Size of the glow in metres. */
  size: number;
  color: [number, number, number];
  /** Blinking lights: their moment in the cycle, 0 to 1. A value of 2 is for lights seen only from far away. */
  phase?: number;
}

/** Size in pixels of something one metre wide at a distance of one metre. */
export const pointScale = { value: 800 };

/** `dense` is for lights so close together that from afar they add up to a bright area. */
export type LightKind = 'dense' | 'sparse' | 'blinking';

/** Small lights. From afar they become dimmer but never vanish completely. */
export function lightMaterial(kind: LightKind): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { ...world, uPointScale: pointScale },
    defines: { USE_FOG: '' },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec2 aLight;
      uniform float uPointScale, uTime, uNight, uHaze;
      varying vec3 vColor;
      void main() {
        vec3 transformed = position;
        #include <project_vertex>
        float distance = length(mvPosition.xyz);
        float size = aLight.x * uPointScale / max(distance, 1.0);
        float drawn = clamp(size, 1.7, 90.0);
        float clear = exp(-distance * uHaze / 46000.0 * clamp(1.0 - cameraPosition.y / 20000.0, 0.15, 1.0));
        float strength = min(1.0, size * size / (drawn * drawn) + 0.16) * clear * uNight;
        // Lights that stand for a whole neighbourhood are only for the view from far away.
        if (aLight.y > 1.5) strength *= smoothstep(34000.0, 62000.0, distance);
        ${kind === 'dense' ? 'float far = 7000.0 / max(distance, 7000.0); strength *= far * (1.0 - 0.94 * smoothstep(24000.0, 58000.0, distance));' : 'strength *= min(1.0, 14000.0 / distance + 0.12);'}
        ${kind === 'blinking' ? 'strength *= smoothstep(-0.2, 0.5, sin(uTime * 2.4 + aLight.y * 6.283));' : ''}
        vColor = aColor * strength;
        gl_PointSize = drawn;
        if (strength < 0.002) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float halo = smoothstep(1.0, 0.0, r);
        gl_FragColor = vec4(vColor * (halo * halo * 0.9 + smoothstep(0.5, 0.15, r) * 1.8), 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

export function createLights(lights: Light[], kind: LightKind = 'sparse'): Points {
  const position = new Float32Array(lights.length * 3);
  const color = new Float32Array(lights.length * 3);
  const light = new Float32Array(lights.length * 2);
  lights.forEach((l, i) => {
    position.set([l.x, l.y, l.z], i * 3);
    color.set(l.color, i * 3);
    light.set([l.size, l.phase ?? 0], i * 2);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aColor', new BufferAttribute(color, 3));
  geometry.setAttribute('aLight', new Float32BufferAttribute(light, 2));
  const points = new Points(geometry, lightMaterial(kind));
  points.frustumCulled = false;
  points.renderOrder = 5;
  return points;
}

/** Distance between street lamps; the road shader paints their pools of light at the same places. */
export const LAMP_SPACING = 38;
export const LAMP_HEIGHT = 8;
const SODIUM: [number, number, number] = [1.5, 0.78, 0.34];
const WHITE: [number, number, number] = [1.5, 1.2, 0.85];

/** Where painted lines stop for a junction. Points along an open road are not junctions. */
export function junctionSetbacks(roads: RoadNetwork): number[] {
  return roads.nodes.map((n) => {
    const [first, second] = n.edges.map((e) => roads.edges[e]);
    if (n.edges.length === 2 && first.axis === second.axis) return -20;
    if (n.divided) return -20;
    return Math.max(...n.edges.map((e) => ROAD[roads.edges[e].kind].width / 2));
  });
}

export interface Lamp {
  x: number;
  y: number;
  z: number;
}

export function streetLamps({ roads, terrain }: Simulation): Lamp[] {
  const lamps: Lamp[] = [];
  for (const edge of roads.edges) {
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const half = ROAD[edge.kind].width / 2;
    const dx = (b.x - a.x) / edge.length;
    const dz = (b.z - a.z) / edge.length;
    for (let i = 0, s = LAMP_SPACING / 2; s < edge.length - 4; s += LAMP_SPACING, i++) {
      // Side streets have lamps on alternating sides.
      const sides = edge.kind === 'street' ? [i % 2 ? 1 : -1] : [-1, 1];
      const [x, z] = alongEdge(roads, edge, s / edge.length);
      for (const side of sides) {
        const px = x - dz * side * (half + 0.6);
        const pz = z + dx * side * (half + 0.6);
        lamps.push({ x: px, y: roadHeight(roads, terrain, edge, s / edge.length, px, pz), z: pz });
      }
    }
  }
  return lamps;
}

export function lampLights(lamps: Lamp[]): Light[] {
  const lights: Light[] = lamps.map((l) => ({ ...l, y: l.y + LAMP_HEIGHT, size: 2.3, color: SODIUM }));
  // The seafront promenade.
  for (let z = -1700; z < 2400; z += 24) {
    lights.push({ x: coastX(z) + 111, y: 3.4 + LAMP_HEIGHT * 0.6, z, size: 2.6, color: WHITE });
  }
  return lights;
}

/** Cities beyond the detailed map, and scattered villages between them. */
export function distantLights({ terrain, roads }: Simulation): Light[] {
  const rng = new Random(505);
  const lights: Light[] = [];
  const add = (x: number, z: number, size: number) => {
    // The detailed map has its own lights.
    if (inland(x, z) < 200 || (Math.abs(x) < 12_000 && Math.abs(z) < 14_500)) return;
    const y = terrain.heightAt(x, z);
    if (y < 1) return;
    const color: [number, number, number] = rng.chance(0.8) ? [1.5, 0.85, 0.4] : [1.2, 1.2, 1.1];
    lights.push({ x, y: y + 10, z, size, color });
  };
  // From orbit, the detailed cities sparkle like the others, brighter in the middle and along main roads.
  for (const node of roads.nodes) {
    const main = node.edges.filter((e) => roads.edges[e].kind !== 'street').length;
    const center = Math.exp(-((node.x / 3200) ** 2) - ((node.z - 500) / 4200) ** 2);
    if (rng.next() > 0.05 + 0.1 * main * 0.4 + 0.24 * center) continue;
    const warm = rng.range(0.75, 1.25);
    lights.push({
      x: node.x,
      y: node.y + 10,
      z: node.z,
      size: rng.range(70, 150) + 130 * center * rng.next(),
      color: [1.5 * warm, 0.9 * warm, 0.46 * warm],
      phase: 2,
    });
  }
  for (const city of DISTANT_CITIES) {
    const [cx, cz] = fromLatLon(city.lat, city.lon);
    const spread = 5200 * Math.sqrt(city.size);
    for (let i = 0; i < 620 * city.size; i++) {
      const angle = rng.range(0, 2 * Math.PI);
      const d = spread * rng.next() ** 0.8;
      add(cx + Math.cos(angle) * d, cz + Math.sin(angle) * d * 1.3, rng.range(90, 230) * (1.25 - d / spread));
    }
  }
  for (let i = 0; i < 2600; i++) {
    const z = rng.range(-240_000, 90_000);
    add(coastX(z) + 95_000 * rng.next() ** 1.6, z, rng.range(50, 130));
  }
  return lights;
}
