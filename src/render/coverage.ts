import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  SphereGeometry,
} from 'three';
import type { Point } from '../sim/flight';
import { world } from './atmosphere';
import { pointScale } from './lights';

const sphere = new SphereGeometry(1, 96, 24, 0, Math.PI * 2, 0, Math.PI / 2);

/** The space that a unit covers: a see-through half sphere with lines like those on a globe. */
export class RangeDome {
  readonly mesh = new Mesh(
    sphere,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: { uColor: { value: new Color() }, uOpacity: { value: 1 }, uNight: world.uNight },
      vertexShader: /* glsl */ `
        varying vec3 vOut;
        varying vec3 vFromEye;
        varying vec2 vGlobe;
        varying float vNear;
        void main() {
          vec3 transformed = position;
          vOut = position;
          vGlobe = uv;
          vFromEye = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
          #include <project_vertex>
          // Distance in multiples of that at which the camera begins to see.
          vNear = -mvPosition.z * (projectionMatrix[2][2] - 1.0) / projectionMatrix[3][2];
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity, uNight;
        varying vec3 vOut;
        varying vec3 vFromEye;
        varying vec2 vGlobe;
        varying float vNear;
        void main() {
          // Denser where the shell is seen edge-on, like a soap bubble.
          float rim = pow(1.0 - abs(dot(normalize(vOut), normalize(vFromEye))), 3.0);
          vec2 at = vGlobe * vec2(24.0, 12.0);
          vec2 pixel = max(fwidth(at), 1e-5);
          vec2 line = 1.0 - smoothstep(pixel * 0.5, pixel * 1.5, abs(fract(at - 0.5) - 0.5));
          // The lines towards the top would run together there.
          line.x *= smoothstep(0.985, 0.9, vOut.y);
          line *= 1.0 - smoothstep(0.1, 0.4, pixel);
          gl_FragColor = vec4(uColor, uOpacity * (1.0 - 0.45 * uNight) * smoothstep(1.0, 3.0, vNear) * (0.045 + 0.3 * rim + 0.3 * max(line.x, line.y)));
          #include <colorspace_fragment>
        }`,
    }),
  );

  constructor() {
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
  }

  show({ x, y, z }: { x: number; y: number; z: number }, radius: number, color: Color, opacity = 1): void {
    this.mesh.visible = true;
    this.mesh.position.set(x, y, z);
    this.mesh.scale.setScalar(radius);
    const { uniforms } = this.mesh.material;
    uniforms.uColor.value.copy(color);
    uniforms.uOpacity.value = opacity;
  }

  hide(): void {
    this.mesh.visible = false;
  }
}

const BEAMS = 64;
const STEPS = 16;
/** Seconds in which a beam reaches its target, and in which it fades afterwards. */
const REACHING = 0.4;
export const BEAM_FADING = 0.5;

/** Rays from a radar to the rockets that it follows. */
export class Beams {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private count = 0;
  private readonly from = new InstancedBufferAttribute(new Float32Array(BEAMS * 3), 3).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
  private readonly to = new InstancedBufferAttribute(new Float32Array(BEAMS * 3), 3).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
  private readonly opacity = new InstancedBufferAttribute(new Float32Array(BEAMS), 1).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;

  constructor() {
    const geometry = new InstancedBufferGeometry();
    const position: number[] = [];
    const index: number[] = [];
    for (let s = 0; s <= STEPS; s++) {
      position.push(s / STEPS, -1, 0, s / STEPS, 1, 0);
      if (s < STEPS) index.push(s * 2, s * 2 + 1, s * 2 + 2, s * 2 + 2, s * 2 + 1, s * 2 + 3);
    }
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    geometry.setIndex(index);
    geometry.setAttribute('aFrom', this.from);
    geometry.setAttribute('aTo', this.to);
    geometry.setAttribute('aOpacity', this.opacity);
    this.mesh = new Mesh(
      geometry,
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { uTime: world.uTime, uNight: world.uNight, uPointScale: pointScale },
        vertexShader: /* glsl */ `
          attribute vec3 aFrom;
          attribute vec3 aTo;
          attribute float aOpacity;
          uniform float uPointScale;
          varying float vSide;
          varying float vPixels;
          varying float vAlong;
          varying float vShare;
          varying float vOpacity;
          void main() {
            // position.x runs along the beam and position.y across it.
            vec3 transformed = mix(aFrom, aTo, position.x);
            vec3 toEye = cameraPosition - transformed;
            float pixel = length(toEye) / uPointScale;
            float width = max(mix(2.0, 55.0, position.x), pixel * 3.0);
            vec3 side = cross(aTo - aFrom, toEye);
            transformed += side / max(length(side), 0.001) * position.y * width;
            vSide = position.y;
            vPixels = width / pixel;
            vShare = position.x;
            vAlong = position.x * length(aTo - aFrom);
            vOpacity = aOpacity;
            #include <project_vertex>
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime, uNight;
          varying float vSide;
          varying float vPixels;
          varying float vAlong;
          varying float vShare;
          varying float vOpacity;
          void main() {
            float across = abs(vSide);
            float core = 1.0 - smoothstep(0.6, 1.8, across * vPixels);
            float light = pow(1.0 - across, 2.0) * mix(0.5, 0.22, vShare);
            // Pulses run outwards to the target.
            float pulse = pow(1.0 - fract(uTime * 1.6 - vAlong / 2200.0), 4.0);
            float alpha = max(core * (0.5 + 0.5 * pulse), light * (0.8 + 0.6 * pulse)) * vOpacity;
            // Dark enough to stand out against a bright sky.
            vec3 color = mix(vec3(0.0, 0.5, 0.3), vec3(0.15, 1.0, 0.6), max(uNight, pulse * 0.6));
            gl_FragColor = vec4(color, alpha);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
  }

  clear(): void {
    this.count = 0;
  }

  /** `since` is the time since the radar began to follow the target, `gone` since it stopped. */
  add(from: Point, to: Point, since: number, gone: number): void {
    const opacity = 1 - gone / BEAM_FADING;
    if (this.count === BEAMS || opacity <= 0 || since <= 0) return;
    const reach = Math.min(1, since / REACHING);
    this.from.setXYZ(this.count, ...from);
    this.to.setXYZ(this.count, from[0] + (to[0] - from[0]) * reach, from[1] + (to[1] - from[1]) * reach, from[2] + (to[2] - from[2]) * reach);
    this.opacity.setX(this.count++, Math.min(1, opacity));
  }

  finish(): void {
    this.mesh.visible = this.count > 0;
    this.mesh.geometry.instanceCount = this.count;
    this.from.needsUpdate = this.to.needsUpdate = this.opacity.needsUpdate = true;
  }
}
