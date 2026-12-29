import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  type Texture,
} from 'three';
import { clamp, fbm, smoothstep } from '../sim/noise';
import {
  aridity,
  coastX,
  inRiverPark,
  RIVER_END_X,
  RIVER_MOUTH_X,
  RIVER_WIDTH,
  riverZ,
  type Terrain,
  urbanFraction,
} from '../sim/terrain';
import { JAFFA_HILL, LANDMARKS } from '../sim/world';
import { world, worldMaterial } from './atmosphere';

const SAND = new Color(0xd2bb8c);
const GRASS = new Color(0x74803f);
const SCRUB = new Color(0x9c8f5c);
const FOREST = new Color(0x4a6236);
const DESERT = new Color(0xc2a274);
const DESERT_ROCK = new Color(0x9c7c5a);
const ROCK = new Color(0x84786a);
const SNOW = new Color(0xe9edf0);
const URBAN = new Color(0x908b7c);
const PARK = new Color(0x5f7a3a);
const STONE = new Color(0xa89472);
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
      if (keep && !keep(i) && !keep(i + 1) && !keep(i + size) && !keep(i + size + 1)) continue;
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
      const dry = aridity(x, z);
      const wet = fbm(x / 7000, z / 7000, 81, 4) + 0.06 - dry * 0.3;
      if (h < 0) {
        c.copy(SAND).lerp(SEABED, smoothstep(0, -8, h));
      } else {
        c.copy(SCRUB).lerp(GRASS, smoothstep(0.34, 0.54, wet));
        c.lerp(FOREST, smoothstep(0.5, 0.68, wet + h / 4000) * 0.9);
        c.lerp(ROCK, clamp(smoothstep(0.05, 0.2, steep) + smoothstep(1100, 1900, h) * 0.8, 0, 1));
        c.lerp(DESERT, dry * 0.95);
        c.lerp(DESERT_ROCK, dry * smoothstep(0.004, 0.05, steep) * 0.7);
        c.lerp(SNOW, smoothstep(1900, 2500, h + (wet - 0.5) * 500));
        c.lerp(SAND, 1 - smoothstep(2.2, 4.6, h));
      }
      const urban = 1 - smoothstep(0.98, 1.1, urbanFraction(x, z).fraction);
      if (h > 3) c.lerp(URBAN, urban);
      const inPark = urban > 0 && inRiverPark(x, z);
      if (inPark && h > 3) c.copy(PARK);
      const { powerStation } = LANDMARKS;
      const grounds = Math.hypot(x - powerStation.x, z - powerStation.z) / (powerStation.clear + 90);
      if (h > 3.5) c.lerp(PARK, 1 - smoothstep(0.75, 1, grounds));
      const hill = Math.hypot(x - JAFFA_HILL.x, z - JAFFA_HILL.z);
      if (h > 2) c.lerp(STONE, 1 - smoothstep(JAFFA_HILL.radius, JAFFA_HILL.radius + 120, hill));
      c.toArray(colors, i * 3);
      const lowland = h > 4.5 ? (1 - smoothstep(120, 300, h)) * (1 - smoothstep(0.004, 0.03, steep)) : 0;
      farmland[i] =
        lowland * (1 - urban) * (1 - dry * 0.9) * smoothstep(0.26, 0.4, fbm(x / 5200, z / 5200, 82, 3));
    }
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setAttribute('aFarmland', new BufferAttribute(farmland, 1));

  const material = worldMaterial(
    'terrain',
    // Pushed back a little, so roads and blocks lying on the ground never flicker.
    { vertexColors: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 6 },
    {
      uniforms: { uNoise: { value: noise } },
      vertexHead: 'attribute float aFarmland;\nvarying float vFarmland;',
      vertexMain: 'vFarmland = aFarmland;',
      fragmentHead: 'uniform sampler2D uNoise;\nvarying float vFarmland;',
      color: /* glsl */ `
        // Patchwork of fields; every 1.7 km the pattern gets a new direction.
        vec2 ground = vWorld.xz;
        vec2 region = floor(ground / 1700.0);
        float turn = hash21(region) * 1.4;
        vec2 field = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * ground / vec2(430.0, 250.0);
        vec2 plot = floor(field);
        float crop = hash21(plot + region * 13.0);
        vec3 cropColor = crop < 0.3 ? vec3(0.40, 0.34, 0.15) : crop < 0.55 ? vec3(0.16, 0.24, 0.07)
          : crop < 0.8 ? vec3(0.25, 0.27, 0.10) : vec3(0.33, 0.24, 0.14);
        vec2 border = min(fract(field), 1.0 - fract(field)) * vec2(430.0, 250.0);
        float hedge = 1.0 - smoothstep(3.0, 6.0, min(border.x, border.y));
        cropColor = mix(cropColor, vec3(0.09, 0.13, 0.05), hedge * 0.7);
        float blurred = smoothstep(25.0, 170.0, length(fwidth(ground)));
        cropColor = mix(cropColor, vec3(0.27, 0.27, 0.11), blurred);
        diffuseColor.rgb = mix(diffuseColor.rgb, cropColor, vFarmland * 0.7);
        // Broad patches of drier and greener land, visible from space.
        float climate = texture2D(uNoise, ground / 170000.0).b * 0.55 + texture2D(uNoise, ground.yx / 43000.0).b * 0.45;
        diffuseColor.rgb *= mix(vec3(0.70, 0.82, 0.70), vec3(1.26, 1.12, 0.94), smoothstep(0.36, 0.60, climate));
        // Small patterns fade out before their repetition becomes visible.
        float grain = mix(texture2D(uNoise, ground / 37.0).b * 0.4 + texture2D(uNoise, ground / 610.0).b * 0.8, 0.59, blurred)
          + texture2D(uNoise, ground / 19000.0).b * 0.8;
        diffuseColor.rgb *= (0.35 + grain * 0.66) * (1.0 - 0.3 * uWet);`,
    },
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  return mesh;
}

function waterMaterial(noise: Texture): ShaderMaterial {
  return new ShaderMaterial({
    defines: { USE_FOG: '' },
    uniforms: { ...world, uNoise: { value: noise } },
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
        vec3 color = mix(vec3(0.10, 0.36, 0.38), vec3(0.008, 0.06, 0.135), deep) * uAmbient;
        color *= 0.85 + 0.3 * swell.b;

        // Mirrored sky.
        float fresnel = 0.03 + 0.8 * pow(1.0 - max(dot(normal, view), 0.0), 4.0);
        vec3 mirrored = reflect(-view, normal);
        color = mix(color, airColor(1.6 / (max(mirrored.y, 0.0) + 0.12), mirrored) * 0.8, fresnel);
        float glint = max(dot(normal, normalize(uSunDirection + view)), 0.0);
        color += uSunLight * (pow(glint, 420.0) * 0.5 + pow(glint, 38.0) * 0.03);

        // The lights of the city stretch towards the viewer as streaks on the water.
        float angle = atan(vFromCamera.x, vFromCamera.z);
        float streak = texture2D(uNoise, vec2(angle * 5.0 + slope.x * 0.3, 0.31)).b * 0.5
          + texture2D(uNoise, vec2(angle * 13.0 + slope.x * 0.7, 0.77)).b * 0.5;
        float nearCity = exp(-max(vDepth, 0.0) / 6.0) * (1.0 - smoothstep(6000.0, 13000.0, abs(vGround.y)));
        float shimmer = smoothstep(0.42, 0.62, fine.b * 0.5 + broad.b * 0.5);
        color += vec3(1.0, 0.62, 0.32) * smoothstep(0.47, 0.64, streak) * nearCity * (0.15 + 0.6 * shimmer)
          * fresnel * 2.2 * uNight;

        float surf = vDepth + (fine.b - 0.5) * 1.6 + sin(uTime * 0.6 + broad.b * 30.0) * 0.25;
        color = mix(color, vec3(0.86, 0.9, 0.9) * (uAmbient * 0.9 + 0.03 * uNight), (1.0 - smoothstep(-0.1, 0.45, surf)) * 0.7);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export function createSea(terrain: Terrain, noise: Texture): Mesh {
  const geometry = gridGeometry(terrain, () => 0, (i) => terrain.heights[i] < 0.3);
  geometry.setAttribute('aDepth', new Float32BufferAttribute(terrain.heights.map((h) => -h), 1));
  const mesh = new Mesh(geometry, waterMaterial(noise));
  mesh.frustumCulled = false;
  return mesh;
}

/** A strip along a line, given by the offset of both edges; each row holds one point per offset. */
function strip(
  rows: { x: number; z: number; dx: number; dz: number }[],
  offsets: number[],
  height: (x: number, z: number) => number,
): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  rows.forEach(({ x, z, dx, dz }, r) => {
    offsets.forEach((offset, o) => {
      const px = x - dz * offset;
      const pz = z + dx * offset;
      position.push(px, height(px, pz), pz);
      if (r === 0 || o === 0) return;
      const i = position.length / 3 - 1;
      const back = i - offsets.length;
      index.push(back - 1, back, i - 1, i - 1, back, i);
    });
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute(
    'normal',
    new Float32BufferAttribute(position.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3),
  );
  geometry.setIndex(index);
  return geometry;
}

/** The Yarkon, laid on the ground between its park and the bridges. */
export function createRiver(terrain: Terrain, noise: Texture): Mesh {
  const rows = [];
  for (let x = RIVER_MOUTH_X; x < RIVER_END_X; x += 30) {
    const slope = (riverZ(x + 5) - riverZ(x - 5)) / 10;
    const length = Math.hypot(1, slope);
    rows.push({ x, z: riverZ(x), dx: 1 / length, dz: slope / length });
  }
  const half = RIVER_WIDTH / 2;
  const geometry = strip(rows, [-half, -half * 0.5, 0, half * 0.5, half], (x, z) => Math.max(0, terrain.heightAt(x, z)) + 0.03);
  const depths = [0.5, 5, 8, 5, 0.5];
  geometry.setAttribute('aDepth', new Float32BufferAttribute(rows.flatMap(() => depths), 1));
  const material = waterMaterial(noise);
  material.polygonOffset = true;
  material.polygonOffsetFactor = 1.5;
  material.polygonOffsetUnits = 4;
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** The paved walk along the beaches. */
export function createPromenade(terrain: Terrain): Mesh {
  const rows = [];
  for (let z = -1700; z <= 2400; z += 20) {
    const slope = (coastX(z + 20) - coastX(z - 20)) / 40;
    const length = Math.hypot(slope, 1);
    // Heading south, so land lies to the left.
    rows.push({ x: coastX(z), z, dx: slope / length, dz: 1 / length });
  }
  const geometry = strip(rows, [-131, -90], (x, z) => terrain.heightAt(x, z) + 0.06);
  const mesh = new Mesh(
    geometry,
    worldMaterial(
      'promenade',
      { color: 0xb9a78c, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 2 },
      {
        color: 'diffuseColor.rgb *= 0.9 + 0.2 * step(0.5, fract(vWorld.z / 9.0 + sin(vWorld.x / 6.0) * 0.25));',
        emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.72, 0.45) * 0.55 * uNight;',
      },
    ),
  );
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}
