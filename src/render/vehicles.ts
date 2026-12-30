import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Points,
  ShaderMaterial,
  AdditiveBlending,
  Vector3,
  type Camera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { smoothstep } from '../sim/noise';
import type { Traffic } from '../sim/traffic';
import { CARRIAGE_LENGTH, type Trains } from '../sim/trains';
import { world, worldMaterial } from './atmosphere';
import { pointScale } from './lights';

/** Vehicles are drawn up to this distance; less near the ground, where they are soon too small to see. */
const RANGE = 4000;

export const PAINT = [0xf2f2f0, 0xd9dadb, 0x9a9da1, 0x33363b, 0x1d1f22, 0x8f2320, 0x27476e, 0xb9ab8c, 0x2f5a46].map(
  (c) => new Color(c),
);
const CARGO = [0xe9e9e6, 0xd8c9a4, 0x8ba3b8, 0xc05a38].map((c) => new Color(c));

/** The last value marks lamps and windows: 1 shines white, 2 red, 3 warm. */
type Part = [length: number, height: number, width: number, x: number, y: number, shade: number, lamp?: number];

export const vehicleMaterial = () =>
  worldMaterial('vehicle', { vertexColors: true }, {
    vertexHead: 'attribute float aLamp;\nvarying float vLamp;',
    vertexMain: 'vLamp = aLamp;',
    fragmentHead: 'varying float vLamp;',
    emissive: /* glsl */ `
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.22 * uNight;
      if (vLamp > 2.5) totalEmissiveRadiance += vec3(1.0, 0.82, 0.55) * 0.9 * uNight;
      else if (vLamp > 1.5) totalEmissiveRadiance += vec3(2.0, 0.08, 0.04) * uNight;
      else if (vLamp > 0.5) totalEmissiveRadiance += vec3(2.4, 2.1, 1.6) * uNight;`,
  });

/** Vehicles point along +x. A shade of 1 takes the paint colour; lower values stay dark. */
function assemble(parts: Part[]): BufferGeometry {
  return mergeGeometries(
    parts.map(([length, height, width, x, y, shade, lamp = 0]) => {
      const box = new BoxGeometry(length, height, width).translate(x, y, 0);
      box.deleteAttribute('uv');
      const n = box.getAttribute('position').count;
      box.setAttribute('color', new Float32BufferAttribute(new Array(n * 3).fill(shade), 3));
      box.setAttribute('aLamp', new Float32BufferAttribute(new Array(n).fill(lamp), 1));
      return box;
    }),
  );
}

const CAR: Part[] = [
  [4.4, 0.62, 1.8, 0, 0.66, 1],
  [2.3, 0.52, 1.58, -0.25, 1.2, 0.09],
  [1.7, 0.08, 1.5, -0.25, 1.5, 1],
  [0.7, 0.66, 1.88, 1.35, 0.33, 0.05],
  [0.7, 0.66, 1.88, -1.4, 0.33, 0.05],
  [0.06, 0.16, 1.6, 2.2, 0.72, 0.8, 1],
  [0.06, 0.14, 1.6, -2.2, 0.78, 0.3, 2],
];
const TRUCK: Part[] = [
  [6.4, 2.5, 2.4, -1.3, 2.05, 1],
  [1.9, 2.0, 2.3, 3.2, 1.6, 0.8],
  [0.5, 0.8, 2.1, 4.0, 2.05, 0.08],
  [9.0, 0.35, 2.1, 0, 0.7, 0.1],
  [0.95, 0.95, 2.45, 3.0, 0.48, 0.05],
  [1.9, 0.95, 2.45, -2.9, 0.48, 0.05],
  [0.08, 0.2, 2.0, 4.17, 0.85, 0.8, 1],
  [0.08, 0.2, 2.2, -4.52, 0.85, 0.3, 2],
];
const BUS: Part[] = [
  [10.4, 2.5, 2.5, 0, 1.75, 1],
  [9.6, 0.95, 2.56, -0.1, 2.15, 0.06, 3],
  [0.1, 1.5, 2.2, 5.2, 1.95, 0.06],
  [6.5, 0.3, 1.8, -1, 3.1, 0.7],
  [1, 0.95, 2.56, 3.2, 0.48, 0.05],
  [1, 0.95, 2.56, -3.2, 0.48, 0.05],
  [0.08, 0.2, 2.1, 5.24, 0.8, 0.8, 1],
  [0.08, 0.2, 2.1, -5.24, 0.9, 0.3, 2],
];
const CARRIAGE: Part[] = [
  [CARRIAGE_LENGTH, 2.9, 2.9, 0, 2.35, 1],
  [CARRIAGE_LENGTH - 1.6, 0.95, 2.96, 0, 2.75, 0.08, 3],
  [CARRIAGE_LENGTH, 0.4, 2.98, 0, 1.35, 0.35],
  [CARRIAGE_LENGTH - 3, 0.3, 2.0, 0, 3.9, 0.6],
  [CARRIAGE_LENGTH - 2, 0.8, 2.2, 0, 0.6, 0.08],
];

/** The same car, with its lamps off. */
export const parkedCarGeometry = () => assemble(CAR.map((p) => p.slice(0, 6) as Part));

const BUSES = [0x3f8f4f, 0xe8e9e6, 0x2f7fa8].map((c) => new Color(c));

export class VehicleView {
  readonly meshes: InstancedMesh[];
  private readonly forward = new Vector3();

  constructor(private readonly traffic: Traffic) {
    const material = vehicleMaterial();
    this.meshes = [CAR, TRUCK, BUS].map((parts) => {
      const mesh = new InstancedMesh(assemble(parts), material, traffic.count);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.setColorAt(0, PAINT[0]);
      mesh.instanceColor!.setUsage(DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      return mesh;
    });
  }

  /** Draws the vehicles near the camera, `blend` of the way from the previous tick to the last. */
  update(camera: Camera, distance: number, blend: number): void {
    const counts = [0, 0, 0];
    const visible = distance < RANGE;
    if (visible) {
      const { state, previous, isTruck, tint, count } = this.traffic;
      const { x: cx, y: cy, z: cz } = camera.position;
      const range = Math.min(RANGE, 1300 + distance * 1.6);
      const { x: fx, y: fy, z: fz } = camera.getWorldDirection(this.forward);
      // Slightly enlarged from afar, so that traffic stays readable, then shrinking away.
      const size = (1 + 1.1 * smoothstep(500, 2600, distance)) * (1 - smoothstep(3200, RANGE, distance));
      for (let v = 0; v < count; v++) {
        const i = v * 4;
        const x = previous[i] + (state[i] - previous[i]) * blend;
        const z = previous[i + 2] + (state[i + 2] - previous[i + 2]) * blend;
        if (Math.hypot(x - cx, z - cz) > range) continue;
        const y = previous[i + 1] + (state[i + 1] - previous[i + 1]) * blend;
        // Behind the camera, with a margin for vehicles that cast a shadow into view.
        if ((x - cx) * fx + (y - cy) * fy + (z - cz) * fz < -20) continue;
        let turn = state[i + 3] - previous[i + 3];
        if (turn > Math.PI) turn -= 2 * Math.PI;
        else if (turn < -Math.PI) turn += 2 * Math.PI;
        const heading = previous[i + 3] + turn * blend;
        const cos = Math.cos(heading) * size;
        const sin = Math.sin(heading) * size;
        // Half of the long vehicles are buses.
        const kind = isTruck[v] ? (tint[v] < 0.5 ? 1 : 2) : 0;
        const mesh = this.meshes[kind];
        const slot = counts[kind]++;
        const m = mesh.instanceMatrix.array;
        const o = slot * 16;
        m[o] = cos;
        m[o + 1] = 0;
        m[o + 2] = -sin;
        m[o + 3] = 0;
        m[o + 4] = 0;
        m[o + 5] = size;
        m[o + 6] = 0;
        m[o + 7] = 0;
        m[o + 8] = sin;
        m[o + 9] = 0;
        m[o + 10] = cos;
        m[o + 11] = 0;
        m[o + 12] = x;
        m[o + 13] = y + 0.05;
        m[o + 14] = z;
        m[o + 15] = 1;
        const palette = [PAINT, CARGO, BUSES][kind];
        palette[Math.floor(tint[v] * (kind ? 97.3 : 1) * palette.length) % palette.length].toArray(mesh.instanceColor!.array, slot * 3);
      }
    }
    this.meshes.forEach((mesh, kind) => {
      mesh.count = counts[kind];
      mesh.visible = counts[kind] > 0;
      for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!]) {
        attribute.clearUpdateRanges();
        attribute.addUpdateRange(0, counts[kind] * attribute.itemSize);
        attribute.needsUpdate = true;
      }
    });
  }
}

/** All trains, drawn between their last two positions. */
export class TrainView {
  readonly mesh: InstancedMesh;

  constructor(private readonly trains: Trains) {
    this.mesh = new InstancedMesh(assemble(CARRIAGE), vehicleMaterial(), trains.count);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    for (let i = 0; i < trains.count; i++) this.mesh.setColorAt(i, new Color(i % 8 === 0 || i % 8 === 7 ? 0x3b6ea8 : 0xe8eaec));
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
  }

  update(distance: number, blend: number): void {
    this.mesh.visible = distance < 9000;
    if (!this.mesh.visible) return;
    const { state, previous, count } = this.trains;
    const m = this.mesh.instanceMatrix.array;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      // A train that starts again at the other end of the line must not sweep across the map.
      const jumped = Math.abs(state[o + 2] - previous[o + 2]) > 50;
      const at = (k: number) => (jumped ? state[o + k] : previous[o + k] + (state[o + k] - previous[o + k]) * blend);
      const cos = Math.cos(state[o + 3]);
      const sin = Math.sin(state[o + 3]);
      m.set([cos, 0, -sin, 0, 0, 1, 0, 0, sin, 0, cos, 0, at(0), at(1) + 0.1, at(2), 1], i * 16);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/**
 * Headlights and tail lights of every vehicle as points. The graphics card moves
 * them, so the whole city's traffic stays visible from far away at little cost.
 */
export class TrafficLights {
  readonly points: Points;
  private readonly attributes: InstancedBufferAttribute[];
  private readonly blend = { value: 0 };
  private readonly spread = { value: 1 };
  private lastTime = -1;

  constructor(traffic: Traffic) {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([1, 0, 0, -1, 0, 0], 3));
    this.attributes = [traffic.previous, traffic.state].map((a) =>
      new InstancedBufferAttribute(a, 4).setUsage(DynamicDrawUsage) as InstancedBufferAttribute,
    );
    geometry.setAttribute('aFrom', this.attributes[0]);
    geometry.setAttribute('aTo', this.attributes[1]);
    geometry.instanceCount = traffic.count;
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: { ...world, uPointScale: pointScale, uBlend: this.blend, uSpread: this.spread },
      vertexShader: /* glsl */ `
        attribute vec4 aFrom, aTo;
        uniform float uPointScale, uBlend, uNight, uHaze, uSpread;
        varying vec3 vColor;
        void main() {
          vec3 heading = vec3(cos(aTo.w), 0.0, -sin(aTo.w));
          vec3 transformed = mix(aFrom.xyz, aTo.xyz, uBlend) + heading * position.x * 2.4 * uSpread + vec3(0.0, 0.8 * uSpread, 0.0);
          #include <project_vertex>
          float distance = length(mvPosition.xyz);
          float facing = dot(normalize(-fromCamera), heading) * position.x;
          float beam = smoothstep(-0.15, 0.7, facing);
          float size = (position.x > 0.0 ? 2.6 : 1.7) * uPointScale / max(distance, 1.0);
          float drawn = clamp(size, 1.6, 46.0);
          float clear = exp(-distance * uHaze / 46000.0) * (1.0 - smoothstep(9000.0, 26000.0, distance));
          float strength = beam * min(1.0, size * size / (drawn * drawn) + 0.22) * clear * uNight;
          vColor = (position.x > 0.0 ? vec3(1.3, 1.15, 0.9) : vec3(1.3, 0.08, 0.04)) * strength;
          gl_PointSize = drawn;
          if (strength < 0.003) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        void main() {
          float r = length(gl_PointCoord - 0.5) * 2.0;
          float halo = smoothstep(1.0, 0.0, r);
          gl_FragColor = vec4(vColor * (halo * halo * 0.6 + smoothstep(0.5, 0.15, r)), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 6;
  }

  update(distance: number, blend: number, time: number, night: number): void {
    this.points.visible = night > 0.02 && distance < 26_000;
    if (!this.points.visible) return;
    this.blend.value = blend;
    // Vehicles are drawn larger from afar; see VehicleView.
    this.spread.value = 1 + 1.1 * smoothstep(500, 2600, distance);
    if (time === this.lastTime) return;
    this.lastTime = time;
    for (const attribute of this.attributes) attribute.needsUpdate = true;
  }
}
