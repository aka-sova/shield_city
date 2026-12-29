import {
  BoxGeometry,
  BufferGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  SphereGeometry,
  type Camera,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Building, City } from '../sim/city';
import type { GraphicsSettings } from '../settings';
import { worldMaterial } from './atmosphere';
import { FACADE, facadeMaterial, heightScale } from './facade';
import { Chunks, type Instance } from './instances';
import type { Light } from './lights';

const colors = (...hex: number[]) => hex.map((c) => new Color(c));
const WHITE_CITY = colors(0xf4efe4, 0xece5d6, 0xf7f3ea, 0xe6dcc8, 0xf1eadc, 0xddd0b8, 0xe9dfcc);
const GLASS = colors(0x8fa3b3, 0xa9b8c4, 0xc4ccd0, 0x7f949f, 0xd6d4cc);
const SHEDS = colors(0xb9bcbb, 0xa3adb3, 0xc7bfae, 0x9d8f84);
const STONES = colors(0xd6bd93, 0xcbb086, 0xdcc7a0, 0xc2a57c, 0xd9c3a2);
const TILES = colors(0xa8573a, 0xb5694a, 0x96503a, 0xb87a56, 0x8c5a48);
const LEAVES = colors(0x5f7d3c, 0x6f8c46, 0x4f7040, 0x82904f);
const SIGNS = colors(0x4aa8ff, 0xff5a6e, 0xffffff, 0xffc04a, 0x5affc8);
const pick = (palette: Color[], t: number) => palette[Math.floor(t * palette.length) % palette.length];
/** Further random values from the one stored with each building. */
const random = (b: Building, n: number) => (b.tint * 97.31 * (n + 1) + n * 0.377) % 1;

function describe(buildings: Building[]) {
  const boxes: Instance[] = [];
  const rounds: Instance[] = [];
  const prisms: Instance[] = [];
  const gables: Instance[] = [];
  const balconies: Instance[] = [];
  /** Rooms on top of apartment buildings. */
  const rooftops: Instance[] = [];
  const heaters: Instance[] = [];
  const domes: Instance[] = [];
  const beacons: Light[] = [];

  for (const b of buildings) {
    const r = random(b, 0);
    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    /** A part of the building, placed relative to its centre and base. */
    const part = (
      along: number,
      across: number,
      up: number,
      [width, height, depth]: [number, number, number],
      color: Color,
      style?: Instance['style'],
    ): Instance => ({
      x: b.x + along * cos + across * sin,
      y: b.y + up,
      z: b.z - along * sin + across * cos,
      width,
      height,
      depth,
      angle: b.angle,
      color,
      style,
    });
    const shaded = (palette: Color[]) => pick(palette, b.tint).clone().multiplyScalar(0.93 + 0.1 * r);
    const plain = (light = 0): Instance['style'] => [FACADE.plain, r, light, 0];
    const light = 0.65 + 0.7 * random(b, 1);

    switch (b.kind) {
      case 'house': {
        boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], shaded(WHITE_CITY), [FACADE.apartment, b.tint, light, 0]));
        const tiles = pick(TILES, r).clone().multiplyScalar(0.85 + 0.3 * b.tint);
        gables.push(part(0, 0, b.height, [b.width * 1.08, 2.4, b.depth * 1.12], tiles));
        break;
      }
      case 'stone':
        boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], shaded(STONES), [FACADE.stone, b.tint, light * 1.3, 0]));
        if (r < 0.2) {
          const size = Math.min(b.width, b.depth) * 0.62;
          domes.push(part(0, 0, b.height, [size, size * 0.62, size], pick(STONES, random(b, 2))));
        }
        break;
      case 'industrial':
        boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], shaded(SHEDS), [FACADE.industrial, b.tint, 0.7, 0]));
        break;
      case 'hotel': {
        const wall = shaded(WHITE_CITY);
        boxes.push(
          part(0, 0, 0, [b.width, b.height, b.depth], wall, [FACADE.apartment, b.tint, light * 1.2, 0]),
          part(0, 0, b.height, [b.width * 0.5, 4, b.depth * 0.4], wall, plain()),
          part(0, 0, b.height + 4, [1, 2.4, b.depth * 0.36], pick(SIGNS, random(b, 2)), plain(3)),
        );
        // Balconies along the whole front, towards the sea.
        const band: Instance['style'] = [FACADE.ribbon, b.tint, light, 4];
        balconies.push(part(-b.width / 2, 0, 4, [3, b.height - 7, b.depth * 0.94], wall, band));
        break;
      }
      case 'tower':
        describeTower();
        break;
      case 'apartment': {
        const wall = shaded(WHITE_CITY);
        const modern = r < 0.3;
        const style = modern ? FACADE.ribbon : FACADE.apartment;
        boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], wall, [style, b.tint, light, 0]));
        rooftops.push(
          part((r - 0.5) * b.width * 0.5, (b.tint - 0.5) * b.depth * 0.4, b.height, [4.6, 2.6, 3.8], wall, plain()),
        );
        const side = random(b, 2) < 0.5 ? 1 : -1;
        const shift = (random(b, 3) - 0.5) * 0.3 * b.width;
        const band: Instance['style'] = [FACADE.ribbon, b.tint, light, 3.4];
        if (b.height > 6) {
          const depth = 2.6;
          const height = b.height - 4.2;
          balconies.push(part(shift, (side * b.depth) / 2, 3.4, [b.width * 0.42, height, depth], wall, band));
          if (r > 0.55) balconies.push(part(-shift, (-side * b.depth) / 2, 3.4, [b.width * 0.3, height, depth], wall, band));
        }
        // Solar water heaters stand on almost every roof.
        const count = 1 + Math.floor(random(b, 4) * 3.99);
        for (let i = 0; i < count; i++) {
          const along = (((i + 0.7) / (count + 0.4)) - 0.5) * b.width * 0.85;
          heaters.push(part(along, -Math.sign(b.tint - 0.5) * b.depth * 0.28, b.height, [1, 1, 1], pick(WHITE_CITY, 0)));
        }
      }
    }

    function describeTower(): void {
      const glass = shaded(GLASS);
      const facade = (base = 0): Instance['style'] => [
        random(b, 2) < 0.75 ? FACADE.glass : FACADE.ribbon,
        b.tint,
        light * 0.75,
        base,
      ];
      const concrete = pick(WHITE_CITY, r);
      const top = b.y + b.height;
      let mast = 0;
      if (b.shape) {
        (b.shape === 'round' ? rounds : prisms).push(part(0, 0, 0, [b.width, b.height, b.depth], glass, facade()));
        const rim = part(0, 0, b.height, [b.width * 0.8, 5, b.depth * 0.8], concrete, plain(0.4));
        (b.shape === 'round' ? rounds : prisms).push(rim);
        mast = b.height > 180 ? 22 : 0;
      } else if (r < 0.16) {
        const size = Math.min(b.width, b.depth);
        rounds.push(part(0, 0, 0, [size, b.height, size], glass, facade()));
        rounds.push(part(0, 0, b.height, [size * 0.7, 4, size * 0.7], concrete, plain(0.35)));
      } else if (r < 0.45) {
        // Two slabs of different height.
        const low = b.height * (0.62 + 0.25 * random(b, 3));
        boxes.push(part(-b.width * 0.22, 0, 0, [b.width * 0.56, b.height, b.depth], glass, facade()));
        boxes.push(part(b.width * 0.28, 0, 0, [b.width * 0.44, low, b.depth * 0.84], concrete, facade()));
        boxes.push(part(-b.width * 0.22, 0, b.height, [b.width * 0.4, 5, b.depth * 0.6], concrete, plain(0.2)));
      } else if (r < 0.7) {
        // Stepped.
        const step = b.height * (0.55 + 0.2 * random(b, 3));
        const upper = b.height - step;
        boxes.push(part(0, 0, 0, [b.width, step, b.depth], glass, facade()));
        boxes.push(part(0, 0, step, [b.width * 0.74, upper, b.depth * 0.74], glass, facade(step)));
        boxes.push(part(0, 0, b.height, [b.width * 0.5, 4, b.depth * 0.5], concrete, plain(0.4)));
      } else {
        boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], glass, facade()));
        boxes.push(part(0, 0, b.height, [b.width * 0.62, 5 + r * 5, b.depth * 0.62], concrete, plain(0.3)));
        // Ribs on two sides.
        for (const side of [-1, 1]) {
          boxes.push(part((side * b.width) / 2, 0, 0, [1.2, b.height + 3, b.depth * 0.3], concrete, plain()));
        }
      }
      if (b.height > 135 && !b.shape) mast = 18 + r * 14;
      if (mast) boxes.push(part(0, 0, b.height + 4, [0.9, mast, 0.9], concrete, plain()));
      if (b.height > 95) {
        beacons.push({ x: b.x, y: top + 6 + mast, z: b.z, size: 9, color: [2.4, 0.16, 0.1], phase: random(b, 5) });
      }
    }
  }
  return { boxes, rounds, prisms, gables, balconies, rooftops, heaters, domes, beacons };
}

/** A gable roof of unit size, with its base at y = 0. */
function gableGeometry(): BufferGeometry {
  const a = [-0.5, 0, -0.5];
  const b = [0.5, 0, -0.5];
  const c = [0.5, 0, 0.5];
  const d = [-0.5, 0, 0.5];
  const e = [-0.5, 1, 0];
  const f = [0.5, 1, 0];
  const triangles = [d, c, f, d, f, e, b, a, e, b, e, f, a, d, e, c, b, f];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(triangles.flat(), 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** Joins shapes into one, each with its own shade that multiplies the instance colour. */
export function shadedShape(parts: [shape: BufferGeometry, r: number, g: number, b: number][]): BufferGeometry {
  return mergeGeometries(
    parts.map(([shape, r, g, b]) => {
      const flat = shape.index ? shape.toNonIndexed() : shape;
      flat.deleteAttribute('uv');
      const n = flat.getAttribute('position').count;
      flat.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n }, () => [r, g, b]).flat(), 3));
      return flat;
    }),
  );
}

/** A tilted solar panel, facing south, with its water tank. In metres. */
const heaterGeometry = () =>
  shadedShape([
    [new BoxGeometry(2, 0.08, 1.7).rotateX(0.6).translate(0, 0.7, 0.4), 0.05, 0.08, 0.14],
    [new CylinderGeometry(0.32, 0.32, 1.7, 8).rotateZ(Math.PI / 2).translate(0, 1.45, -0.5), 1, 1, 1],
    [new BoxGeometry(1.5, 1.3, 0.08).translate(0, 0.65, -0.5), 0.35, 0.35, 0.35],
  ]);

const treeGeometry = () =>
  shadedShape([
    [new IcosahedronGeometry(0.44, 0).translate(0, 0.62, 0), 1, 1, 1],
    [new CylinderGeometry(0.05, 0.07, 0.35, 5, 1, true).translate(0, 0.17, 0), 0.55, 0.42, 0.34],
  ]);

/** Distance from which trees are drawn in the simplest shape. */
const TREE_DETAIL = 850;

/** A pyramid with six corners in all and no hidden sides. */
function bushGeometry(): BufferGeometry {
  const ring = [0, 1, 2, 3, 4].map((i) => (i * Math.PI * 2) / 5);
  const position = [0, 1, 0, ...ring.flatMap((a) => [Math.cos(a) * 0.46, 0.3, Math.sin(a) * 0.46])];
  const normal = [0, 1, 0, ...ring.flatMap((a) => [Math.cos(a) * 0.8, 0.6, Math.sin(a) * 0.8])];
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setIndex([0, 1, 2, 3, 4].flatMap((i) => [0, 1 + ((i + 1) % 5), 1 + i]));
  return geometry;
}

function palmGeometry(): BufferGeometry {
  const fronds = Array.from({ length: 8 }, (_, i) =>
    new ConeGeometry(0.07, 0.42, 3)
      .scale(1, 1, 0.3)
      .translate(0, 0.21, 0)
      .rotateZ(-1.75 - (i % 2) * 0.25)
      .rotateY((i * Math.PI) / 4)
      .translate(0, 0.94, 0),
  );
  return shadedShape([
    [new CylinderGeometry(0.02, 0.035, 0.94, 5, 1, true).translate(0, 0.47, 0), 1.3, 0.95, 0.75],
    ...fronds.map((f): [BufferGeometry, number, number, number] => [f, 1, 1, 0.9]),
  ]);
}

export interface CityView {
  group: Group;
  beacons: Light[];
  update(camera: Camera, distance: number, graphics: GraphicsSettings): void;
}

export function createCityView(city: City): CityView {
  const parts = describe(city.buildings);
  const flat = facadeMaterial('flat');
  const round = facadeMaterial('round');
  const matte = worldMaterial('matte', {}, {
    // Lamps below light the underside of everything a little.
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.06 * uNight;',
  });
  const shaded = worldMaterial('shaded', { vertexColors: true }, {
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.12 * uNight;',
  });
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  // The fourth side of the box is its underside, which is never seen.
  const { array } = box.getIndex()!;
  box.setIndex([...array.slice(0, 18), ...array.slice(24)]);
  const cylinder = new CylinderGeometry(0.5, 0.5, 1, 24).translate(0, 0.5, 0);
  const prism = new CylinderGeometry(0.577, 0.577, 1, 3).toNonIndexed().translate(0, 0.5, 0);
  prism.computeVertexNormals();
  const dome = new SphereGeometry(0.5, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 2, 1);

  const treeInstances = city.trees.map((t, i) => {
    const r = (i * 0.61803) % 1;
    const width = t.palm ? t.size : t.size * (0.85 + 0.35 * r);
    return { ...t, width, depth: width, height: t.size, angle: r * 6.3, color: pick(LEAVES, r) };
  });
  // From afar a tree is a few pixels, and there are too many of them for anything but the simplest shape.
  const leafy = treeInstances.filter((_, i) => !city.trees[i].palm);
  const palms = treeInstances.filter((_, i) => city.trees[i].palm);
  const trees = [
    new Chunks(leafy, treeGeometry(), shaded, { size: 500, far: TREE_DETAIL, shadowRange: TREE_DETAIL }),
    new Chunks(leafy, bushGeometry(), matte, { size: 500, near: TREE_DETAIL, far: 5200, shadowRange: 0 }),
    new Chunks(palms, palmGeometry(), shaded, { size: 1300, far: 4000, shadowRange: 1300 }),
  ];
  const details = [
    new Chunks(parts.balconies, box, flat, { size: 700, far: 2600, shadowRange: 900 }),
    new Chunks(parts.rooftops, box, flat, { size: 700, far: 2600, shadowRange: 900 }),
    new Chunks(parts.heaters, heaterGeometry(), shaded, { size: 500, far: 1000, shadowRange: 350 }),
  ];
  const always = [
    new Chunks(parts.boxes, box, flat, { size: 1300 }),
    new Chunks(parts.rounds, cylinder, round, { size: 4000 }),
    new Chunks(parts.prisms, prism, flat, { size: 4000 }),
    new Chunks(parts.gables, gableGeometry(), matte, { size: 1300, far: 26_000 }),
    new Chunks(parts.domes, dome, matte, { size: 4000, far: 12_000 }),
  ];
  const all = [...always, ...details, ...trees];
  const group = new Group();
  group.add(...all.map((c) => c.group));
  return {
    group,
    beacons: parts.beacons,
    update(camera, distance, graphics) {
      heightScale.value = 1 - Math.min(1, Math.max(0, (distance - 34_000) / 26_000));
      group.visible = heightScale.value > 0;
      if (!group.visible) return;
      for (const c of trees) c.enabled = graphics.trees;
      for (const c of details) c.enabled = graphics.buildingDetails;
      for (const c of all) c.update(camera);
    },
  };
}
