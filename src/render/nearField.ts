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

/** Something small, placed in the world. */
export interface Item {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  angle: number;
  color: Color;
  /** Four values for the material's shader. */
  extra?: [number, number, number, number];
}

export interface Layer {
  geometry: BufferGeometry;
  material: Material;
  /** Items are drawn up to this distance from the camera. */
  far: number;
  /** Casts shadows on the areas closest to the camera. */
  castShadow?: boolean;
  /** Replaces the usual material when drawing shadows, for things that move in the shader. */
  depthMaterial?: Material;
  isOn: () => boolean;
}

/** Square area of the map, in metres. */
export interface Area {
  x: number;
  z: number;
  size: number;
}

/** Fills an area by adding items to each layer. The result must depend only on the area. */
export type Fill<Name extends string> = (area: Area, add: (layer: Name, item: Item) => void) => void;

const SIZE = 180;
const SHADOW_RANGE = 110;
/** Areas prepared per frame, to spread the work while the camera moves fast. */
const PER_FRAME = 2;
const UP = new Vector3(0, 1, 0);

interface Tile {
  area: Area;
  meshes: { layer: Layer; mesh: InstancedMesh }[];
}

/**
 * Small things around the camera. The whole city would need millions of them, so
 * they are created area by area as the camera comes near and removed behind it.
 */
export class NearField<Name extends string> {
  readonly group = new Group();
  private readonly tiles = new Map<string, Tile>();
  private readonly reach: number;

  constructor(
    private readonly layers: Record<Name, Layer>,
    private readonly fill: Fill<Name>,
  ) {
    this.reach = Math.max(...Object.values<Layer>(layers).map((l) => l.far));
  }

  update(camera: Camera): void {
    const { x, y, z } = camera.position;
    const isNear = y < this.reach;
    this.group.visible = isNear;
    if (!isNear && this.tiles.size === 0) return;
    /** Distance from the camera to the closest point of an area. */
    const away = (a: Area) =>
      Math.hypot(Math.max(0, a.x - x, x - a.x - SIZE), y, Math.max(0, a.z - z, z - a.z - SIZE));

    if (isNear) {
      const missing: { area: Area; key: string; distance: number }[] = [];
      for (let tx = Math.floor((x - this.reach) / SIZE); tx <= (x + this.reach) / SIZE; tx++) {
        for (let tz = Math.floor((z - this.reach) / SIZE); tz <= (z + this.reach) / SIZE; tz++) {
          const key = `${tx},${tz}`;
          if (this.tiles.has(key)) continue;
          const area = { x: tx * SIZE, z: tz * SIZE, size: SIZE };
          const distance = away(area);
          if (distance < this.reach) missing.push({ area, key, distance });
        }
      }
      missing.sort((a, b) => a.distance - b.distance);
      for (const { area, key } of missing.slice(0, PER_FRAME)) this.tiles.set(key, this.create(area));
    }

    for (const [key, tile] of this.tiles) {
      const distance = away(tile.area);
      if (distance > this.reach + SIZE) {
        this.remove(key, tile);
        continue;
      }
      for (const { layer, mesh } of tile.meshes) {
        mesh.visible = distance < layer.far && layer.isOn();
        mesh.castShadow = layer.castShadow === true && distance < SHADOW_RANGE;
      }
    }
  }

  /** Creates the things around a place again, because something there has changed. */
  refresh(x: number, z: number): void {
    const near = SIZE / 2 + 40;
    for (const [key, tile] of this.tiles) {
      const { area } = tile;
      if (Math.abs(area.x + SIZE / 2 - x) < near && Math.abs(area.z + SIZE / 2 - z) < near) this.remove(key, tile);
    }
  }

  private remove(key: string, tile: Tile): void {
    for (const { mesh } of tile.meshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.tiles.delete(key);
  }

  private create(area: Area): Tile {
    const items = new Map<Name, Item[]>();
    this.fill(area, (layer, item) => {
      const list = items.get(layer);
      if (list) list.push(item);
      else items.set(layer, [item]);
    });
    const matrix = new Matrix4();
    const rotation = new Quaternion();
    const position = new Vector3();
    const scale = new Vector3();
    const meshes = [...items].map(([name, list]) => {
      const layer = this.layers[name];
      const geometry = new BufferGeometry();
      for (const [key, attribute] of Object.entries(layer.geometry.attributes)) geometry.setAttribute(key, attribute);
      geometry.setIndex(layer.geometry.index);
      if (list[0].extra) {
        geometry.setAttribute('aExtra', new InstancedBufferAttribute(new Float32Array(list.flatMap((i) => i.extra!)), 4));
      }
      const mesh = new InstancedMesh(geometry, layer.material, list.length);
      list.forEach((item, i) => {
        rotation.setFromAxisAngle(UP, item.angle);
        matrix.compose(position.set(item.x, item.y, item.z), rotation, scale.set(item.width, item.height, item.depth));
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, item.color);
      });
      // Half the diagonal of the area, and more where people walk over its border.
      const radius = SIZE * 0.71 + (list[0].extra ? 60 : 12);
      mesh.boundingSphere = new Sphere(new Vector3(area.x + SIZE / 2, list[0].y, area.z + SIZE / 2), radius);
      mesh.receiveShadow = true;
      if (layer.depthMaterial) mesh.customDepthMaterial = layer.depthMaterial;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      return { layer, mesh };
    });
    return { area, meshes };
  }
}
