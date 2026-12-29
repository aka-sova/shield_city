import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  Mesh,
  Points,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Random } from '../sim/random';
import { coastX, type Terrain } from '../sim/terrain';
import { JAFFA_HILL, LANDMARKS } from '../sim/world';
import { world, worldMaterial } from './atmosphere';
import { createLights, pointScale, type Light } from './lights';

const ROCK = 0x8d8577;
const STONE = 0xd6bd93;
const CONCRETE = 0xc9c5bb;
const WHITE = 0xf4f3ee;

/** Collects coloured shapes into one mesh. `glow` is how strongly a shape shines at night. */
class Shapes {
  private readonly parts: BufferGeometry[] = [];

  add(shape: BufferGeometry, color: number, glow = 0): void {
    const flat = shape.index ? shape.toNonIndexed() : shape;
    flat.deleteAttribute('uv');
    const n = flat.getAttribute('position').count;
    const c = new Color(color);
    flat.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3));
    flat.setAttribute('aGlow', new Float32BufferAttribute(new Array(n).fill(glow), 1));
    this.parts.push(flat);
  }

  box(x: number, y: number, z: number, [w, h, d]: [number, number, number], color: number, angle = 0, glow = 0): void {
    this.add(new BoxGeometry(w, h, d).translate(0, h / 2, 0).rotateY(angle).translate(x, y, z), color, glow);
  }

  mesh(): Mesh {
    const mesh = new Mesh(
      mergeGeometries(this.parts),
      worldMaterial('landmark', { vertexColors: true }, {
        vertexHead: 'attribute float aGlow;\nvarying float vGlow;',
        vertexMain: 'vGlow = aGlow;',
        fragmentHead: 'varying float vGlow;',
        emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.76, 0.5) * (0.05 + vGlow) * uNight;',
      }),
    );
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    return mesh;
  }
}

/** Soft puffs that rise from a chimney and drift inland. */
function createSmoke(x: number, y: number, z: number): Points {
  const puffs = 46;
  const geometry = new BufferGeometry();
  geometry.setAttribute(
    'position',
    new Float32BufferAttribute(Array.from({ length: puffs }, () => [x, y, z]).flat(), 3),
  );
  geometry.setAttribute('aPuff', new Float32BufferAttribute(Array.from({ length: puffs }, (_, i) => i / puffs), 1));
  const points = new Points(
    geometry,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ...world, uPointScale: pointScale },
      defines: { USE_FOG: '' },
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        attribute float aPuff;
        uniform float uPointScale, uTime;
        varying float vAge;
        void main() {
          float age = fract(uTime / 34.0 + aPuff);
          vAge = age;
          float wobble = sin(aPuff * 47.0) * age;
          vec3 transformed = position + vec3(150.0 * age * age + 60.0 * age, 95.0 * sqrt(age), wobble * 22.0);
          #include <project_vertex>
          #include <fog_vertex>
          gl_PointSize = clamp((7.0 + 58.0 * age) * uPointScale / length(mvPosition.xyz), 1.0, 400.0);
        }`,
      fragmentShader: /* glsl */ `
        #include <fog_pars_fragment>
        varying float vAge;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float alpha = smoothstep(1.0, 0.1, r) * 0.6 * (1.0 - vAge) * smoothstep(0.0, 0.04, vAge);
          gl_FragColor = vec4(vec3(0.72) * uAmbient + vec3(0.05, 0.035, 0.02) * uNight, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }),
  );
  points.frustumCulled = false;
  points.renderOrder = 7;
  return points;
}

export interface Landmarks {
  group: Group;
  lights: Light[];
  beacons: Light[];
  update(time: number): void;
}

export function createLandmarks(terrain: Terrain): Landmarks {
  const rng = new Random(707);
  const shapes = new Shapes();
  const group = new Group();
  const lights: Light[] = [];
  const beacons: Light[] = [];

  /** Piled rocks along a line in the sea. */
  const breakwater = (x0: number, z0: number, x1: number, z1: number, width: number, height = 2.6) => {
    const length = Math.hypot(x1 - x0, z1 - z0);
    const angle = Math.atan2(-(z1 - z0), x1 - x0);
    shapes.box((x0 + x1) / 2, -4, (z0 + z1) / 2, [length, 4 + height * 0.55, width], ROCK, angle);
    for (let s = 0; s <= length; s += width * 0.45) {
      const t = s / length;
      const size = width * rng.range(0.3, 0.52);
      const rock = new IcosahedronGeometry(size, 0).scale(1, 0.6, 1).rotateY(rng.range(0, 6));
      const x = x0 + (x1 - x0) * t + rng.range(-0.25, 0.25) * width;
      const z = z0 + (z1 - z0) * t + rng.range(-0.25, 0.25) * width;
      shapes.add(rock.translate(x, height * 0.45, z), ROCK);
    }
  };
  const boat = (x: number, z: number, angle: number, length: number, sail: boolean) => {
    const hull = new CylinderGeometry(length * 0.17, length * 0.1, length * 0.16, 6).scale(1, 1, 2.9);
    shapes.add(hull.rotateY(angle).translate(x, length * 0.05, z), WHITE);
    shapes.box(x, length * 0.12, z, [length * 0.17, length * 0.09, length * 0.34], 0xdfe6ea, angle, 0.5);
    if (sail) shapes.box(x, length * 0.1, z, [0.18, length * 1.15, 0.18], 0xdedede, angle);
  };

  // Breakwaters in front of the city beaches.
  for (let z = -330; z < 1900; z += 335) {
    const x = coastX(z) - 185;
    breakwater(x, z - 82, x + 6, z + 82, 15);
  }

  // The marina.
  {
    const { z } = LANDMARKS.marina;
    const shore = coastX(z);
    breakwater(coastX(z - 190) + 12, z - 190, shore - 215, z - 170, 13);
    breakwater(shore - 215, z - 170, shore - 235, z + 150, 15);
    breakwater(coastX(z + 215) + 12, z + 215, shore - 120, z + 205, 12);
    shapes.box(shore - 14, -4, z, [64, 6.4, 330], CONCRETE);
    for (let i = 0; i < 6; i++) {
      const pierZ = z - 120 + i * 52;
      shapes.box(shore - 105, -2, pierZ, [125, 3, 3.2], 0xb09a78);
      for (let s = 0; s < 14; s++) {
        for (const side of [-1, 1]) {
          if (rng.chance(0.14)) continue;
          boat(shore - 52 - s * 8.6, pierZ + side * 10.5, rng.range(-0.06, 0.06), rng.range(8, 14), rng.chance(0.75));
        }
      }
      lights.push({ x: shore - 60, y: 5, z: pierZ, size: 4, color: [1.5, 1.2, 0.8] });
      lights.push({ x: shore - 140, y: 5, z: pierZ, size: 4, color: [1.5, 1.2, 0.8] });
    }
    beacons.push({ x: shore - 235, y: 9, z: z + 150, size: 8, color: [0.2, 2.2, 0.5], phase: 0.2 });
  }

  // The old port of Jaffa, below the hill.
  {
    const { z } = LANDMARKS.jaffaPort;
    const shore = coastX(z);
    breakwater(coastX(z - 260) + 10, z - 260, shore - 150, z - 215, 13);
    breakwater(shore - 150, z - 215, shore - 165, z + 110, 15);
    shapes.box(shore - 6, -4, z - 40, [44, 6.2, 330], 0xb8a888);
    for (let i = 0; i < 4; i++) {
      shapes.box(shore + 4, 2, z - 150 + i * 62, [18, 7, 48], 0xcdb288, 0, 0.12);
    }
    for (let i = 0; i < 26; i++) {
      boat(shore - 40 - (i % 3) * 26, z - 175 + Math.floor(i / 3) * 30, 1.57 + rng.range(-0.3, 0.3), rng.range(9, 15), rng.chance(0.3));
    }
    // Lighthouse.
    const lx = shore + 6;
    const lz = z - 235;
    const ground = Math.max(1, terrain.heightAt(lx, lz));
    shapes.add(new CylinderGeometry(2.6, 3.8, 20, 10).translate(lx, ground + 10, lz), WHITE, 0.25);
    shapes.add(new CylinderGeometry(3.3, 3.3, 1.6, 10).translate(lx, ground + 14, lz), 0xb5342c, 0.2);
    shapes.add(new CylinderGeometry(1.7, 1.7, 3, 8).translate(lx, ground + 21.5, lz), 0xfff0c0, 2.5);
    beacons.push({ x: lx, y: ground + 22, z: lz, size: 22, color: [2.4, 2.1, 1.4], phase: 0.5 });
  }

  // The church on top of the hill of Jaffa.
  {
    const { x, z } = JAFFA_HILL;
    const y = terrain.heightAt(x, z) - 1;
    shapes.box(x, y, z, [16, 13, 38], 0xd9a98a, 0.35, 0.18);
    shapes.box(x - 6, y, z + 19, [8, 30, 8], 0xd9a98a, 0.35, 0.3);
    shapes.add(new CylinderGeometry(0.4, 4.6, 7, 4).rotateY(0.35 + Math.PI / 4).translate(x - 6, y + 33.5, z + 19), 0xa8573a, 0.2);
  }

  // The clock tower at the entrance to Jaffa.
  {
    const x = JAFFA_HILL.x + 470;
    const z = JAFFA_HILL.z - 60;
    const y = terrain.heightAt(x, z);
    shapes.box(x, y, z, [6, 16, 6], STONE, 0.3, 0.3);
    shapes.box(x, y + 16, z, [4.6, 7, 4.6], 0xe6d3ad, 0.3, 0.7);
    shapes.box(x, y + 23, z, [2.4, 4, 2.4], 0xb08a5a, 0.3, 0.3);
  }

  // Shopping centre under the Azrieli towers, and the square around the round tower of Ramat Gan.
  {
    const { azrieli, roundTower } = LANDMARKS;
    const y = terrain.heightAt(azrieli.x, azrieli.z);
    shapes.box(azrieli.x, y, azrieli.z, [172, 0.6, 178], 0x9d9a92, -0.3, 0.3);
    shapes.box(azrieli.x, y, azrieli.z, [146, 13, 146], 0xd8d3c6, -0.3, 0.22);
    shapes.box(azrieli.x, y + 4, azrieli.z, [147, 4, 147], 0x55636c, -0.3, 1.6);
    shapes.box(roundTower.x, terrain.heightAt(roundTower.x, roundTower.z), roundTower.z, [90, 0.6, 90], 0x9d9a92, -0.3, 0.35);
    shapes.box(roundTower.x + 8, terrain.heightAt(roundTower.x, roundTower.z), roundTower.z, [52, 22, 40], 0xd8d3c6, -0.3, 0.25);
  }

  // Reading power station: its chimney is one of the city's best known sights.
  {
    const { x, z } = LANDMARKS.powerStation;
    const y = terrain.heightAt(x, z);
    const cx = x - 52;
    shapes.add(new CylinderGeometry(4.4, 7.6, 148, 18).translate(cx, y + 74, z), 0xd4d1c8, 0.1);
    for (const h of [140, 118, 96]) {
      const radius = 7.6 - (3.2 * h) / 148 + 0.12;
      shapes.add(new CylinderGeometry(radius - 0.08, radius + 0.08, 9, 18).translate(cx, y + h, z), 0xb5382f, 0.15);
      beacons.push({ x: cx, y: y + h + 4, z, size: 10, color: [2.4, 0.16, 0.1], phase: 0.1 });
    }
    for (const dz of [-75, -105]) {
      shapes.add(new CylinderGeometry(12, 12, 13, 20).translate(x + 40, y + 6.5, z + dz), 0xe4e2da, 0.06);
    }
    group.add(createSmoke(cx, y + 148, z));
  }

  group.add(shapes.mesh());

  // Ferris wheel in the amusement park by the river.
  const wheel = new Group();
  {
    const { x, z } = LANDMARKS.ferrisWheel;
    const y = terrain.heightAt(x, z);
    const radius = 24;
    const spokes = 16;
    const rim = new Shapes();
    for (const side of [-1.4, 1.4]) {
      rim.add(new TorusGeometry(radius, 0.35, 5, 48).translate(0, 0, side), WHITE, 0.6);
      for (let i = 0; i < spokes / 2; i++) {
        rim.add(new BoxGeometry(radius * 2, 0.22, 0.22).rotateZ((i * Math.PI * 2) / spokes).translate(0, 0, side), WHITE, 0.4);
      }
    }
    const bulbs: Light[] = [];
    for (let i = 0; i < spokes; i++) {
      const angle = (i * Math.PI * 2) / spokes;
      const cabin = new SphereGeometry(1.6, 7, 5).translate(Math.cos(angle) * radius, Math.sin(angle) * radius, 0);
      rim.add(cabin, [0xd84f4f, 0xe8b23c, 0x4f9ad8, 0x62b56a][i % 4], 0.8);
      const c = new Color().setHSL(i / spokes, 0.9, 0.55);
      for (const r of [1, 0.55]) {
        bulbs.push({
          x: Math.cos(angle) * radius * r,
          y: Math.sin(angle) * radius * r,
          z: 0,
          size: 4.5,
          color: [c.r * 1.8, c.g * 1.8, c.b * 1.8],
        });
      }
    }
    wheel.add(rim.mesh(), createLights(bulbs));
    wheel.position.set(x, y + radius + 4, z);
    const frame = new Shapes();
    for (const side of [-3, 3]) {
      for (const lean of [-0.42, 0.42]) {
        const leg = new BoxGeometry(0.9, radius + 7, 0.9).translate(0, -(radius + 7) / 2, 0).rotateZ(lean);
        frame.add(leg.translate(x, y + radius + 4, z + side), CONCRETE, 0.1);
      }
    }
    group.add(wheel, frame.mesh());
  }

  return {
    group,
    lights,
    beacons,
    update(time) {
      wheel.rotation.z = time * 0.06;
    },
  };
}
