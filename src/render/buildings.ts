import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  SphereGeometry,
  Matrix4,
  type Camera,
  type InstancedMesh,
  type Texture,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Building, City, Tree } from '../sim/city';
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
  const curves: Instance[] = [];
  const prisms: Instance[] = [];
  const gables: Instance[] = [];
  const balconies: Instance[] = [];
  /** Rooms on top of apartment buildings. */
  const rooftops: Instance[] = [];
  const heaters: Instance[] = [];
  const domes: Instance[] = [];
  const beacons: Light[] = [];

  buildings.forEach((b, owner) => {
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
      owner,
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
        const facade = (base = 0): Instance['style'] => [style, b.tint, light, base];
        const form = random(b, 6);
        let balconyShift = (random(b, 3) - 0.5) * 0.3 * b.width;
        let roofX = 1;
        if (form < 0.09 && b.width > b.depth * 0.95) {
          // One rounded end, typical of the White City.
          const end = b.depth * 0.98;
          const round: Instance['style'] = [FACADE.ribbon, b.tint, light, 0];
          boxes.push(part(-end / 4, 0, 0, [b.width - end / 2, b.height, b.depth], wall, round));
          curves.push(part((b.width - end) / 2, 0, 0, [end, b.height, end], wall, round));
          balconyShift = -b.width * 0.2;
          roofX = 0.5;
        } else if (form < 0.3 && b.height > 9) {
          // L-shaped, with a lower wing.
          const wing = b.height - 3.2 * (random(b, 7) < 0.5 ? 1 : 0);
          boxes.push(
            part(-b.width * 0.225, 0, 0, [b.width * 0.55, b.height, b.depth], wall, facade()),
            part(b.width * 0.275, (r - 0.5) * b.depth * 0.4, 0, [b.width * 0.45, wing, b.depth * 0.6], wall, facade()),
          );
          balconyShift = -b.width * 0.22;
          roofX = 0.4;
        } else if (form < 0.5 && b.height > 12) {
          // The top floor stands back behind a terrace.
          const top = 3.2;
          boxes.push(
            part(0, 0, 0, [b.width, b.height - top, b.depth], wall, facade()),
            part(0, 0, b.height - top, [b.width * 0.74, top, b.depth * 0.7], wall, [FACADE.ribbon, b.tint, light, 6.4]),
          );
          roofX = 0.5;
        } else {
          boxes.push(part(0, 0, 0, [b.width, b.height, b.depth], wall, facade()));
        }
        rooftops.push(
          part((r - 0.5) * b.width * 0.5 * roofX - (1 - roofX) * b.width * 0.12, (b.tint - 0.5) * b.depth * 0.3, b.height, [4.6, 2.6, 3.8], wall, plain()),
        );
        const side = random(b, 2) < 0.5 ? 1 : -1;
        const shift = balconyShift;
        const band: Instance['style'] = [FACADE.ribbon, b.tint, light, 3.4];
        if (b.height > 6) {
          const depth = 2.6;
          const height = b.height - (form >= 0.3 && form < 0.5 && b.height > 12 ? 7.4 : 4.2);
          balconies.push(part(shift, (side * b.depth) / 2, 3.4, [b.width * 0.42, height, depth], wall, band));
          if (r > 0.55 && form >= 0.3) balconies.push(part(-shift, (-side * b.depth) / 2, 3.4, [b.width * 0.3, height, depth], wall, band));
        }
        // Solar water heaters stand on almost every roof.
        const count = 1 + Math.floor(random(b, 4) * 3.99);
        for (let i = 0; i < count; i++) {
          const along = (((i + 0.7) / (count + 0.4)) - 0.5) * b.width * 0.85 * roofX - (1 - roofX) * b.width * 0.2;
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
  });
  return { boxes, rounds, curves, prisms, gables, balconies, rooftops, heaters, domes, beacons };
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

/**
 * A leafy crown of several uneven balls. Its normals point away from the middle of
 * the crown, so the light falls softly over it, and lower leaves are darker.
 */
function leafyGeometry(): BufferGeometry {
  const crown = (x: number, y: number, z: number, radius: number, seed: number): BufferGeometry => {
    const ball = new IcosahedronGeometry(radius, 1);
    const p = ball.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const [px, py, pz] = [p.getX(i), p.getY(i), p.getZ(i)];
      const bump = 1 + 0.17 * Math.sin(px * 23 + seed) * Math.sin(py * 19 + seed * 2) + 0.12 * Math.sin(pz * 27 + seed * 3);
      p.setXYZ(i, px * bump + x, py * bump * 0.86 + y, pz * bump + z);
    }
    return ball;
  };
  const balls = [
    crown(0, 0.7, 0, 0.27, 1),
    crown(0.2, 0.58, 0.08, 0.22, 2),
    crown(-0.17, 0.6, 0.13, 0.22, 3),
    crown(-0.03, 0.56, -0.2, 0.22, 4),
  ];
  const geometry = shadedShape([
    ...balls.map((b): [BufferGeometry, number, number, number] => [b, 1, 1, 1]),
    [new CylinderGeometry(0.022, 0.04, 0.5, 6, 1, true).translate(0, 0.25, 0), 0.62, 0.45, 0.36],
  ]);
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const color = geometry.getAttribute('color');
  const leaves = position.count - 36;
  for (let i = 0; i < leaves; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i) - 0.5, position.getZ(i)];
    const length = Math.hypot(x, y, z);
    normal.setXYZ(i, x / length, y / length, z / length);
    const shade = 0.62 + 0.62 * Math.min(1, Math.max(0, (y + 0.12) / 0.5));
    color.setXYZ(i, shade, shade, shade * 0.9);
  }
  return geometry;
}

/** Hides trees nearer or farther than a distance, tree by tree, and moves crowns in the wind. */
const treeMaterial = (key: string, range: string, noise: Texture, isLeafy: boolean) =>
  worldMaterial(key, { vertexColors: true }, {
    uniforms: { uNoise: { value: noise } },
    vertexHead: 'uniform vec3 uEye;\nuniform float uTime, uWet;\nvarying vec3 vLeaf;',
    vertexMain: /* glsl */ `
      vec3 root = instanceMatrix[3].xyz;
      float away = distance(root, uEye);
      transformed *= ${range};
      vLeaf = position * vec3(1.0, 1.3, 1.0) + fract(root * 0.137);
      float bend = position.y * position.y * (0.018 + 0.03 * uWet);
      transformed.x += bend * (sin(uTime * 1.3 + root.x * 0.11 + root.z * 0.07) + 0.4 * sin(uTime * 3.1 + root.z * 0.5 + position.x * 7.0));
      transformed.z += bend * 0.6 * sin(uTime * 1.7 + root.x * 0.3 + position.z * 5.0);`,
    fragmentHead: 'uniform sampler2D uNoise;\nvarying vec3 vLeaf;',
    color: isLeafy
      ? /* glsl */ `
      // Clumps of leaves in light and shade.
      float leafA = texture2D(uNoise, vLeaf.xy * 1.9 + vLeaf.z * 0.7).b;
      float leafB = texture2D(uNoise, vLeaf.zy * 5.3 + vLeaf.x * 1.1).b;
      diffuseColor.rgb *= 0.30 + 0.62 * smoothstep(0.30, 0.66, leafA) + 0.75 * leafB;`
      : '',
    emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.14 * uNight;',
  });

const treeGeometry = () =>
  shadedShape([
    [new IcosahedronGeometry(0.44, 0).translate(0, 0.62, 0), 1, 1, 1],
    [new CylinderGeometry(0.05, 0.07, 0.35, 5, 1, true).translate(0, 0.17, 0), 0.55, 0.42, 0.34],
  ]);

/** Distances from which trees are drawn in a simpler shape, and in the simplest one. */
const LEAFY = 260;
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
  /** A drooping leaf made of three pieces, visible from both sides. */
  const frond = (turn: number, lift: number): BufferGeometry => {
    const points = [[0, 0, 0.012], [0.16, 0.07 + lift, 0.05], [0.32, 0.03 + lift, 0.045], [0.43, -0.1 + lift, 0.006]];
    const position: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const [x0, y0, w0] = points[i - 1];
      const [x1, y1, w1] = points[i];
      for (const side of [1, -1]) {
        const [a, b] = [w0 * side, w1 * side];
        const drop = 0.03;
        position.push(x0, y0, 0, x0, y0 - drop, a, x1, y1, 0, x1, y1, 0, x0, y0 - drop, a, x1, y1 - drop, b);
        position.push(x0, y0, 0, x1, y1, 0, x0, y0 - drop, a, x1, y1, 0, x1, y1 - drop, b, x0, y0 - drop, a);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    geometry.computeVertexNormals();
    return geometry.rotateY(turn).translate(0, 0.93, 0);
  };
  const fronds = Array.from({ length: 11 }, (_, i) => frond((i * Math.PI * 2) / 11, i % 2 ? 0.05 : -0.02));
  return shadedShape([
    [new CylinderGeometry(0.018, 0.03, 0.94, 6, 1, true).translate(0, 0.47, 0), 1.3, 0.95, 0.75],
    ...fronds.map((f): [BufferGeometry, number, number, number] => [f, 1, 1.05, 0.85]),
  ]);
}

export interface CityView {
  group: Group;
  beacons: Light[];
  update(camera: Camera, distance: number, graphics: GraphicsSettings): void;
  /** Soot on a building; `damage` is its total damage so far, or 0 to clean it again. */
  blacken(index: number, building: Building, damage: number): void;
  /** Leaves only a share of a building's height. */
  lower(index: number, building: Building, share: number): void;
  removeTree(index: number, tree: Tree): void;
}

export function createCityView(city: City, noise: Texture): CityView {
  const parts = describe(city.buildings);
  const flat = facadeMaterial('flat', noise);
  const round = facadeMaterial('round', noise);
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
  const curve = new CylinderGeometry(0.5, 0.5, 1, 14).translate(0, 0.5, 0);
  const cylinder = new CylinderGeometry(0.5, 0.5, 1, 24).translate(0, 0.5, 0);
  const prism = new CylinderGeometry(0.577, 0.577, 1, 3).toNonIndexed().translate(0, 0.5, 0);
  prism.computeVertexNormals();
  const dome = new SphereGeometry(0.5, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 2, 1);

  const treeInstances = city.trees.map((t, i) => {
    const r = (i * 0.61803) % 1;
    const width = t.palm ? t.size : t.size * (0.85 + 0.35 * r);
    return { ...t, width, depth: width, height: t.size, angle: r * 6.3, color: pick(LEAVES, r), owner: i };
  });
  // From afar a tree is a few pixels, and there are too many of them for anything but the simplest shape.
  const leafy = treeInstances.filter((_, i) => !city.trees[i].palm);
  const palms = treeInstances.filter((_, i) => city.trees[i].palm);
  const trees = [
    new Chunks(leafy, leafyGeometry(), treeMaterial('tree-near', `step(away, ${LEAFY.toFixed(1)})`, noise, true), {
      size: 250,
      far: LEAFY + 180,
      shadowRange: 0,
    }),
    new Chunks(leafy, treeGeometry(), treeMaterial('tree-middle', `step(${LEAFY.toFixed(1)}, away)`, noise, false), {
      size: 500,
      far: TREE_DETAIL,
      shadowRange: TREE_DETAIL,
    }),
    new Chunks(leafy, bushGeometry(), matte, { size: 500, near: TREE_DETAIL, far: 5200, shadowRange: 0 }),
    new Chunks(palms, palmGeometry(), treeMaterial('palm', '1.0', noise, false), { size: 1300, far: 4000, shadowRange: 1300 }),
  ];
  const details = [
    new Chunks(parts.balconies, box, flat, { size: 700, far: 2600, shadowRange: 900 }),
    new Chunks(parts.rooftops, box, flat, { size: 700, far: 2600, shadowRange: 900 }),
    new Chunks(parts.heaters, heaterGeometry(), shaded, { size: 500, far: 1000, shadowRange: 350 }),
  ];
  const always = [
    new Chunks(parts.boxes, box, flat, { size: 1300 }),
    new Chunks(parts.rounds, cylinder, round, { size: 4000 }),
    new Chunks(parts.curves, curve, round, { size: 1300 }),
    new Chunks(parts.prisms, prism, flat, { size: 4000 }),
    new Chunks(parts.gables, gableGeometry(), matte, { size: 1300, far: 26_000 }),
    new Chunks(parts.domes, dome, matte, { size: 4000, far: 12_000 }),
  ];
  const all = [...always, ...details, ...trees];
  const matrix = new Matrix4();
  const nothing = new Matrix4().makeScale(0, 0, 0);
  /** How much light the soot leaves on a building, and which lamps failed in it. */
  const soot = new Map<number, number>();
  const lamps = new Map<string, number>();
  const lowered = new Map<number, number>();
  const forBuilding = (index: number, b: Building, apply: (mesh: InstancedMesh, i: number) => void) => {
    const reach = Math.hypot(b.width, b.depth) / 2 + 4;
    for (const c of [...always, ...details]) c.change(index, b.x, b.z, reach, apply);
  };
  const group = new Group();
  group.add(...all.map((c) => c.group));
  return {
    group,
    beacons: parts.beacons,
    blacken(index, b, damage) {
      const light = 1 - 0.8 * damage;
      const change = light / (soot.get(index) ?? 1);
      soot.set(index, light);
      forBuilding(index, b, (mesh, i) => {
        for (let k = 0; k < 3; k++) mesh.instanceColor!.array[i * 3 + k] *= change;
        mesh.instanceColor!.needsUpdate = true;
        const style = mesh.geometry.getAttribute('aStyle');
        // The power fails in badly damaged buildings.
        if (!style) return;
        const key = `${mesh.id},${i}`;
        const isDark = lamps.has(key);
        if (damage > 0.25 && !isDark) {
          lamps.set(key, style.getZ(i));
          style.setZ(i, 0);
        } else if (damage === 0 && isDark) {
          style.setZ(i, lamps.get(key)!);
          lamps.delete(key);
        } else return;
        style.needsUpdate = true;
      });
    },
    lower(index, b, share) {
      const factor = share / (lowered.get(index) ?? 1);
      lowered.set(index, share);
      forBuilding(index, b, (mesh, i) => {
        mesh.getMatrixAt(i, matrix);
        matrix.elements[5] *= factor;
        matrix.elements[13] = b.y + (matrix.elements[13] - b.y) * factor;
        mesh.setMatrixAt(i, matrix);
        mesh.instanceMatrix.needsUpdate = true;
      });
    },
    removeTree(index, { x, z }) {
      for (const c of trees) {
        c.change(index, x, z, 1, (mesh, i) => {
          mesh.setMatrixAt(i, nothing);
          mesh.instanceMatrix.needsUpdate = true;
        });
      }
    },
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
