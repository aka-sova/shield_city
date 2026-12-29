import {
  BoxGeometry,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  Quaternion,
  Sphere,
  Vector3,
  type Camera,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Building, City } from '../sim/city';
import { curvatureDrop } from './atmosphere';

const CHUNK = 1300;
const UP = new Vector3(0, 1, 0);

interface Instance {
  x: number;
  y: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  angle: number;
  color: Color;
  /** Window columns width in metres (0 for none), floor height, glassiness, random. */
  style?: [number, number, number, number];
}

/** Splits instances into square chunks, so that whole parts of the city can be skipped. */
function createChunks(
  instances: Instance[],
  geometry: BufferGeometry,
  material: Material,
  castShadow: boolean,
): InstancedMesh[] {
  const chunks = new Map<string, Instance[]>();
  for (const instance of instances) {
    const key = `${Math.floor(instance.x / CHUNK)},${Math.floor(instance.z / CHUNK)}`;
    const chunk = chunks.get(key);
    if (chunk) chunk.push(instance);
    else chunks.set(key, [instance]);
  }
  const matrix = new Matrix4();
  const rotation = new Quaternion();
  const position = new Vector3();
  const scale = new Vector3();
  return [...chunks.values()].map((chunk) => {
    const own = new BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) own.setAttribute(name, attribute);
    own.setIndex(geometry.index);
    if (chunk[0].style) {
      own.setAttribute('aStyle', new InstancedBufferAttribute(new Float32Array(chunk.flatMap((i) => i.style!)), 4));
    }
    const mesh = new InstancedMesh(own, material, chunk.length);
    chunk.forEach((b, i) => {
      rotation.setFromAxisAngle(UP, b.angle);
      matrix.compose(position.set(b.x, b.y, b.z), rotation, scale.set(b.width, b.height, b.depth));
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, b.color);
    });
    mesh.computeBoundingSphere();
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.userData.sphere = mesh.boundingSphere!.clone();
    return mesh;
  });
}

const WALLS = [0xe8e0d0, 0xddd0b8, 0xf0ebe0, 0xd2c4ac, 0xcfc9bf, 0xe3d3bd, 0xc9b79c].map((c) => new Color(c));
const GLASS = [0xa9b8c4, 0xc4ccd0, 0x8fa3b3, 0xd6d4cc, 0x9aa7a8].map((c) => new Color(c));
const SHEDS = [0xb9bcbb, 0xa3adb3, 0xc7bfae, 0x9d8f84].map((c) => new Color(c));
const TILES = [0xa8573a, 0xb5694a, 0x96503a, 0xb87a56, 0x8c5a48].map((c) => new Color(c));
const pick = (palette: Color[], t: number) => palette[Math.floor(t * palette.length) % palette.length];

function buildingInstances(buildings: Building[]) {
  const boxes: Instance[] = [];
  const roofs: Instance[] = [];
  for (const b of buildings) {
    const r = (b.tint * 97.31) % 1;
    const palette = { tower: GLASS, apartment: WALLS, house: WALLS, industrial: SHEDS }[b.kind];
    const color = pick(palette, b.tint).clone().multiplyScalar(0.9 + 0.16 * r);
    const style: Instance['style'] =
      b.kind === 'tower'
        ? [r < 0.5 ? 1.6 : 3.1, 3.4, 0.45 + 0.5 * ((r * 7.7) % 1), b.tint]
        : b.kind === 'apartment'
          ? [r < 0.4 ? 3.3 : 4.2, 3.2, 0.36, b.tint]
          : b.kind === 'house'
            ? [3.4, 3.1, 0.24, b.tint]
            : [9, 40, 0.1, b.tint];
    boxes.push({ ...b, color, style });

    const cos = Math.cos(b.angle);
    const sin = Math.sin(b.angle);
    const onRoof = (along: number, across: number, width: number, depth: number, height: number) =>
      boxes.push({
        x: b.x + along * cos + across * sin,
        y: b.y + b.height,
        z: b.z - along * sin + across * cos,
        width,
        depth,
        height,
        angle: b.angle,
        color: color.clone().multiplyScalar(0.92),
        style: [0, 1, 0, r],
      });
    if (b.kind === 'house') {
      const roof = { ...b, y: b.y + b.height, height: 2.4, width: b.width * 1.08, depth: b.depth * 1.12 };
      roofs.push({ ...roof, color: pick(TILES, r).clone().multiplyScalar(0.85 + 0.3 * b.tint) });
    } else if (b.kind === 'tower') {
      onRoof(0, 0, b.width * 0.62, b.depth * 0.62, 5 + r * 9);
      if (b.height > 170) onRoof(0, 0, 1.4, 1.4, 38);
    } else if (b.kind === 'apartment') {
      onRoof((r - 0.5) * b.width * 0.5, (b.tint - 0.5) * b.depth * 0.4, 5.2, 4.2, 2.8);
    }
  }
  return { boxes, roofs };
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

/** Scale of building heights: they sink into the ground where they would be smaller than a pixel. */
const heightScale = { value: 1 };

function facadeMaterial(): MeshLambertMaterial {
  const material = new MeshLambertMaterial();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uHeightScale = heightScale;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        attribute vec4 aStyle;
        uniform float uHeightScale;
        varying vec4 vStyle;
        varying vec3 vMetres;
        varying vec3 vFace;
        varying float vTop;`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 dimensions = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vMetres = position * dimensions;
          vTop = dimensions.y;
        #endif
        vFace = normal;
        vStyle = aStyle;
        transformed.y *= uHeightScale;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec4 vStyle;
        varying vec3 vMetres;
        varying vec3 vFace;
        varying float vTop;
        float hash21(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        if (vFace.y > 0.5) {
          diffuseColor.rgb *= mix(vec3(0.74, 0.73, 0.70), vec3(0.95), fract(vStyle.w * 7.0));
        } else {
          if (vStyle.x > 0.0) {
            float u = abs(vFace.x) > 0.5 ? vMetres.z : vMetres.x;
            vec2 cell = vec2(u / vStyle.x + 0.5, vMetres.y / vStyle.y);
            vec2 pixel = fwidth(cell) + 1e-4;
            vec2 f = abs(fract(cell) - 0.5);
            // Half-size of the glass within its cell; taller for glass towers.
            vec2 open = mix(vec2(0.24, 0.21), vec2(0.44, 0.38), smoothstep(0.3, 0.9, vStyle.z));
            vec2 inside = 1.0 - smoothstep(open - pixel * 0.5, open + pixel * 0.5, f);
            float window = inside.x * inside.y;
            float average = 4.0 * open.x * open.y;
            window = mix(window, average, smoothstep(0.35, 0.9, max(pixel.x, pixel.y)));
            window *= step(vMetres.y, vTop - 0.6);
            float shade = hash21(floor(cell) + vStyle.w * 71.0);
            shade = mix(shade, 0.5, smoothstep(0.35, 0.9, max(pixel.x, pixel.y)));
            vec3 glass = mix(vec3(0.05, 0.07, 0.09), vec3(0.25, 0.31, 0.37), shade * 0.55 + 0.45 * vStyle.z);
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, window);
          }
          // Cheap ambient occlusion where walls meet the ground.
          diffuseColor.rgb *= mix(0.62, 1.0, smoothstep(0.0, 14.0, vMetres.y));
        }`,
      );
  };
  return material;
}

export interface CityView {
  group: Group;
  update(camera: Camera, distance: number): void;
}

const TREE_RANGE = 5500;
const TREE_COLORS = [0x6b8a42, 0x7a984c, 0x5a7d46, 0x8c9a58].map((c) => new Color(c));

export function createCityView(city: City): CityView {
  const { boxes, roofs } = buildingInstances(city.buildings);
  const box = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const walls = createChunks(boxes, box, facadeMaterial(), true);
  const gables = createChunks(roofs, gableGeometry(), new MeshLambertMaterial(), true);

  const crown = new IcosahedronGeometry(0.44, 0).translate(0, 0.62, 0);
  const trunk = new CylinderGeometry(0.05, 0.07, 0.35, 5, 1, true).translate(0, 0.17, 0).toNonIndexed();
  for (const [part, tint] of [[crown, 1], [trunk, 0.45]] as const) {
    part.deleteAttribute('uv');
    const n = part.getAttribute('position').count;
    part.setAttribute('color', new Float32BufferAttribute(new Array(n * 3).fill(tint), 3));
  }
  const treeInstances = city.trees.map((t, i) => {
    const r = (i * 0.61803) % 1;
    const width = t.size * (0.85 + 0.35 * r);
    return { ...t, width, depth: width, height: t.size, angle: r * 6.3, color: pick(TREE_COLORS, r) };
  });
  const trees = createChunks(
    treeInstances,
    mergeGeometries([crown, trunk]),
    new MeshLambertMaterial({ vertexColors: true }),
    true,
  );

  const group = new Group();
  const all = [...walls, ...gables, ...trees];
  group.add(...all);
  const treeSet = new Set(trees);
  const gableSet = new Set(gables);
  return {
    group,
    update(camera, distance) {
      heightScale.value = 1 - Math.min(1, Math.max(0, (distance - 34_000) / 26_000));
      group.visible = heightScale.value > 0;
      for (const mesh of all) {
        const base = mesh.userData.sphere as Sphere;
        const away = Math.hypot(base.center.x - camera.position.x, base.center.z - camera.position.z);
        const direct = Math.hypot(away, base.center.y - camera.position.y);
        const isTree = treeSet.has(mesh);
        if (isTree) mesh.castShadow = distance < 2500 && direct < 1600;
        mesh.visible = isTree
          ? direct < TREE_RANGE
          : !gableSet.has(mesh) || direct < 26_000;
        // Culling must use the place where the chunk is drawn, on the curved ground.
        mesh.boundingSphere!.center.y = base.center.y - curvatureDrop(away) / 2;
        mesh.boundingSphere!.radius = base.radius + curvatureDrop(away + CHUNK) / 2;
      }
    },
  };
}
