import {
  BufferGeometry,
  Color,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  type Camera,
  type Material,
} from 'three';
import { curvatureDrop } from './atmosphere';

export interface Instance {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  angle: number;
  color: Color;
  /** Number of the building or tree this belongs to, for changing it later. */
  owner?: number;
  /** Facade style; see facade.ts. */
  style?: [style: number, seed: number, light: number, base: number];
}

export interface ChunkOptions {
  /** Side of the square areas that are drawn or skipped as a whole. */
  size: number;
  /** Drawn only when the camera is between these distances from the area. */
  near?: number;
  far?: number;
  /** Casts shadows only when the camera is closer than this. */
  shadowRange?: number;
}

const UP = new Vector3(0, 1, 0);

/** Many copies of one shape, split into square areas so that those out of view cost nothing. */
export class Chunks {
  readonly group = new Group();
  enabled = true;
  private readonly areas: { mesh: InstancedMesh; sphere: Sphere }[];
  private readonly areaAt = new Map<number, { mesh: InstancedMesh; owners: Int32Array }>();

  constructor(
    instances: Instance[],
    geometry: BufferGeometry,
    material: Material,
    private readonly options: ChunkOptions,
  ) {
    const areas = new Map<number, Instance[]>();
    for (const instance of instances) {
      const key = Math.floor(instance.x / options.size) * 65536 + Math.floor(instance.z / options.size);
      const area = areas.get(key);
      if (area) area.push(instance);
      else areas.set(key, [instance]);
    }
    const matrix = new Matrix4();
    const rotation = new Quaternion();
    const position = new Vector3();
    const scale = new Vector3();
    this.areas = [...areas].map(([key, area]) => {
      const own = new BufferGeometry();
      for (const [name, attribute] of Object.entries(geometry.attributes)) own.setAttribute(name, attribute);
      own.setIndex(geometry.index);
      if (area[0].style) {
        own.setAttribute('aStyle', new InstancedBufferAttribute(new Float32Array(area.flatMap((i) => i.style!)), 4));
      }
      const mesh = new InstancedMesh(own, material, area.length);
      area.forEach((b, i) => {
        rotation.setFromAxisAngle(UP, b.angle);
        matrix.compose(position.set(b.x, b.y, b.z), rotation, scale.set(b.width, b.height, b.depth));
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, b.color);
      });
      mesh.computeBoundingSphere();
      mesh.receiveShadow = true;
      mesh.castShadow = options.shadowRange === undefined || options.shadowRange > 0;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      if (area[0].owner !== undefined) this.areaAt.set(key, { mesh, owners: Int32Array.from(area, (i) => i.owner ?? -1) });
      return { mesh, sphere: mesh.boundingSphere!.clone() };
    });
    this.group.matrixAutoUpdate = false;
  }

  /** Changes everything that belongs to one owner, which stands within `reach` of a place. */
  change(owner: number, x: number, z: number, reach: number, apply: (mesh: InstancedMesh, i: number) => void): void {
    const { size } = this.options;
    for (let ax = Math.floor((x - reach) / size); ax <= Math.floor((x + reach) / size); ax++) {
      for (let az = Math.floor((z - reach) / size); az <= Math.floor((z + reach) / size); az++) {
        const area = this.areaAt.get(ax * 65536 + az);
        area?.owners.forEach((o, i) => {
          if (o === owner) apply(area.mesh, i);
        });
      }
    }
  }

  update(camera: Camera): void {
    const { near = 0, far = Infinity, shadowRange } = this.options;
    const { x, y, z } = camera.position;
    this.group.visible = this.enabled && y < far + 400;
    if (!this.group.visible) return;
    for (const { mesh, sphere } of this.areas) {
      const away = Math.hypot(sphere.center.x - x, sphere.center.z - z);
      const direct = Math.hypot(away, sphere.center.y - y);
      mesh.visible = direct >= near && direct < far;
      if (!mesh.visible) continue;
      if (shadowRange) mesh.castShadow = direct < shadowRange;
      // Culling must use the place where the area is drawn, on the curved ground.
      mesh.boundingSphere!.center.y = sphere.center.y - curvatureDrop(away) / 2;
      mesh.boundingSphere!.radius = sphere.radius + curvatureDrop(away + this.options.size) / 2;
    }
  }
}
