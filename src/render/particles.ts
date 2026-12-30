import {
  BufferGeometry,
  DynamicDrawUsage,
  Float32BufferAttribute,
  Mesh,
  Points,
  ShaderMaterial,
  DoubleSide,
  type Camera,
  type Texture,
} from 'three';
import type { Point } from '../sim/flight';
import { world } from './atmosphere';
import { pointScale } from './lights';

const CAPACITY = 5000;
/** Position, size, colour and opacity. */
const STRIDE = 8;

/**
 * Smoke, or fire that shines by itself. Every frame starts empty and is filled
 * with `add`, so particles need no memory of their own.
 */
export class Particles {
  readonly points: Points;
  private readonly values = new Float32Array(CAPACITY * STRIDE);
  private count = 0;
  private readonly position = new Float32BufferAttribute(CAPACITY * 3, 3).setUsage(DynamicDrawUsage) as Float32BufferAttribute;
  private readonly look = new Float32BufferAttribute(CAPACITY * 4, 4).setUsage(DynamicDrawUsage) as Float32BufferAttribute;
  private readonly size = new Float32BufferAttribute(CAPACITY, 1).setUsage(DynamicDrawUsage) as Float32BufferAttribute;

  constructor(private readonly kind: 'smoke' | 'fire', noise: Texture) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aLook', this.look);
    geometry.setAttribute('aSize', this.size);
    const isSmoke = kind === 'smoke';
    this.points = new Points(
      geometry,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        // Fire adds its light, but also hides what is behind it: otherwise it would be invisible by day.
        premultipliedAlpha: !isSmoke,
        uniforms: { ...world, uPointScale: pointScale, uNoise: { value: noise } },
        defines: { USE_FOG: '' },
        vertexShader: /* glsl */ `
          #include <fog_pars_vertex>
          attribute vec4 aLook;
          attribute float aSize;
          uniform float uPointScale;
          varying vec4 vLook;
          varying float vTurn;
          varying vec3 vPlace;
          void main() {
            vec3 transformed = position;
            #include <project_vertex>
            #include <fog_vertex>
            float distance = length(mvPosition.xyz);
            float wanted = aSize * uPointScale / distance;
            float drawn = clamp(wanted, ${isSmoke ? '1.0' : '2.0'}, 620.0);
            vLook = aLook;
            // What is smaller than a pixel becomes fainter instead, and smoke around the camera must not cover it.
            vLook.a *= clamp(wanted / drawn, 0.25, 1.0) * smoothstep(1.5, ${isSmoke ? '45.0' : '6.0'}, distance);
            vTurn = fract(aSize * 0.37 + position.x * 0.013) * 6.283;
            vPlace = position;
            gl_PointSize = drawn;
          }`,
        fragmentShader: /* glsl */ `
          #include <fog_pars_fragment>
          uniform sampler2D uNoise;
          varying vec4 vLook;
          varying float vTurn;
          varying vec3 vPlace;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float r = length(p) * 2.0;
            ${
              isSmoke
                ? /* glsl */ `
            vec2 turned = mat2(cos(vTurn), sin(vTurn), -sin(vTurn), cos(vTurn)) * p;
            float cloud = texture2D(uNoise, turned * 0.45 + vTurn).b;
            float alpha = vLook.a * smoothstep(1.0, 0.25, r + (cloud - 0.5) * 0.9);
            if (alpha < 0.004) discard;
            vec3 toFlash = uFlash.xyz - vPlace;
            vec3 light = uAmbient * (1.15 - p.y * 0.5) + uSunLight * (0.13 - p.y * 0.2) + vec3(0.03, 0.02, 0.012) * uNight
              + vec3(1.0, 0.6, 0.3) * uFlash.w / (1.0 + dot(toFlash, toFlash) / 6400.0);
            gl_FragColor = vec4(vLook.rgb * max(light, 0.0) * (0.75 + 0.5 * cloud), alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>`
                : /* glsl */ `
            float core = smoothstep(1.0, 0.0, r);
            float seen = vLook.a * exp(-length(vHazeOffset) * uHaze / 46000.0);
            vec3 light = 1.0 - exp(-vLook.rgb * core * core * 1.6);
            float strength = max(light.r, max(light.g, light.b));
            gl_FragColor = vec4(light * seen, strength * seen * 0.75);
            #include <colorspace_fragment>`
            }
          }`,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = isSmoke ? 8 : 9;
  }

  clear(): void {
    this.count = 0;
  }

  add(x: number, y: number, z: number, size: number, r: number, g: number, b: number, alpha: number): void {
    if (this.count === CAPACITY || alpha <= 0) return;
    this.values.set([x, y, z, size, r, g, b, alpha], this.count++ * STRIDE);
  }

  /** Hands the particles to the graphics card, smoke from far to near. */
  finish(camera: Camera): void {
    const { values, count } = this;
    this.points.visible = count > 0;
    if (count === 0) return;
    const { x, y, z } = camera.position;
    const order = Array.from({ length: count }, (_, i) => i);
    if (this.kind === 'smoke') {
      const away = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const o = i * STRIDE;
        away[i] = (values[o] - x) ** 2 + (values[o + 1] - y) ** 2 + (values[o + 2] - z) ** 2;
      }
      order.sort((a, b) => away[b] - away[a]);
    }
    order.forEach((from, to) => {
      const o = from * STRIDE;
      this.position.setXYZ(to, values[o], values[o + 1], values[o + 2]);
      this.size.setX(to, values[o + 3]);
      this.look.setXYZW(to, values[o + 4], values[o + 5], values[o + 6], values[o + 7]);
    });
    this.points.geometry.setDrawRange(0, count);
    for (const attribute of [this.position, this.size, this.look]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }
}

const TRAILS = 220;
const SEGMENTS = 36;
const PER_TRAIL = (SEGMENTS + 1) * 2;

/** Smoke trails: ribbons that always turn their flat side to the camera. */
export class Trails {
  readonly mesh: Mesh;
  private count = 0;
  private readonly position = new Float32BufferAttribute(TRAILS * PER_TRAIL * 3, 3).setUsage(DynamicDrawUsage) as Float32BufferAttribute;
  private readonly direction = new Float32BufferAttribute(TRAILS * PER_TRAIL * 3, 3).setUsage(DynamicDrawUsage) as Float32BufferAttribute;
  /** How much the smoke still glows. */
  private readonly heat = new Float32BufferAttribute(TRAILS * PER_TRAIL, 1).setUsage(DynamicDrawUsage) as Float32BufferAttribute;
  /** Side of the ribbon, width, opacity and distance along it. */
  private readonly ribbon = new Float32BufferAttribute(TRAILS * PER_TRAIL * 4, 4).setUsage(DynamicDrawUsage) as Float32BufferAttribute;

  constructor(noise: Texture) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aDirection', this.direction);
    geometry.setAttribute('aRibbon', this.ribbon);
    geometry.setAttribute('aHeat', this.heat);
    const index: number[] = [];
    for (let t = 0; t < TRAILS; t++) {
      for (let s = 0; s < SEGMENTS; s++) {
        const i = t * PER_TRAIL + s * 2;
        index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
      }
    }
    geometry.setIndex(index);
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { ...world, uPointScale: pointScale, uNoise: { value: noise } },
        defines: { USE_FOG: '' },
        vertexShader: /* glsl */ `
          #include <fog_pars_vertex>
          attribute vec3 aDirection;
          attribute vec4 aRibbon;
          attribute float aHeat;
          uniform float uPointScale;
          varying vec3 vRibbon;
          varying float vHeat;
          void main() {
            vec3 toEye = cameraPosition - position;
            float distance = length(toEye);
            float pixel = distance / uPointScale;
            float width = max(aRibbon.y, pixel * 1.6);
            vec3 side = cross(aDirection, toEye);
            vec3 transformed = position + side / max(length(side), 0.001) * aRibbon.x * width * 0.5;
            vHeat = aHeat;
            vRibbon = vec3(aRibbon.x, aRibbon.z * clamp(aRibbon.y / width, 0.4, 1.0) * smoothstep(3.0, 40.0, distance), aRibbon.w);
            #include <project_vertex>
            #include <fog_vertex>
          }`,
        fragmentShader: /* glsl */ `
          #include <fog_pars_fragment>
          uniform sampler2D uNoise;
          varying vec3 vRibbon;
          varying float vHeat;
          void main() {
            float cloud = texture2D(uNoise, vec2(vRibbon.z / 90.0, vRibbon.x * 0.12)).b;
            float alpha = vRibbon.y * (1.0 - smoothstep(0.25, 1.0, abs(vRibbon.x) + (cloud - 0.5) * 0.7));
            if (alpha < 0.004) discard;
            gl_FragColor = vec4(vec3(0.86) * (uAmbient * 1.1 + uSunLight * 0.16 + vec3(0.07, 0.055, 0.04) * uNight) + vec3(1.6, 0.8, 0.28) * vHeat, alpha);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }

  clear(): void {
    this.count = 0;
  }

  /** Adds a trail along a path between two moments; `look` gives its width and opacity by age. */
  add(at: (time: number) => Point, from: number, to: number, now: number, look: (age: number) => [width: number, opacity: number]): void {
    if (this.count === TRAILS || to <= from) return;
    const base = this.count++ * PER_TRAIL;
    const points = Array.from({ length: SEGMENTS + 1 }, (_, s) => at(from + ((to - from) * s) / SEGMENTS));
    let along = 0;
    points.forEach((p, s) => {
      const before = points[Math.max(0, s - 1)];
      const after = points[Math.min(SEGMENTS, s + 1)];
      if (s > 0) along += Math.hypot(p[0] - before[0], p[1] - before[1], p[2] - before[2]);
      const age = now - (from + ((to - from) * s) / SEGMENTS);
      const [width, opacity] = look(age);
      for (const side of [0, 1]) {
        const i = base + s * 2 + side;
        // The wind slowly carries the smoke inland.
        this.position.setXYZ(i, p[0] + age * 1.6, p[1], p[2] + age * 0.4);
        this.direction.setXYZ(i, after[0] - before[0], after[1] - before[1], after[2] - before[2]);
        this.heat.setX(i, Math.exp(-age * 1.6));
        this.ribbon.setXYZW(i, side * 2 - 1, width, opacity, along);
      }
    });
  }

  finish(): void {
    this.mesh.visible = this.count > 0;
    if (this.count === 0) return;
    this.mesh.geometry.setDrawRange(0, this.count * SEGMENTS * 6);
    for (const attribute of [this.position, this.direction, this.ribbon, this.heat]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, this.count * PER_TRAIL * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }
}
