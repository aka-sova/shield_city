import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedMesh,
  MeshLambertMaterial,
  Vector3,
  type Camera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { smoothstep } from '../sim/noise';
import type { Traffic } from '../sim/traffic';

/** Vehicles are drawn up to this distance; less near the ground, where they are soon too small to see. */
const RANGE = 4000;

const PAINT = [0xf2f2f0, 0xd9dadb, 0x9a9da1, 0x33363b, 0x1d1f22, 0x8f2320, 0x27476e, 0xb9ab8c, 0x2f5a46].map(
  (c) => new Color(c),
);
const CARGO = [0xe9e9e6, 0xd8c9a4, 0x8ba3b8, 0xc05a38].map((c) => new Color(c));

type Part = [length: number, height: number, width: number, x: number, y: number, shade: number];

/** Vehicles point along +x. A shade of 1 takes the paint colour; lower values stay dark. */
function assemble(parts: Part[]): BufferGeometry {
  return mergeGeometries(
    parts.map(([length, height, width, x, y, shade]) => {
      const box = new BoxGeometry(length, height, width).translate(x, y, 0);
      box.deleteAttribute('uv');
      const n = box.getAttribute('position').count;
      box.setAttribute('color', new Float32BufferAttribute(new Array(n * 3).fill(shade), 3));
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
];
const TRUCK: Part[] = [
  [6.4, 2.5, 2.4, -1.3, 2.05, 1],
  [1.9, 2.0, 2.3, 3.2, 1.6, 0.8],
  [0.5, 0.8, 2.1, 4.0, 2.05, 0.08],
  [9.0, 0.35, 2.1, 0, 0.7, 0.1],
  [0.95, 0.95, 2.45, 3.0, 0.48, 0.05],
  [1.9, 0.95, 2.45, -2.9, 0.48, 0.05],
];

export class VehicleView {
  readonly meshes: InstancedMesh[];
  private readonly forward = new Vector3();

  constructor(private readonly traffic: Traffic) {
    const material = new MeshLambertMaterial({ vertexColors: true });
    this.meshes = [CAR, TRUCK].map((parts) => {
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
    const counts = [0, 0];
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
        const kind = isTruck[v];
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
        const palette = kind ? CARGO : PAINT;
        palette[Math.floor(tint[v] * palette.length)].toArray(mesh.instanceColor!.array, slot * 3);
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
