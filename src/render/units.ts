import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  type Material,
} from 'three';
import { LAUNCHERS } from '../sim/defense';
import { TURN } from '../sim/roads';
import type { UnitKind } from '../sim/units';
import { worldMaterial } from './atmosphere';
import { shadedShape } from './buildings';

type Shade = [r: number, g: number, b: number];
const OLIVE: Shade = [0.2, 0.215, 0.13];
const SAND: Shade = [0.4, 0.35, 0.235];
const DARK: Shade = [0.035, 0.038, 0.04];
const STEEL: Shade = [0.33, 0.34, 0.34];
const PAD: Shade = [0.36, 0.345, 0.31];

/** Collects painted shapes. x runs along the grid; y is up. */
class Model {
  private readonly parts: [BufferGeometry, number, number, number][] = [];

  add(shape: BufferGeometry, [r, g, b]: Shade): this {
    this.parts.push([shape, r, g, b]);
    return this;
  }

  box(x: number, y: number, z: number, [w, h, d]: [number, number, number], shade: Shade): this {
    return this.add(new BoxGeometry(w, h, d).translate(x, y + h / 2, z), shade);
  }

  /** A lorry's frame, wheels and cab, pointing along +x. */
  truck(x: number, z: number, length: number, cab = true): this {
    this.box(x, 0.9, z, [length, 0.45, 2.5], DARK);
    for (let at = -length / 2 + 1.2; at < length / 2; at += 2.1) {
      for (const side of [-1.1, 1.1]) {
        this.add(new CylinderGeometry(0.62, 0.62, 0.45, 10).rotateX(Math.PI / 2).translate(x + at, 0.75, z + side), DARK);
      }
    }
    if (cab) this.box(x + length / 2 - 1.1, 1.3, z, [2.1, 2, 2.6], OLIVE).box(x + length / 2 - 0.35, 2.3, z, [0.75, 0.8, 2.3], DARK);
    return this;
  }

  sandbags(x: number, z: number, width: number, depth: number): this {
    for (const [dx, dz, w, d] of [[0, -depth / 2, width, 0.9], [0, depth / 2, width, 0.9], [-width / 2, 0, 0.9, depth], [width / 2, 0, 0.9, depth * 0.5]]) {
      this.box(x + dx, 0.15, z + dz, [w, 0.55, d], SAND).box(x + dx, 0.7, z + dz, [w * 0.98, 0.45, d * 0.8], SAND);
    }
    return this;
  }

  build(): BufferGeometry {
    return shadedShape(this.parts);
  }
}

function batteryGeometry(): BufferGeometry {
  const model = new Model().box(0, 0, 0, [38.5, 0.15, 38.5], PAD);
  for (const [x, z] of LAUNCHERS) {
    model.sandbags(x, z, 13, 9).truck(x, z, 8, false);
    // Twenty launch tubes in a frame, leaning back.
    const lean = 0.3;
    const tilt = (shape: BufferGeometry) => shape.rotateZ(lean).translate(x + 0.4, 1.5, z);
    model.add(tilt(new BoxGeometry(2.6, 4.2, 3.2).translate(0, 2.3, 0)), OLIVE);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 5; j++) {
        model.add(tilt(new BoxGeometry(0.46, 0.14, 0.46).translate(-0.93 + i * 0.62, 4.44, -1.24 + j * 0.62)), DARK);
      }
    }
    for (const dx of [-3.4, 3.4]) for (const dz of [-2, 2]) model.box(x + dx, 0.15, z + dz, [0.3, 1, 1.2], STEEL);
  }
  // Command post with its generator and antenna.
  return model
    .truck(10, -9, 9)
    .box(8.6, 1.35, -9, [5.6, 2.5, 2.6], OLIVE)
    .box(8.6, 1.9, -10.35, [1, 1.7, 0.08], DARK)
    .box(5, 0.15, -14.5, [3, 1.5, 1.8], OLIVE)
    .add(new CylinderGeometry(0.07, 0.12, 9, 6).translate(14, 4.6, -13), STEEL)
    .box(14, 8, -13, [1.1, 0.8, 0.12], STEEL)
    .build();
}

const radarBase = () =>
  new Model()
    .box(0, 0, 0, [18.5, 0.15, 18.5], PAD)
    .sandbags(0, 0, 15, 10)
    .truck(0, 0, 10)
    .box(-1.6, 1.35, 0, [4.2, 1.5, 2.5], OLIVE)
    .add(new CylinderGeometry(0.5, 0.7, 1.2, 10).translate(-1.6, 3.4, 0), STEEL)
    .box(6, 0.15, 6, [2.4, 1.4, 1.5], OLIVE)
    .build();

/** The panel that turns on top of the radar's truck. */
const radarPanel = () =>
  new Model()
    .add(new BoxGeometry(0.5, 3.8, 5.4).rotateZ(0.2).translate(0.3, 2.2, 0), OLIVE)
    .add(new BoxGeometry(0.08, 3.4, 5).rotateZ(0.2).translate(0.62, 2.24, 0), [0.13, 0.14, 0.11])
    .box(-0.5, 0, 0, [0.6, 2, 1.2], STEEL)
    .build();

/** A loaded lorry on the way to another place. */
export const lorryGeometry = () =>
  new Model()
    .truck(0, 0, 10)
    .box(-1.4, 1.35, 0, [6.4, 2.2, 2.5], OLIVE)
    .box(-1.4, 3.55, 0, [6, 0.25, 2.2], SAND)
    .build();

/** A yellow tower crane, 30 m high. */
export const craneGeometry = () => {
  const YELLOW: Shade = [0.75, 0.46, 0.04];
  return new Model()
    .box(0, 0, 0, [3.4, 0.8, 3.4], STEEL)
    .box(0, 0.8, 0, [1.1, 28, 1.1], YELLOW)
    .box(8.5, 26.6, 0, [22, 0.8, 0.8], YELLOW)
    .box(-4.5, 25.6, 0, [2.6, 2, 1.6], STEEL)
    .box(0.9, 24.4, 0.9, [1.6, 2, 1.4], STEEL)
    .box(12, 15, 0, [0.12, 11.6, 0.12], DARK)
    .box(12, 14, 0, [1.6, 1.1, 1.6], STEEL)
    .build();
};

export interface UnitModel {
  group: Group;
  update(time: number): void;
}

const geometries = new Map<string, BufferGeometry>();
const shared = (key: string, create: () => BufferGeometry) => {
  if (!geometries.has(key)) geometries.set(key, create());
  return geometries.get(key)!;
};

export function createUnitModel(kind: UnitKind, material: Material = unitMaterial()): UnitModel {
  const group = new Group();
  group.rotation.y = -TURN;
  const add = (geometry: BufferGeometry) => {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = !material.transparent;
    mesh.frustumCulled = false;
    group.add(mesh);
    return mesh;
  };
  if (kind === 'battery') {
    add(shared('battery', batteryGeometry));
    return { group, update: () => undefined };
  }
  add(shared('radar', radarBase));
  const panel = add(shared('panel', radarPanel));
  panel.position.set(-1.6, 4, 0);
  return { group, update: (time) => (panel.rotation.y = -time * 1.5) };
}

export const unitMaterial = () =>
  worldMaterial('unit', { vertexColors: true }, {
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.45) * 0.45 * uNight;',
  });
