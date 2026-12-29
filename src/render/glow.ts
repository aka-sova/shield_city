import {
  AdditiveBlending,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RGBFormat,
  ShaderMaterial,
  UnsignedInt101111Type,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type IUniform,
  type Scene,
  type WebGLRenderer,
} from 'three';

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

const pass = (uniforms: Record<string, IUniform>, fragmentShader: string) =>
  new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader, depthTest: false, depthWrite: false });

/** Three small floating point numbers in 32 bits: bright values at half the usual memory. */
const target = (samples = 0) =>
  new WebGLRenderTarget(1, 1, {
    format: RGBFormat,
    type: UnsignedInt101111Type,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
    depthBuffer: samples > 0,
    samples,
  });

const LEVELS = 4;

/**
 * Light that spills over the edges of bright things. The picture is drawn in high
 * dynamic range, repeatedly halved, and added back together from small to large.
 */
export class Glow {
  private readonly picture = target(4);
  private readonly levels = Array.from({ length: LEVELS }, () => target());
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));
  private readonly camera = new OrthographicCamera();
  private readonly source = { value: null as unknown };
  private readonly texel = { value: new Vector2() };
  private readonly first = { value: 1 };
  private readonly strength = { value: 0 };
  private readonly down = pass(
    { uSource: this.source, uTexel: this.texel, uFirst: this.first },
    /* glsl */ `
      uniform sampler2D uSource;
      uniform vec2 uTexel;
      uniform float uFirst;
      varying vec2 vUv;
      vec3 at(vec2 offset) {
        vec3 c = min(texture2D(uSource, vUv + offset * uTexel).rgb, vec3(12.0));
        // Only light brighter than an ordinary sunlit wall spills over.
        float brightness = max(c.r, max(c.g, c.b));
        return uFirst > 0.5 ? c * smoothstep(0.55, 1.6, brightness) : c;
      }
      void main() {
        vec3 c = at(vec2(-1.0, -1.0)) + at(vec2(1.0, -1.0)) + at(vec2(-1.0, 1.0)) + at(vec2(1.0, 1.0)) + at(vec2(0.0)) * 2.0;
        gl_FragColor = vec4(c / 6.0, 1.0);
      }`,
  );
  private readonly up = pass(
    { uSource: this.source, uTexel: this.texel },
    /* glsl */ `
      uniform sampler2D uSource;
      uniform vec2 uTexel;
      varying vec2 vUv;
      void main() {
        vec3 c = vec3(0.0);
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
          float w = (2.0 - abs(float(x))) * (2.0 - abs(float(y))) / 16.0;
          c += texture2D(uSource, vUv + vec2(x, y) * uTexel).rgb * w;
        }
        gl_FragColor = vec4(c * 0.85, 1.0);
      }`,
  );
  private readonly output = pass(
    { uPicture: { value: this.picture.texture }, uGlow: { value: this.levels[0].texture }, uStrength: this.strength },
    /* glsl */ `
      uniform sampler2D uPicture, uGlow;
      uniform float uStrength;
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(texture2D(uPicture, vUv).rgb + texture2D(uGlow, vUv).rgb * uStrength, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  );

  constructor(private readonly renderer: WebGLRenderer) {
    this.quad.frustumCulled = false;
    this.up.blending = AdditiveBlending;
    this.up.transparent = true;
  }

  resize(): void {
    const size = this.renderer.getDrawingBufferSize(new Vector2());
    this.picture.setSize(size.x, size.y);
    this.levels.forEach((level, i) => {
      const scale = 2 ** (i + 2);
      level.setSize(Math.max(1, Math.round(size.x / scale)), Math.max(1, Math.round(size.y / scale)));
    });
  }

  render(scene: Scene, camera: Camera, strength: number): void {
    const { renderer, levels } = this;
    renderer.setRenderTarget(this.picture);
    renderer.render(scene, camera);
    const draws = { ...renderer.info.render };
    const { autoClear } = renderer;
    renderer.autoClear = false;
    levels.forEach((level, i) => this.draw(this.down, i === 0 ? this.picture : levels[i - 1], level, i === 0));
    for (let i = LEVELS - 1; i > 0; i--) this.draw(this.up, levels[i], levels[i - 1], false);
    this.strength.value = strength;
    renderer.setRenderTarget(null);
    this.quad.material = this.output;
    renderer.render(this.quad, this.camera);
    renderer.autoClear = autoClear;
    // Report the scene, not the last of these passes.
    Object.assign(renderer.info.render, draws);
  }

  private draw(material: ShaderMaterial, from: WebGLRenderTarget, to: WebGLRenderTarget, first: boolean): void {
    this.source.value = from.texture;
    this.texel.value.set(1 / from.width, 1 / from.height);
    this.first.value = first ? 1 : 0;
    this.quad.material = material;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.quad, this.camera);
  }
}
