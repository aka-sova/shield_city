import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  LineSegments,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
  type PerspectiveCamera,
  type Texture,
} from 'three';
import { smoothstep } from '../sim/noise';
import { Random } from '../sim/random';
import { ATMOSPHERE_GLSL, world } from './atmosphere';

export const CLOUD_ALTITUDE = 3400;

/** Sky seen from any altitude: a dome of air from the ground, a thin glowing rim and stars from space. */
export function createSky(): Mesh {
  const material = new ShaderMaterial({
    side: BackSide,
    depthTest: false,
    depthWrite: false,
    uniforms: world,
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = 0.0; // Never clipped by the near and far planes, which vary.
      }`,
    fragmentShader: /* glsl */ `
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

        // Stars are always visible from space and at night also from the ground.
        vec3 cell = dir * 190.0;
        vec3 id = floor(cell);
        float h = hash(id);
        float stars = 0.0;
        if (h > 0.985) {
          vec3 center = id + 0.5 + 0.25 * (vec3(hash(id + 3.1), hash(id + 7.7), hash(id + 1.3)) - 0.5);
          float size = 0.10 + 0.16 * fract(h * 911.0);
          stars = (1.0 - smoothstep(size * 0.3, size, length(cell - center))) * (0.25 + 0.9 * fract(h * 3571.0));
        }
        color = mix(color, airColor(tau, dir), air);
        color += stars * max(1.0 - air, uStars * 0.8 * smoothstep(0.02, 0.3, dir.y));

        float toSun = max(dot(dir, uSunDirection), 0.0);
        float veiled = 1.0 - smoothstep(0.4, 1.0, uCloud) * step(altitude, 3400.0);
        vec3 halo = uSunLight * (0.10 * pow(toSun, 24.0) * air + 0.16 * pow(toSun, 400.0));
        color += (halo + uSunLight * 4.5 * smoothstep(0.99985, 0.99993, toSun)) * veiled;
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

/** One thin cloud layer. It fades while the camera passes through it. */
export function createClouds(noise: Texture): Mesh {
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
    uniforms: { ...world, uNoise: { value: noise } },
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
      varying vec2 vGround;
      void main() {
        vec2 p = vGround + vec2(uTime * 9.0, uTime * 3.0);
        // Turned and bent, so that neither the grid nor the repetition of the texture shows.
        p = mat2(0.829, 0.559, -0.559, 0.829) * p;
        p += (texture2D(uNoise, p.yx / 131000.0 + 0.21).ba - 0.5) * vec2(60000.0, 0.0)
          + (texture2D(uNoise, p / 97000.0 + 0.63).ab - 0.5) * vec2(0.0, 52000.0);
        float large = texture2D(uNoise, p / 236000.0).b;
        float shape = texture2D(uNoise, mat2(0.6, 0.8, -0.8, 0.6) * p / 57000.0 + 0.37).b;
        float detail = texture2D(uNoise, p / 9100.0).b;
        bool above = cameraPosition.y > ${CLOUD_ALTITUDE.toFixed(1)};
        // From above, keep the sky fairly open over the city, where the player needs to see.
        float overCity = above ? 1.0 - smoothstep(9000.0, 26000.0, length(vGround)) : 0.0;
        float cover = large * 0.75 + shape * 0.55 + (detail - 0.5) * 0.28 + (uCloud - 0.25) * 0.42 - overCity * 0.17;
        float density = smoothstep(0.665, 0.87, cover);
        float through = smoothstep(350.0, 1700.0, abs(cameraPosition.y - ${CLOUD_ALTITUDE.toFixed(1)}));
        float alpha = density * 0.88 * through * (1.0 - 0.55 * overCity);
        if (alpha < 0.004) discard;
        float lit = above ? 1.0 : 0.8 - 0.3 * density;
        vec3 color = vec3(0.92, 0.95, 0.99) * lit * (0.86 + 0.3 * detail);
        color *= mix(uAmbient, vec3(dot(uAmbient, vec3(0.3, 0.5, 0.2))), 0.45 * uStars) * (1.0 - 0.45 * uStars);
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  return mesh;
}

export interface Rain {
  mesh: LineSegments;
  update(camera: PerspectiveCamera, strength: number): void;
}

/** Falling drops in a box that moves with the camera. */
export function createRain(): Rain {
  const drops = 3200;
  const rng = new Random(606);
  const position = new Float32Array(drops * 6);
  const end = new Float32Array(drops * 2);
  for (let i = 0; i < drops; i++) {
    const p = [rng.next(), rng.next(), rng.next()];
    position.set([...p, ...p], i * 6);
    end[i * 2 + 1] = 1;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setAttribute('aEnd', new BufferAttribute(end, 1));
  const uniforms = { ...world, uBox: { value: 60 }, uStrength: { value: 0 } };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aEnd;
      uniform float uBox, uTime;
      varying float vFade;
      void main() {
        vec3 fall = vec3(0.10, -1.0, 0.05);
        // The box grows with altitude; drops keep the same apparent speed.
        vec3 p = fract(position + fall * uTime * 0.5 - cameraPosition / uBox) - 0.5;
        p += fall * 0.022 * aEnd;
        vFade = smoothstep(0.5, 0.35, length(p)) * smoothstep(0.03, 0.10, length(p));
        gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + p * uBox, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uStrength;
      uniform vec3 uAmbient;
      varying float vFade;
      void main() {
        gl_FragColor = vec4((uAmbient + 0.06) * 0.95, vFade * 0.26 * uStrength);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new LineSegments(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 20;
  return {
    mesh,
    update(camera, strength) {
      // It only rains below the clouds.
      const below = 1 - smoothstep(CLOUD_ALTITUDE * 0.5, CLOUD_ALTITUDE, camera.position.y);
      uniforms.uStrength.value = strength * below;
      uniforms.uBox.value = 60 + camera.near * 14;
      mesh.visible = strength * below > 0.01;
    },
  };
}
