import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
} from 'three';
import { ATMOSPHERE_GLSL, SUN_DIRECTION } from './atmosphere';

export const CLOUD_ALTITUDE = 3400;

/** Sky seen from any altitude: blue from the ground, a thin glowing rim and stars from space. */
export function createSky(): Mesh {
  const material = new ShaderMaterial({
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    uniforms: { uSun: { value: SUN_DIRECTION } },
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = 0.0; // Never clipped by the near and far planes, which vary.
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun;
      varying vec3 vDirection;
      ${ATMOSPHERE_GLSL}
      #define GRAZE 0.1
      float hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }
      void main() {
        vec3 dir = normalize(vDirection);
        float altitude = max(cameraPosition.y, 0.0);
        float slope = dir.y / max(length(dir.xz), 1e-4);
        float here = exp(-altitude / AIR_HEIGHT);
        float path;
        if (slope >= 0.0) {
          path = here / (dir.y + GRAZE);
        } else {
          float lowest = max(altitude - slope * slope * PLANET_RADIUS * 0.5, 0.0);
          path = 2.0 * exp(-lowest / AIR_HEIGHT) / GRAZE - here / (-dir.y + GRAZE);
        }
        float tau = AIR_DENSITY * AIR_HEIGHT * 6.0 * path;
        float air = 1.0 - exp(-tau);
        vec3 color = vec3(0.002, 0.004, 0.010);

        vec3 cell = dir * 190.0;
        vec3 id = floor(cell);
        float h = hash(id);
        if (h > 0.985) {
          vec3 center = id + 0.5 + 0.25 * (vec3(hash(id + 3.1), hash(id + 7.7), hash(id + 1.3)) - 0.5);
          float size = 0.10 + 0.16 * fract(h * 911.0);
          float star = 1.0 - smoothstep(size * 0.3, size, length(cell - center));
          color += star * (0.25 + 0.9 * fract(h * 3571.0));
        }
        color = mix(color, airColor(tau), air);

        float toSun = max(dot(dir, uSun), 0.0);
        color += vec3(1.0, 0.86, 0.62) * (0.35 * pow(toSun, 24.0) * air + 0.5 * pow(toSun, 400.0));
        color += vec3(1.0, 0.95, 0.85) * 14.0 * smoothstep(0.99985, 0.99993, toSun);
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const sky = new Mesh(new SphereGeometry(1, 32, 24), material);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}

export interface Clouds {
  mesh: Mesh;
  update(time: number): void;
}

/** One thin cloud layer. It fades while the camera passes through it. */
export function createClouds(noise: Texture): Clouds {
  const lines: number[] = [0];
  for (let v = 0, step = 3000; v < 330_000; step *= 1.09) lines.push((v += step));
  const axis = [...lines.slice(1).map((v) => -v).reverse(), ...lines];
  const n = axis.length;
  const position = new Float32Array(n * n * 3);
  const index: number[] = [];
  axis.forEach((z, row) =>
    axis.forEach((x, col) => {
      const i = row * n + col;
      position.set([x, CLOUD_ALTITUDE, z], i * 3);
      if (row + 1 < n && col + 1 < n) index.push(i, i + n, i + 1, i + 1, i + n, i + n + 1);
    }),
  );
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(index);
  const material = new ShaderMaterial({
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    defines: { USE_FOG: '' },
    uniforms: { uNoise: { value: noise }, uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec2 vGround;
      void main() {
        vec3 transformed = position;
        vGround = position.xz;
        #include <project_vertex>
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      uniform sampler2D uNoise;
      uniform float uTime;
      varying vec2 vGround;
      void main() {
        vec2 p = vGround + vec2(uTime * 9.0, uTime * 3.0);
        float large = texture2D(uNoise, p / 236000.0).b;
        float shape = texture2D(uNoise, p.yx / 57000.0 + 0.37).b;
        float detail = texture2D(uNoise, p / 9100.0).b;
        // Keep the sky fairly open above the city, where the player needs to see.
        float overCity = 1.0 - smoothstep(6000.0, 21000.0, length(vGround));
        float cover = large * 0.75 + shape * 0.55 + (detail - 0.5) * 0.28 - overCity * 0.16;
        float density = smoothstep(0.665, 0.85, cover);
        float through = smoothstep(350.0, 1700.0, abs(cameraPosition.y - ${CLOUD_ALTITUDE.toFixed(1)}));
        float alpha = density * 0.86 * through * (1.0 - 0.35 * overCity);
        if (alpha < 0.004) discard;
        float lit = cameraPosition.y > ${CLOUD_ALTITUDE.toFixed(1)} ? 1.0 : 0.82 - 0.25 * density;
        vec3 color = vec3(0.93, 0.95, 0.98) * lit * (0.86 + 0.3 * detail);
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  return { mesh, update: (time) => void (material.uniforms.uTime.value = time) };
}
