import {
  ACESFilmicToneMapping,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PCFShadowMap,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { Simulation } from '../sim/simulation';
import { smoothstep } from '../sim/noise';
import { installWorldShaders, SUN_DIRECTION } from './atmosphere';
import { createCityView, type CityView } from './buildings';
import type { CameraRig } from './cameraRig';
import { createTerrainMesh, createWater, type Water } from './ground';
import { createNoiseTexture } from './noiseTexture';
import { createClouds, createSky, type Clouds } from './sky';
import { createBlockMesh, createRoadMesh } from './streets';
import { VehicleView } from './vehicles';

const SHADOW_MAP = 2048;
const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.7;

/** Draws the current state of the simulation. It never changes that state. */
export class WorldView {
  readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly sun = new DirectionalLight(0xffecd0, 3.3);
  private readonly city: CityView;
  private readonly vehicles: VehicleView;
  private readonly water: Water;
  private readonly clouds: Clouds;
  private readonly sunRight = new Vector3();
  private readonly sunUp = new Vector3();
  private shadowKey = '';
  private frame = 0;
  private pixelRatio: number;
  private frames = 0;
  private frameTime = 0;
  private fpsBeforeDrop = 0;
  private canAdapt = true;

  constructor(
    canvas: HTMLCanvasElement,
    sim: Simulation,
    private readonly rig: CameraRig,
  ) {
    installWorldShaders();
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.pixelRatio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    this.renderer.setPixelRatio(this.pixelRatio);

    const noise = createNoiseTexture();
    this.water = createWater(sim.terrain, noise);
    this.clouds = createClouds(noise);
    this.city = createCityView(sim.city);
    this.vehicles = new VehicleView(sim.traffic);
    this.scene.fog = new Fog(0);
    this.scene.add(
      createSky(),
      createTerrainMesh(sim.terrain, noise),
      this.water.mesh,
      createBlockMesh(sim.city, noise),
      createRoadMesh(sim.roads, sim.terrain),
      this.city.group,
      ...this.vehicles.meshes,
      this.clouds.mesh,
      new HemisphereLight(0xc6dbff, 0xa39780, 2.1),
      this.sun,
      this.sun.target,
    );
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(SHADOW_MAP);
    this.sunRight.crossVectors(new Vector3(0, 1, 0), SUN_DIRECTION).normalize();
    this.sunUp.crossVectors(SUN_DIRECTION, this.sunRight);
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.rig.resize(width, height);
  }

  render(blend: number, seconds: number, dt: number): void {
    const { camera, distance } = this.rig;
    this.adaptResolution(dt);
    this.water.update(seconds);
    this.clouds.update(seconds);
    this.city.update(camera, distance);
    this.vehicles.update(camera, distance, blend);
    this.updateShadows(distance);
    this.renderer.render(this.scene, camera);
  }

  /** Fits the shadow map around the visible part of the city. */
  private updateShadows(distance: number): void {
    // Sizes change in steps, and the map moves in whole texels, so that edges do not crawl.
    const wanted = Math.min(Math.max(distance * 1.25, 420), 9500);
    const radius = 1.3 ** Math.ceil(Math.log(wanted) / Math.log(1.3));
    const texel = (2 * radius) / SHADOW_MAP;
    const center = new Vector3(this.rig.x, 0, this.rig.z);
    const right = Math.round(center.dot(this.sunRight) / texel) * texel;
    const up = Math.round(center.dot(this.sunUp) / texel) * texel;
    const forward = center.dot(SUN_DIRECTION);
    center
      .copy(this.sunRight)
      .multiplyScalar(right)
      .addScaledVector(this.sunUp, up)
      .addScaledVector(SUN_DIRECTION, forward);

    const { shadow } = this.sun;
    const key = `${radius},${right},${up}`;
    if (key !== this.shadowKey) {
      this.shadowKey = key;
      const reach = radius * 1.5 + 700;
      this.sun.target.position.copy(center);
      this.sun.position.copy(center).addScaledVector(SUN_DIRECTION, reach);
      this.sun.target.updateMatrixWorld();
      const c = shadow.camera;
      c.left = c.bottom = -radius;
      c.right = c.top = radius;
      c.near = 1;
      c.far = reach * 2;
      c.updateProjectionMatrix();
      shadow.normalBias = texel * 1.1;
      shadow.bias = -0.0004;
      this.renderer.shadowMap.needsUpdate = true;
    }
    shadow.intensity = 1 - smoothstep(9000, 20_000, distance);
    // Moving vehicles are the only thing that changes the shadows while the view stands
    // still, and every other frame is enough for them.
    this.frame++;
    if (distance < 800 && this.frame % 2 === 0) this.renderer.shadowMap.needsUpdate = true;
    if (shadow.intensity === 0) this.renderer.shadowMap.needsUpdate = false;
  }

  /** Trades sharpness for smoothness on slow graphics cards. */
  private adaptResolution(dt: number): void {
    if (dt > 0.25) return; // The tab was in the background.
    this.frames++;
    this.frameTime += dt;
    if (this.frameTime < 1.5) return;
    const fps = this.frames / this.frameTime;
    this.frames = this.frameTime = 0;
    const limit = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    let next = this.pixelRatio;
    if (this.fpsBeforeDrop > 0 && fps < this.fpsBeforeDrop * 1.08) {
      // Fewer pixels did not help, for example because the browser itself limits the
      // frame rate to save power. Go back to a sharp picture and leave it alone.
      next = limit;
      this.canAdapt = false;
    } else if (fps < 45 && this.canAdapt) {
      next = Math.max(MIN_PIXEL_RATIO, this.pixelRatio * 0.8);
    }
    this.fpsBeforeDrop = next < this.pixelRatio ? fps : 0;
    if (next === this.pixelRatio) return;
    this.pixelRatio = next;
    this.renderer.setPixelRatio(next);
  }
}
