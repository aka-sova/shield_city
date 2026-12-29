import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshLambertMaterial, type Texture } from 'three';
import type { City, District } from '../sim/city';
import { hash2 } from '../sim/noise';
import { alongEdge, ROAD, type RoadNetwork } from '../sim/roads';
import type { Terrain } from '../sim/terrain';

/** Both lie on the ground, in front of the terrain but behind anything standing on them. */
const LAID_ON_GROUND = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 };

export function createRoadMesh(roads: RoadNetwork, terrain: Terrain): Mesh {
  const position: number[] = [];
  const road: number[] = [];
  const index: number[] = [];
  // Where painted lines stop for a junction. Points along an open road are not junctions.
  const setback = roads.nodes.map((n) => {
    const [first, second] = n.edges.map((e) => roads.edges[e]);
    if (n.edges.length === 2 && first.axis === second.axis) return -20;
    return Math.max(...n.edges.map((e) => ROAD[roads.edges[e].kind].width / 2));
  });
  for (const edge of roads.edges) {
    const a = roads.nodes[edge.a];
    const b = roads.nodes[edge.b];
    const half = ROAD[edge.kind].width / 2;
    const dx = (b.x - a.x) / edge.length;
    const dz = (b.z - a.z) / edge.length;
    // Highways cross open country and must follow the slopes; other roads are on flat land.
    const pieces = edge.kind === 'highway' ? Math.ceil(edge.length / 25) : 1;
    // Roads reach half a width past each junction so that corners are filled.
    const overlap = half / edge.length;
    for (let p = 0; p <= pieces; p++) {
      const t = -overlap + (p / pieces) * (1 + 2 * overlap);
      const [x, z] = alongEdge(roads, edge, t);
      for (const side of [-half, half]) {
        const px = x - dz * side;
        const pz = z + dx * side;
        position.push(px, terrain.heightAt(px, pz) + 0.05, pz);
        const along = t * edge.length;
        road.push(side, along - setback[edge.a], edge.length - along - setback[edge.b], half);
      }
      if (p === pieces) continue;
      const i = position.length / 3 - 2;
      index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('aRoad', new Float32BufferAttribute(road, 4));
  geometry.setIndex(index);

  const material = new MeshLambertMaterial({ color: 0x6b6a66, ...LAID_ON_GROUND });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aRoad;\nvarying vec4 vRoad;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = aRoad;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec4 vRoad;
        // A painted line, blurred to its average brightness when thinner than a pixel.
        float line(float at, float center, float width, float pixel) {
          float w = max(width, pixel);
          return (1.0 - smoothstep(w * 0.5 - pixel * 0.5, w * 0.5 + pixel * 0.5, abs(at - center))) * width / w;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float across = abs(vRoad.x);
        float px = fwidth(vRoad.x) + 1e-4;
        float half_ = vRoad.w;
        float toJunction = min(vRoad.y, vRoad.z);
        float dash = smoothstep(0.42, 0.46, abs(fract(vRoad.y / 9.0) - 0.5) * 2.0);
        dash = mix(dash, 0.55, smoothstep(2.0, 7.0, fwidth(vRoad.y)));
        float paint;
        if (half_ < 5.0) {
          paint = line(across, 0.0, 0.16, px) * dash;
        } else if (half_ < 10.0) {
          paint = line(across, 0.22, 0.14, px) + line(across, 4.2, 0.15, px) * dash;
        } else {
          paint = line(across, 1.2, 0.2, px) + line(across, 5.8, 0.18, px) * dash + line(across, 10.6, 0.2, px);
          float median = 1.0 - smoothstep(0.7, 0.8 + px, across);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.36), median * step(4.0, toJunction));
        }
        paint *= step(4.5, toJunction);
        // Zebra crossings on the wider roads.
        if (half_ > 5.0 && toJunction > 0.8 && toJunction < 3.8) {
          paint = mix(step(0.5, fract(across / 1.3)), 0.5, smoothstep(0.4, 1.3, px));
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72), clamp(paint, 0.0, 1.0) * 0.8);`,
      );
  };
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

const PAVEMENT = new Color(0x9d9a92);
const YARD: Record<District, number> = {
  downtown: 0x98958c,
  midrise: 0x8b8c6c,
  suburb: 0x7c8354,
  industry: 0x8b8880,
  park: 0x5f7a3a,
};

/** City blocks: a pavement around the edge and a yard inside. */
export function createBlockMesh(city: City, noise: Texture): Mesh {
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  const c = new Color();
  city.blocks.forEach((block, n) => {
    const first = position.length / 3;
    const cx = block.corners.reduce((s, p) => s + p[0], 0) / 4;
    const cz = block.corners.reduce((s, p) => s + p[1], 0) / 4;
    const push = (x: number, z: number, tint: Color) => {
      position.push(x, block.y + 0.16, z);
      color.push(tint.r, tint.g, tint.b);
    };
    const isPark = block.district === 'park';
    c.set(YARD[block.district]).multiplyScalar(isPark ? 1 : 0.8 + 0.4 * hash2(n, 0, 91));
    const edge = isPark ? c : PAVEMENT;
    for (const [x, z] of block.corners) push(x, z, edge);
    // Pavement and yard have separate vertices along their border, so the edge is crisp.
    for (const tint of [edge, c]) {
      for (const [x, z] of block.corners) {
        const shrink = 1 - 4.2 / Math.hypot(x - cx, z - cz);
        push(cx + (x - cx) * shrink, cz + (z - cz) * shrink, tint);
      }
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      index.push(first + i, first + 4 + i, first + j, first + j, first + 4 + i, first + 4 + j);
    }
    index.push(first + 8, first + 11, first + 9, first + 9, first + 11, first + 10);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  geometry.setAttribute('color', new Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  const material = new MeshLambertMaterial({ vertexColors: true, ...LAID_ON_GROUND });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNoise = { value: noise };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise;\nvarying vec2 vGround;')
      .replace(
        '#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.rgb *= 0.78 + 0.45 * texture2D(uNoise, vGround / 83.0).b;',
      );
  };
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
