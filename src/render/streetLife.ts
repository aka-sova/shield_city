import {
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshDepthMaterial,
  PlaneGeometry,
  RGBADepthPacking,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GraphicsSettings } from '../settings';
import type { Building } from '../sim/city';
import { hash2 } from '../sim/noise';
import { Random } from '../sim/random';
import { ROAD, type RoadEdge } from '../sim/roads';
import type { Simulation } from '../sim/simulation';
import { coastX, inRiverPark } from '../sim/terrain';
import { LANDMARKS } from '../sim/world';
import { world, worldMaterial } from './atmosphere';
import { shadedShape } from './buildings';
import { junctionSetbacks } from './lights';
import { NearField, type Area, type Item, type Layer } from './nearField';
import { createSignTexture, SIGN_COUNT, SIGN_ROWS } from './signs';
import { parkedCarGeometry, PAINT, vehicleMaterial } from './vehicles';

const colors = (...hex: number[]) => hex.map((c) => new Color(c));
const CLOTHES = colors(0xf2f0ea, 0x2b3a55, 0xb8423a, 0x3f7a5a, 0xe0b04a, 0x5b89b8, 0x2a2a2c, 0xd98aa0, 0x8a8f96, 0x7a5aa0);
const CANVAS = colors(0xc8453a, 0x2f6f9f, 0xf0ece0, 0x3f8a5f, 0xe2a93b, 0x7a3f55, 0x2f4f4a);
const SIGN_COLORS = colors(0x1f4f8f, 0xa82a24, 0x1f6b45, 0x2a2a30, 0x7a2f63, 0xc9761a, 0x0f6a72);
const PARASOLS = colors(0xf4f1e8, 0xe25545, 0x3f8fd0, 0xf2c14a, 0x4fb286, 0xef8a4a);
const WHITE = new Color(0xffffff);
const METAL = new Color(0xd8d9d6);
const pick = (palette: Color[], t: number) => palette[Math.floor(t * palette.length) % palette.length];

/** Moves a shape back and forth along its own x axis. aExtra: half the path, phase, speed, random. */
const WALK = /* glsl */ `
  float walkCycle = fract(uTime * aExtra.z / (4.0 * max(aExtra.x, 0.01)) + aExtra.y);
  float walkFacing = walkCycle < 0.5 ? -1.0 : 1.0;
  float walkAt = (abs(walkCycle * 2.0 - 1.0) * 2.0 - 1.0) * aExtra.x;`;

/** Legs and arms swing with the distance walked; aPart.y says how much and in which direction. */
const PERSON = /* glsl */ `
  ${WALK}
  float swing = sin(uTime * aExtra.z * 4.2 + aExtra.y * 40.0) * step(0.05, aExtra.z) * aPart.y;
  transformed.x += swing * (aPart.z - transformed.y) * 0.55;
  transformed.xz *= walkFacing;
  transformed.x += walkAt;`;

const PERSON_HEAD = 'attribute vec4 aExtra;\nattribute vec3 aPart;\nuniform float uTime;';

/** About 1.75 m tall. Parts: 0 shirt, 1 skin, 2 trousers, 3 hair. */
function personGeometry(): BufferGeometry {
  const part = (shape: BufferGeometry, kind: number, swing = 0, pivot = 0) => {
    const flat = shape.index ? shape.toNonIndexed() : shape;
    flat.deleteAttribute('uv');
    const n = flat.getAttribute('position').count;
    const values = Array.from({ length: n }, () => [kind, swing, pivot]).flat();
    return flat.setAttribute('aPart', new Float32BufferAttribute(values, 3));
  };
  return mergeGeometries([
    part(new BoxGeometry(0.17, 0.84, 0.16).translate(0, 0.42, 0.1), 2, 1, 0.84),
    part(new BoxGeometry(0.17, 0.84, 0.16).translate(0, 0.42, -0.1), 2, -1, 0.84),
    part(new BoxGeometry(0.24, 0.6, 0.42).translate(0, 1.13, 0), 0),
    part(new BoxGeometry(0.11, 0.58, 0.1).translate(0, 1.12, 0.27), 1, -1, 1.4),
    part(new BoxGeometry(0.11, 0.58, 0.1).translate(0, 1.12, -0.27), 1, 1, 1.4),
    part(new IcosahedronGeometry(0.135, 0).translate(0.01, 1.59, 0), 1),
    part(new IcosahedronGeometry(0.145, 0).translate(-0.03, 1.65, 0), 3),
  ]);
}

function personMaterials() {
  const material = worldMaterial('person', {}, {
    vertexHead: `${PERSON_HEAD}\nvarying vec2 vPerson;`,
    vertexMain: `${PERSON}\nvPerson = vec2(aPart.x, aExtra.w);`,
    fragmentHead: 'varying vec2 vPerson;',
    color: /* glsl */ `
      float seed = vPerson.y;
      vec3 skin = mix(vec3(0.62, 0.40, 0.27), vec3(0.24, 0.13, 0.08), fract(seed * 7.3) * fract(seed * 7.3));
      vec3 trousers = fract(seed * 5.1) < 0.4 ? vec3(0.05, 0.08, 0.16) : fract(seed * 5.1) < 0.7 ? vec3(0.05) : vec3(0.36, 0.29, 0.2);
      vec3 hair = fract(seed * 11.7) < 0.8 ? vec3(0.03, 0.02, 0.015) : vec3(0.3, 0.17, 0.07);
      if (vPerson.x > 2.5) diffuseColor.rgb = hair;
      else if (vPerson.x > 1.5) diffuseColor.rgb = trousers;
      else if (vPerson.x > 0.5) diffuseColor.rgb = skin;`,
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.62, 0.32) * 0.3 * uNight;',
  });
  const depthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
  depthMaterial.customProgramCacheKey = () => 'person-depth';
  depthMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = world.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${PERSON_HEAD}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PERSON}`);
  };
  return { material, depthMaterial };
}

function signMaterial() {
  return worldMaterial('sign', {}, {
    uniforms: { uSigns: { value: createSignTexture() } },
    vertexHead: 'attribute vec4 aExtra;\nvarying vec2 vSign;',
    vertexMain: /* glsl */ `
      vec2 cell = vec2(mod(aExtra.x, 2.0), floor(aExtra.x / 2.0));
      vSign = vec2((uv.x + cell.x) / 2.0, 1.0 - (1.0 - uv.y + cell.y) / ${SIGN_ROWS.toFixed(1)});`,
    fragmentHead: 'uniform sampler2D uSigns;\nvarying vec2 vSign;',
    color: 'float letters = texture2D(uSigns, vSign).r;\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93), letters);',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.94, 0.84) * (0.55 + 1.1 * letters) * uNight;',
  });
}

/** A sloping canvas roof over a shop window; unit width, in metres otherwise. */
const awningGeometry = () =>
  shadedShape([
    [new BoxGeometry(1, 0.06, 1.5).rotateX(0.32).translate(0, 2.62, 0.72), 1, 1, 1],
    [new BoxGeometry(1, 0.24, 0.04).translate(0, 2.28, 1.43), 0.85, 0.85, 0.85],
  ]);

const tableGeometry = () =>
  shadedShape([
    [new CylinderGeometry(0.42, 0.42, 0.05, 8).translate(0, 0.74, 0), 0.75, 0.6, 0.45],
    [new CylinderGeometry(0.04, 0.2, 0.74, 5).translate(0, 0.37, 0), 0.25, 0.25, 0.25],
    [new BoxGeometry(0.42, 0.46, 0.42).translate(0.85, 0.23, 0), 0.35, 0.28, 0.22],
    [new BoxGeometry(0.06, 0.45, 0.42).translate(1.05, 0.66, 0), 0.35, 0.28, 0.22],
    [new BoxGeometry(0.42, 0.46, 0.42).translate(-0.85, 0.23, 0), 0.35, 0.28, 0.22],
    [new BoxGeometry(0.06, 0.45, 0.42).translate(-1.05, 0.66, 0), 0.35, 0.28, 0.22],
  ]);

const parasolGeometry = () =>
  shadedShape([
    [new ConeGeometry(1.45, 0.55, 8, 1, true).translate(0, 2.35, 0), 1, 1, 1],
    [new ConeGeometry(1.44, 0.5, 8, 1, true).scale(1, -1, 1).rotateX(Math.PI).translate(0, 2.33, 0), 0.6, 0.6, 0.6],
    [new CylinderGeometry(0.03, 0.03, 2.5, 5, 1, true).translate(0, 1.25, 0), 0.8, 0.8, 0.8],
  ]);

const loungerGeometry = () =>
  shadedShape([
    [new BoxGeometry(1.25, 0.08, 0.62).translate(0.3, 0.32, 0), 1, 1, 1],
    [new BoxGeometry(0.75, 0.08, 0.62).rotateZ(-0.65).translate(-0.58, 0.54, 0), 1, 1, 1],
    [new BoxGeometry(1.5, 0.28, 0.5).translate(0.1, 0.14, 0), 0.35, 0.35, 0.35],
  ]);

const busStopGeometry = () =>
  shadedShape([
    [new BoxGeometry(4.2, 0.12, 1.7).translate(0, 2.55, 0), 0.35, 0.4, 0.42],
    [new BoxGeometry(4.2, 2.1, 0.06).translate(0, 1.4, 0.75), 0.5, 0.62, 0.66],
    [new BoxGeometry(0.1, 2.5, 0.1).translate(-2, 1.25, -0.7), 0.3, 0.3, 0.3],
    [new BoxGeometry(0.1, 2.5, 0.1).translate(2, 1.25, -0.7), 0.3, 0.3, 0.3],
    [new BoxGeometry(2.6, 0.08, 0.45).translate(0, 0.48, 0.42), 0.7, 0.5, 0.3],
    [new BoxGeometry(0.08, 2.9, 0.08).translate(-2.9, 1.45, -0.6), 0.4, 0.4, 0.4],
    [new BoxGeometry(0.06, 0.55, 0.5).translate(-2.9, 2.8, -0.6), 0.95, 0.75, 0.1],
  ]);

const benchGeometry = () =>
  shadedShape([
    [new BoxGeometry(1.7, 0.07, 0.5).translate(0, 0.46, 0), 0.62, 0.42, 0.24],
    [new BoxGeometry(1.7, 0.42, 0.06).translate(0, 0.8, 0.24), 0.62, 0.42, 0.24],
    [new BoxGeometry(1.4, 0.44, 0.08).translate(0, 0.22, 0), 0.25, 0.25, 0.25],
  ]);

const airConditionerGeometry = () =>
  shadedShape([
    [new BoxGeometry(0.95, 0.68, 0.4), 1, 1, 1],
    [new CylinderGeometry(0.25, 0.25, 0.02, 8).rotateX(Math.PI / 2).translate(-0.12, 0, 0.21), 0.3, 0.3, 0.3],
  ]);

type LayerName =
  | 'cars' | 'people' | 'beachPeople' | 'parasols' | 'beachParasols' | 'loungers'
  | 'signs' | 'awnings' | 'tables' | 'busStops' | 'benches' | 'airConditioners';

/** People, parked cars, shops and beach life close to the camera. */
export function createStreetLife(sim: Simulation, graphics: GraphicsSettings): NearField<LayerName> {
  const { roads, terrain, city } = sim;
  const matte = worldMaterial('street-life', { vertexColors: true }, {
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.62, 0.32) * 0.3 * uNight;',
  });
  const person = personMaterials();
  const life = () => graphics.streetLife;
  const details = () => graphics.buildingDetails;
  // Nobody sunbathes at night or in the rain.
  const beachTime = () => graphics.streetLife && sim.timeOfDay !== 'night' && sim.weather !== 'rain';
  const people = { geometry: personGeometry(), ...person, castShadow: true };
  const parasol = parasolGeometry();
  const layers: Record<LayerName, Layer> = {
    cars: { geometry: parkedCarGeometry(), material: vehicleMaterial(), far: 430, castShadow: true, isOn: life },
    people: { ...people, far: 320, isOn: life },
    beachPeople: { ...people, far: 420, isOn: beachTime },
    parasols: { geometry: parasol, material: matte, far: 420, castShadow: true, isOn: life },
    beachParasols: { geometry: parasol, material: matte, far: 900, castShadow: true, isOn: beachTime },
    loungers: { geometry: loungerGeometry(), material: matte, far: 420, castShadow: true, isOn: life },
    signs: { geometry: new PlaneGeometry(1, 1).translate(0, 0, 0.02), material: signMaterial(), far: 420, isOn: details },
    awnings: { geometry: awningGeometry(), material: matte, far: 420, castShadow: true, isOn: details },
    tables: { geometry: tableGeometry(), material: matte, far: 240, castShadow: true, isOn: life },
    busStops: { geometry: busStopGeometry(), material: matte, far: 520, castShadow: true, isOn: life },
    benches: { geometry: benchGeometry(), material: matte, far: 240, castShadow: true, isOn: life },
    airConditioners: { geometry: airConditionerGeometry(), material: matte, far: 260, isOn: details },
  };

  /** Roads and buildings by area; a road belongs to every area its ends and middle touch. */
  const cell = (x: number, z: number, size: number) => Math.floor(x / size) * 65536 + Math.floor(z / size);
  const edgesIn = new Map<number, Set<number>>();
  const buildingsIn = new Map<number, Building[]>();
  const CELL = 180;
  roads.edges.forEach((edge, e) => {
    if (edge.kind === 'ayalon' || edge.kind === 'highway' || edge.elevated) return;
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const steps = Math.ceil(edge.length / 60);
    for (let i = 0; i <= steps; i++) {
      const key = cell(a.x + ((b.x - a.x) * i) / steps, a.z + ((b.z - a.z) * i) / steps, CELL);
      if (!edgesIn.has(key)) edgesIn.set(key, new Set());
      edgesIn.get(key)!.add(e);
    }
  });
  for (const b of city.buildings) {
    const key = cell(b.x, b.z, CELL);
    const list = buildingsIn.get(key);
    if (list) list.push(b);
    else buildingsIn.set(key, [b]);
  }
  const setback = junctionSetbacks(roads).map((s) => Math.max(s, 0));

  function fillStreet(area: Area, e: number, add: (layer: LayerName, item: Item) => void): void {
    const edge: RoadEdge = roads.edges[e];
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const dx = (b.x - a.x) / edge.length;
    const dz = (b.z - a.z) / edge.length;
    const half = ROAD[edge.kind].width / 2;
    const from = setback[edge.a] + 6;
    const to = edge.length - setback[edge.b] - 6;
    if (to - from < 12) return;
    const inPark = inRiverPark((a.x + b.x) / 2, (a.z + b.z) / 2);
    const isInside = (x: number, z: number) =>
      x >= area.x && x < area.x + area.size && z >= area.z && z < area.z + area.size;
    const center = Math.exp(-(((a.x + 200) / 2600) ** 2) - ((a.z - 400) / 3400) ** 2);
    const flat = { width: 1, height: 1, depth: 1 };

    for (const side of [-1, 1]) {
      const at = (s: number, offset: number): [number, number] => [
        a.x + dx * s - dz * side * offset,
        a.z + dz * s + dx * side * offset,
      ];
      const random = (i: number, salt: number) => hash2(e * 2 + (side > 0 ? 1 : 0), i, salt);
      const heading = Math.atan2(-dz * side, dx * side);
      // For things that stand with their back to the buildings or face the road.
      const outward = Math.atan2(-dz, dx) + (side > 0 ? 0 : Math.PI);

      if (edge.kind === 'street') {
        const full = 0.42 + 0.4 * center;
        for (let i = 0, s = from; s < to; s += 5.9, i++) {
          if (random(i, 301) > full) continue;
          const [x, z] = at(s + random(i, 302) * 0.6, half - 1.15);
          if (!isInside(x, z)) continue;
          const angle = heading + (random(i, 303) - 0.5) * 0.05 + (random(i, 304) < 0.12 ? Math.PI : 0);
          add('cars', { x, y: terrain.heightAt(x, z) + 0.05, z, ...flat, angle, color: pick(PAINT, random(i, 305)) });
        }
      }

      // Walkers cover a stretch of the pavement and belong to the area its middle is in.
      const count = Math.floor(((to - from) / 26) * (0.35 + 1.9 * center) * (edge.kind === 'street' ? 1 : 1.8) + random(0, 306));
      for (let i = 0; i < count; i++) {
        const halfPath = Math.min((to - from) / 2, 8 + random(i, 307) * 45);
        const middle = from + halfPath + random(i, 308) * (to - from - 2 * halfPath);
        const [x, z] = at(middle, half + 1.4 + random(i, 309) * 2.3);
        if (!isInside(x, z)) continue;
        const size = 0.92 + 0.16 * random(i, 310);
        add('people', {
          x, y: terrain.heightAt(x, z) + 0.17, z,
          width: size, height: size, depth: size,
          angle: Math.atan2(-dz, dx),
          color: pick(CLOTHES, random(i, 311)),
          extra: [halfPath, random(i, 312), 0.9 + 0.7 * random(i, 313), random(i, 314)],
        });
      }

      if (inPark) continue;
      if ((edge.kind === 'avenue' || edge.kind === 'boulevard') && random(0, 315) < 0.22) {
        const s = from + (to - from) * (0.3 + 0.4 * random(0, 316));
        const [x, z] = at(s, half + 2.3);
        if (isInside(x, z)) {
          add('busStops', { x, y: terrain.heightAt(x, z) + 0.16, z, ...flat, angle: outward, color: WHITE });
          for (let i = 0; i < 3; i++) {
            const [px, pz] = at(s + i * 1.1 - 1.2, half + 1.3);
            add('people', {
              x: px, y: terrain.heightAt(px, pz) + 0.17, z: pz, ...flat,
              angle: heading, color: pick(CLOTHES, random(i, 317)), extra: [0, 0.7, 0, random(i, 318)],
            });
          }
        }
      }
      if (edge.kind === 'boulevard') {
        for (let i = 0, s = from + 4.75; s < to; s += 19, i++) {
          const [x, z] = at(s, 2.4);
          if (!isInside(x, z)) continue;
          const angle = outward;
          add('benches', { x, y: terrain.heightAt(x, z) + 0.06, z, ...flat, angle, color: WHITE });
        }
      }

      // Shops on the ground floors along the street.
      const chance = (edge.kind === 'street' ? 0.16 : 0.5) * (0.35 + center);
      for (let i = 0, s = from; s < to; s += 7.5, i++) {
        if (random(i, 320) > chance) continue;
        const [px, pz] = at(s, half + 3);
        if (!isInside(px, pz)) continue;
        for (let reach = 4; reach < 16; reach += 1.5) {
          const [x, z] = at(s, half + reach);
          const building = city.buildingAt(x, z);
          if (!building) continue;
          addShop(building, px, pz, (n) => random(i, 330 + n), add);
          break;
        }
      }
    }
  }

  /** Puts a shop front on the wall of a building that faces a point on the pavement. */
  function addShop(
    b: Building,
    px: number,
    pz: number,
    random: (n: number) => number,
    add: (layer: LayerName, item: Item) => void,
  ): void {
    if (b.ruined || b.shape || b.kind === 'house' || b.kind === 'industrial' || b.kind === 'stone') return;
    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    const along = (px - b.x) * cos - (pz - b.z) * sin;
    const across = (px - b.x) * sin + (pz - b.z) * cos;
    const onEnd = Math.abs(along) - b.width / 2 > Math.abs(across) - b.depth / 2;
    const wall = onEnd ? b.depth : b.width;
    const width = Math.min(wall - 1, 3.4 + 2 * random(0));
    const limit = (wall - width) / 2 - 0.3;
    const slide = Math.min(limit, Math.max(-limit, onEnd ? across : along));
    const sign = Math.sign(onEnd ? along : across);
    /** A point in front of the wall: `u` along it and `v` away from it. */
    const place = (u: number, v: number): [number, number] => {
      const l = onEnd ? sign * (b.width / 2 + v) : slide + u;
      const c = onEnd ? slide + u : sign * (b.depth / 2 + v);
      return [b.x + l * cos + c * sin, b.z - l * sin + c * cos];
    };
    // Shapes face +z; turn them so that they look away from the wall.
    const angle = b.angle + (onEnd ? (sign * Math.PI) / 2 : sign > 0 ? 0 : Math.PI);
    const [x, z] = place(0, 0.08);
    const text = Math.floor(random(1) * SIGN_COUNT);
    add('signs', {
      x, y: b.y + 3.32, z, width, height: 0.78, depth: 1, angle,
      color: pick(SIGN_COLORS, random(2)), extra: [text, 0, 0, 0],
    });
    if (random(3) < 0.6) {
      add('awnings', { x, y: b.y, z, width, height: 1, depth: 1, angle, color: pick(CANVAS, random(4)) });
    }
    if (random(5) > 0.4) return;
    const parasolColor = pick(PARASOLS, random(6));
    const seats = Math.floor(width / 2.6);
    for (let i = 0; i < seats; i++) {
      const [tx, tz] = place((i - (seats - 1) / 2) * 2.7, 2.9);
      const y = terrain.heightAt(tx, tz) + 0.16;
      add('tables', { x: tx, y, z: tz, width: 1, height: 1, depth: 1, angle, color: WHITE });
      add('parasols', { x: tx, y, z: tz, width: 0.95, height: 1, depth: 0.95, angle, color: parasolColor });
    }
  }

  function fillBuilding(b: Building, n: number, add: (layer: LayerName, item: Item) => void): void {
    if (b.kind !== 'apartment' || b.ruined) return;
    const floors = Math.floor(b.height / 3.2);
    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    const id = Math.floor(b.tint * 1e6);
    const units = Math.min(14, 2 + Math.floor(hash2(id, n, 351) * floors * 2.4));
    for (let i = 0; i < units; i++) {
      const random = (salt: number) => hash2(id, i, salt);
      const onEnd = random(352) < 0.5;
      const sign = random(353) < 0.5 ? -1 : 1;
      const wall = onEnd ? b.depth : b.width;
      // Between two windows, below the sill.
      const bays = Math.max(1, Math.floor(wall / 3.7 + 0.3));
      const slide = (Math.floor(random(354) * bays) / bays - 0.5) * wall + 0.62;
      const l = onEnd ? sign * (b.width / 2 + 0.2) : slide;
      const c = onEnd ? slide : sign * (b.depth / 2 + 0.2);
      add('airConditioners', {
        x: b.x + l * cos + c * sin,
        y: b.y + (1 + Math.floor(random(355) * (floors - 1))) * 3.2 + 0.55,
        z: b.z - l * sin + c * cos,
        width: 1, height: 1, depth: 1,
        angle: b.angle + (onEnd ? (sign * Math.PI) / 2 : sign > 0 ? 0 : Math.PI),
        color: METAL,
      });
    }
  }

  function fillBeach(area: Area, add: (layer: LayerName, item: Item) => void): void {
    const flat = { width: 1, height: 1, depth: 1 };
    const STEP = 6.5;
    for (let row = Math.ceil(area.z / STEP); row * STEP < area.z + area.size; row++) {
      const z0 = row * STEP;
      if (z0 < -1650 || z0 > 2350 || Math.abs(z0 - LANDMARKS.marina.z) < 230) continue;
      const shore = coastX(z0);
      if (shore + 90 < area.x || shore > area.x + area.size) continue;
      // Busy and quiet parts of the beach.
      const busy = 0.16 + 0.42 * hash2(Math.floor(z0 / 130), 0, 361);
      for (let i = 0; i < 9; i++) {
        const random = (salt: number) => hash2(row, i, salt);
        const x = shore + 24 + i * 7 + random(362) * 3;
        const z = z0 + random(363) * 3;
        if (x < area.x || x >= area.x + area.size || random(364) > busy) continue;
        const y = terrain.heightAt(x, z);
        const angle = random(365) * 0.5 - 0.25 + Math.PI;
        const color = pick(PARASOLS, hash2(Math.floor(z0 / 60), Math.floor(i / 3), 366));
        add('beachParasols', { x, y: y - 0.25, z, ...flat, angle, color });
        add('loungers', { x: x - 0.4, y, z: z + 0.9, ...flat, angle, color: WHITE });
        if (random(367) < 0.6) add('loungers', { x: x - 0.4, y, z: z - 0.9, ...flat, angle, color: WHITE });
        if (random(368) < 0.7) {
          add('beachPeople', {
            x: x - 2.4, y, z: z + random(369) * 2, ...flat, angle: random(370) * 6.3,
            color: pick(CLOTHES, random(371)), extra: [0, 0.7, 0, random(372)],
          });
        }
      }
      // Walkers at the edge of the water, and on the promenade behind the beach.
      for (const [offset, chance, layer] of [[13, 0.3, 'beachPeople'], [104, 0.5, 'people'], [117, 0.4, 'people']] as const) {
        if (hash2(row, offset, 373) > chance) continue;
        const x = coastX(z0) + offset + hash2(row, offset, 374) * 4;
        if (x < area.x || x >= area.x + area.size) continue;
        const slope = (coastX(z0 + 25) - coastX(z0 - 25)) / 50;
        add(layer, {
          x, y: terrain.heightAt(x, z0) + (offset > 90 ? 0.07 : 0), z: z0, ...flat,
          angle: Math.atan2(-1, slope), color: pick(CLOTHES, hash2(row, offset, 375)),
          extra: [24, hash2(row, offset, 376), 0.9 + hash2(row, offset, 377) * 1.6, hash2(row, offset, 378)],
        });
      }
    }
  }

  return new NearField(layers, (area, addAnywhere) => {
    const add = (layer: LayerName, item: Item) => {
      if (!sim.defense.unitAt(item.x, item.z, 1)) addAnywhere(layer, item);
    };
    const key = cell(area.x + 1, area.z + 1, CELL);
    for (const e of edgesIn.get(key) ?? []) fillStreet(area, e, add);
    buildingsIn.get(key)?.forEach((b, n) => fillBuilding(b, n, add));
    fillBeach(area, add);
  });
}

/** Sailing boats near the beaches, and cargo ships further out. They move in the shader. */
export function createBoats(): InstancedMesh[] {
  const rng = new Random(808);
  const material = worldMaterial('boat', { vertexColors: true }, {
    vertexHead: 'attribute vec4 aExtra;\nuniform float uTime;',
    vertexMain: /* glsl */ `
      ${WALK}
      transformed.xz *= walkFacing;
      float roll = sin(uTime * 0.9 + aExtra.w * 40.0) * 0.035 * aExtra.w;
      transformed.z += transformed.y * roll;
      transformed.y += sin(uTime * 0.7 + aExtra.w * 20.0) * 0.12;
      transformed.x += walkAt;`,
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.8, 0.55) * 0.16 * uNight;',
  });
  const sailShape = (points: number[]) => {
    const g = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([...points, ...points.slice(0, 3), ...points.slice(6, 9), ...points.slice(3, 6)], 3));
    g.computeVertexNormals();
    return g;
  };
  const hull = (length: number, width: number, height: number) =>
    new CylinderGeometry(0.5, 0.36, 1, 6).rotateY(Math.PI / 6).scale(length, height, width);
  const sailboat = shadedShape([
    [hull(11, 3.4, 1.6).translate(0, 0.4, 0), 1, 1, 1],
    [new BoxGeometry(4, 0.8, 1.7).translate(-0.6, 1.5, 0), 0.8, 0.8, 0.82],
    [new CylinderGeometry(0.07, 0.09, 14, 5).translate(0.8, 8, 0), 0.7, 0.7, 0.7],
    [sailShape([0.6, 2.3, 0, -4.8, 2.4, 0.5, 0.7, 14.4, 0]), 1, 0.99, 0.94],
    [sailShape([5, 1.6, 0, 1.2, 2.2, -0.6, 0.95, 12.6, 0]), 0.98, 0.97, 0.92],
  ]);
  const boxes = Array.from({ length: 36 }, (_, i): [BufferGeometry, number, number, number] => {
    const c = [[0.6, 0.16, 0.12], [0.12, 0.3, 0.5], [0.75, 0.5, 0.12], [0.2, 0.42, 0.3], [0.7, 0.7, 0.68]][rng.int(5)];
    const shape = new BoxGeometry(12, 5, 24).translate(-52 + (i % 12) * 12.6, 12 + Math.floor(i / 12) * 5.1, 0);
    return [shape, c[0], c[1], c[2]];
  });
  const cargoShip = shadedShape([
    [hull(215, 32, 15).translate(0, 3.5, 0), 0.16, 0.2, 0.3],
    [new BoxGeometry(16, 24, 26).translate(-80, 21, 0), 0.92, 0.92, 0.9],
    [new BoxGeometry(6, 8, 6).translate(-88, 37, 0), 0.75, 0.3, 0.2],
    ...boxes,
  ]);
  const create = (geometry: BufferGeometry, paths: { x: number; z: number; angle: number; half: number; speed: number }[]) => {
    geometry.setAttribute(
      'aExtra',
      new InstancedBufferAttribute(new Float32Array(paths.flatMap((p) => [p.half, rng.next(), p.speed, rng.next()])), 4),
    );
    const mesh = new InstancedMesh(geometry, material, paths.length);
    paths.forEach((p, i) => {
      mesh.setMatrixAt(i, new Matrix4().makeRotationY(p.angle).setPosition(p.x, 0, p.z));
      mesh.setColorAt(i, WHITE);
    });
    mesh.frustumCulled = false;
    return mesh;
  };
  const sailing = Array.from({ length: 46 }, () => {
    const z = rng.range(-6000, 7500);
    return { x: coastX(z) - rng.range(420, 2600), z, angle: Math.PI / 2 + rng.range(-0.5, 0.5), half: rng.range(250, 700), speed: rng.range(1.6, 3.6) };
  });
  const cargo = Array.from({ length: 9 }, (_, i) => {
    const z = -34_000 + i * 8000;
    return { x: coastX(z) - rng.range(6500, 15_000), z, angle: Math.PI / 2 + rng.range(-0.15, 0.15), half: 9000, speed: rng.range(6, 9) };
  });
  return [create(sailboat, sailing), create(cargoShip, cargo)];
}
