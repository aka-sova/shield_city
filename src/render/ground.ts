import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Mesh,
  MeshLambertMaterial,
  ShaderMaterial,
  type Texture,
} from 'three';
import { clamp, fbm, smoothstep } from '../sim/noise';
import { settlementFraction, type Terrain } from '../sim/terrain';
import { SETTLEMENTS } from '../sim/world';
import { SUN_DIRECTION } from './atmosphere';

const SAND = new Color(0xc9b48a);
const GRASS = new Color(0x74803f);
const SCRUB = new Color(0x9c8f5c);
const FOREST = new Color(0x3f5a30);
const ROCK = new Color(0x84786a);
const SNOW = new Color(0xe9edf0);
const URBAN = new Color(0x908b7c);
const SEABED = new Color(0x6d7a68);

function gridGeometry(terrain: Terrain, height: (i: number) => number, keep?: (i: number) => boolean) {
  const { size, lines } = terrain;
  const position = new Float32Array(size * size * 3);
  const index: number[] = [];
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const i = row * size + col;
      position[i * 3] = lines[col];
      position[i * 3 + 1] = height(i);
      position[i * 3 + 2] = lines[row];
      if (row + 1 === size || col + 1 === size) continue;
      if (keep && ![i, i + 1, i + size, i + size + 1].some(keep)) continue;
      // Same diagonal as Terrain.heightAt.
      index.push(i, i + size, i + 1, i + 1, i + size, i + size + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}

export function createTerrainMesh(terrain: Terrain, noise: Texture): Mesh {
  const { size, heights, lines } = terrain;
  const geometry = gridGeometry(terrain, (i) => heights[i]);
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal');
  const colors = new Float32Array(size * size * 3);
  const farmland = new Float32Array(size * size);
  const c = new Color();
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      const i = row * size + col;
      const x = lines[col];
      const z = lines[row];
      const h = heights[i];
      const steep = 1 - normals.getY(i);
      const wet = fbm(x / 7000, z / 7000, 81, 4);
      if (h < 0) {
        c.copy(SAND).lerp(SEABED, smoothstep(0, -8, h));
      } else {
        c.copy(SCRUB).lerp(GRASS, smoothstep(0.36, 0.56, wet));
        c.lerp(FOREST, smoothstep(0.54, 0.7, wet + h / 3500) * 0.9);
        c.lerp(ROCK, clamp(smoothstep(0.05, 0.2, steep) + smoothstep(900, 1500, h) * 0.8, 0, 1));
        c.lerp(SNOW, smoothstep(1900, 2400, h + (wet - 0.5) * 500));
        c.lerp(SAND, 1 - smoothstep(1.5, 4.4, h));
      }
      let urban = 0;
      for (const s of SETTLEMENTS) {
        if (Math.hypot(x - s.x, z - s.z) > s.radius * 2) continue;
        urban = Math.max(urban, 1 - smoothstep(0.98, 1.1, settlementFraction(s, x, z)));
      }
      if (h > 3) c.lerp(URBAN, urban);
      c.toArray(colors, i * 3);
      const lowland = h > 4.5 ? (1 - smoothstep(150, 330, h)) * (1 - smoothstep(0.004, 0.03, steep)) : 0;
      farmland[i] = lowland * (1 - urban) * smoothstep(0.3, 0.45, fbm(x / 5200, z / 5200, 82, 3));
    }
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setAttribute('aFarmland', new BufferAttribute(farmland, 1));

  const material = new MeshLambertMaterial({
    vertexColors: true,
    // Pushed back a little, so roads and blocks lying on the ground never flicker.
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 4,
  });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uNoise = { value: noise };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFarmland;\nvarying float vFarmland;\nvarying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFarmland = aFarmland;\nvGround = position.xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform sampler2D uNoise;
        varying float vFarmland;
        varying vec2 vGround;
        float hash21(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        // Patchwork of fields; every 1.7 km the pattern gets a new direction.
        vec2 region = floor(vGround / 1700.0);
        float turn = hash21(region) * 1.4;
        vec2 field = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * vGround / vec2(430.0, 250.0);
        vec2 plot = floor(field);
        float crop = hash21(plot + region * 13.0);
        vec3 cropColor = crop < 0.3 ? vec3(0.40, 0.34, 0.15) : crop < 0.55 ? vec3(0.16, 0.24, 0.07)
          : crop < 0.8 ? vec3(0.25, 0.27, 0.10) : vec3(0.33, 0.24, 0.14);
        vec2 border = min(fract(field), 1.0 - fract(field)) * vec2(430.0, 250.0);
        float hedge = 1.0 - smoothstep(3.0, 6.0, min(border.x, border.y));
        cropColor = mix(cropColor, vec3(0.09, 0.13, 0.05), hedge * 0.7);
        float blurred = smoothstep(25.0, 170.0, length(fwidth(vGround)));
        cropColor = mix(cropColor, vec3(0.27, 0.27, 0.11), blurred);
        diffuseColor.rgb = mix(diffuseColor.rgb, cropColor, vFarmland * 0.7);
        // Broad patches of drier and greener land, visible from space.
        float climate = texture2D(uNoise, vGround / 170000.0).b * 0.55 + texture2D(uNoise, vGround.yx / 43000.0).b * 0.45;
        diffuseColor.rgb *= mix(vec3(0.62, 0.80, 0.62), vec3(1.34, 1.16, 0.92), smoothstep(0.36, 0.60, climate));
        // Small patterns fade out before their repetition becomes visible.
        float grain = mix(texture2D(uNoise, vGround / 37.0).b * 0.4 + texture2D(uNoise, vGround / 610.0).b * 0.8, 0.59, blurred)
          + texture2D(uNoise, vGround / 19000.0).b * 0.8;
        diffuseColor.rgb *= 0.35 + grain * 0.66;`,
      );
  };
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

export interface Water {
  mesh: Mesh;
  update(time: number): void;
}

export function createWater(terrain: Terrain, noise: Texture): Water {
  const geometry = gridGeometry(terrain, () => 0, (i) => terrain.heights[i] < 0.3);
  geometry.setAttribute('aDepth', new Float32BufferAttribute(terrain.heights.map((h) => -h), 1));
  const material = new ShaderMaterial({
    defines: { USE_FOG: '' },
    uniforms: { uNoise: { value: noise }, uSun: { value: SUN_DIRECTION }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      attribute float aDepth;
      varying float vDepth;
      varying vec2 vGround;
      varying vec3 vFromCamera;
      void main() {
        vec3 transformed = position;
        vDepth = aDepth;
        vGround = position.xz;
        #include <project_vertex>
        #include <fog_vertex>
        vFromCamera = mvPosition.xyz * mat3(viewMatrix);
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform sampler2D uNoise;
      uniform vec3 uSun;
      uniform float uTime;
      varying float vDepth;
      varying vec2 vGround;
      varying vec3 vFromCamera;
      void main() {
        // The sheet of water continues below the beach; the shoreline is where the depth is zero.
        if (vDepth < -0.05) discard;
        vec4 fine = texture2D(uNoise, vGround / 90.0 + uTime * vec2(0.013, 0.006));
        vec4 broad = texture2D(uNoise, vGround / 730.0 - uTime * vec2(0.003, 0.004));
        vec4 swell = texture2D(uNoise, vGround / 9000.0 + uTime * 0.0004);
        vec2 slope = (fine.rg - 0.5) * 0.16 + (broad.rg - 0.5) * 0.14 + (swell.rg - 0.5) * 0.05;
        vec3 normal = normalize(vec3(vFromCamera.x / PLANET_RADIUS - slope.x, 1.0, vFromCamera.z / PLANET_RADIUS - slope.y));
        vec3 view = -normalize(vFromCamera);
        float deep = 1.0 - exp(-max(vDepth, 0.0) / 7.0);
        vec3 color = mix(vec3(0.10, 0.34, 0.36), vec3(0.008, 0.055, 0.125), deep);
        color *= 0.85 + 0.3 * swell.b;
        float fresnel = 0.02 + 0.75 * pow(1.0 - max(dot(normal, view), 0.0), 5.0);
        color = mix(color, vec3(0.33, 0.50, 0.72), fresnel);
        float glint = max(dot(normal, normalize(uSun + view)), 0.0);
        color += vec3(1.0, 0.9, 0.72) * (pow(glint, 420.0) * 1.6 + pow(glint, 38.0) * 0.10);
        float surf = vDepth + (fine.b - 0.5) * 1.6 + sin(uTime * 0.6 + broad.b * 30.0) * 0.25;
        color = mix(color, vec3(0.86, 0.9, 0.9), (1.0 - smoothstep(-0.1, 0.45, surf)) * 0.7);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, update: (time) => void (material.uniforms.uTime.value = time) };
}
