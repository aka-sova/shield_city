import {
  ACESFilmicToneMapping,
  DirectionalLight,
  Fog,
  HemisphereLight,
  PCFShadowMap,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Mesh,
  type Points,
} from 'three';
import type { Settings } from '../settings';
import type { Unit } from '../sim/defense';
import { TICK, type Simulation } from '../sim/simulation';
import { smoothstep } from '../sim/noise';
import { installWorldShaders, world } from './atmosphere';
import { BattleView } from './battle';
import { createCityView, type CityView } from './buildings';
import type { CameraRig } from './cameraRig';
import { Environment } from './environment';
import { Glow } from './glow';
import { createDistantRoads, createGrounds, createPromenade, createRiver, createSea, createTerrainMesh } from './ground';
import type { Chunks } from './instances';
import { createLandmarks, type Landmarks } from './landmarks';
import { createLights, distantLights, lampLights, pointScale, streetLamps } from './lights';
import { createNoiseTexture } from './noiseTexture';
import type { Plan } from './planning';
import { createClouds, createRain, createSky, type Rain } from './sky';
import { createBlockMesh, createRoadMesh, createStreetFurniture } from './streets';
import { createBoats, createStreetLife } from './streetLife';
import { TrafficLights, TrainView, VehicleView } from './vehicles';

const SHADOW_MAP = 2048;
const MAX_PIXEL_RATIO = 1.5;
const MIN_PIXEL_RATIO = 0.7;
const LOW_PIXEL_RATIO = 0.7;

/** Draws the current state of the simulation. It never changes that state. */
export class WorldView {
  readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly sun = new DirectionalLight();
  private readonly environment: Environment;
  private readonly glow: Glow;
  private readonly city: CityView;
  private readonly vehicles: VehicleView;
  private readonly trains: TrainView;
  private readonly trafficLights: TrafficLights;
  private readonly lamps: Points;
  private readonly beacons: Points;
  private readonly distant: Points;
  private readonly furniture: Chunks[];
  private readonly streetLife: ReturnType<typeof createStreetLife>;
  private readonly boats = createBoats();
  private readonly battle: BattleView;
  private readonly landmarks: Landmarks;
  private readonly clouds: Mesh;
  private readonly rain: Rain;
  private readonly sunDirection = new Vector3();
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
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    private readonly settings: Settings,
  ) {
    installWorldShaders();
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.pixelRatio = this.sharpest();
    this.renderer.setPixelRatio(this.pixelRatio);

    const noise = createNoiseTexture();
    this.clouds = createClouds(noise);
    this.city = createCityView(sim.city, noise);
    this.vehicles = new VehicleView(sim.traffic);
    this.trains = new TrainView(sim.trains);
    this.trafficLights = new TrafficLights(sim.traffic);
    this.landmarks = createLandmarks(sim.terrain);
    this.rain = createRain();
    this.glow = new Glow(this.renderer);
    const lamps = streetLamps(sim);
    this.lamps = createLights([...lampLights(lamps), ...this.landmarks.lights], 'dense');
    this.beacons = createLights([...this.city.beacons, ...this.landmarks.beacons], 'blinking');
    this.distant = createLights(distantLights(sim));
    this.furniture = createStreetFurniture(sim.roads, sim.terrain, lamps);
    this.streetLife = createStreetLife(sim, settings.graphics);
    this.battle = new BattleView(sim, this.city, (x, z) => this.streetLife.refresh(x, z), noise);
    const skyLight = new HemisphereLight();
    this.environment = new Environment(sim, this.sun, skyLight);
    this.scene.fog = new Fog(0);
    this.scene.add(
      createSky(),
      createTerrainMesh(sim.terrain, noise),
      createSea(sim.terrain, noise),
      createRiver(sim.terrain, noise),
      createPromenade(sim.terrain),
      createGrounds(sim.terrain, noise),
      createDistantRoads(sim.terrain, sim.roads.railway),
      createBlockMesh(sim.city, sim.terrain, noise),
      createRoadMesh(sim.roads, sim.terrain),
      this.city.group,
      ...this.vehicles.meshes,
      this.trains.mesh,
      this.trafficLights.points,
      this.lamps,
      this.beacons,
      this.distant,
      ...this.furniture.map((f) => f.group),
      this.landmarks.group,
      this.streetLife.group,
      ...this.boats,
      this.battle.group,
      this.clouds,
      this.rain.mesh,
      skyLight,
      this.sun,
      this.sun.target,
    );
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(SHADOW_MAP);
    settings.onChange(() => this.applySettings());
    this.applySettings();
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height, false);
    this.rig.resize(width, height);
    this.updateSizes();
  }

  private updateSizes(): void {
    this.glow.resize();
    const { y } = this.renderer.getDrawingBufferSize(new Vector2());
    pointScale.value = y / (2 * Math.tan((this.rig.camera.fov * Math.PI) / 360));
  }

  private sharpest(): number {
    return this.settings.graphics.sharp ? Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO) : LOW_PIXEL_RATIO;
  }

  private applySettings(): void {
    const { graphics } = this.settings;
    this.sun.castShadow = graphics.shadows;
    this.shadowKey = '';
    this.clouds.visible = graphics.clouds;
    this.lamps.visible = graphics.streetLights;
    for (const f of this.furniture) f.enabled = graphics.buildingDetails;
    this.canAdapt = true;
    this.fpsBeforeDrop = 0;
    this.frames = this.frameTime = 0;
    this.setPixelRatio(this.sharpest());
  }

  private setPixelRatio(value: number): void {
    if (value === this.pixelRatio) return;
    this.pixelRatio = value;
    this.renderer.setPixelRatio(value);
    this.updateSizes();
  }

  /** `plan` is the unit that the player is placing and `focus` holds those they look at, with how strongly to show each range. */
  render(blend: number, dt: number, plan: Plan | null = null, focus: ReadonlyMap<Unit, number> = new Map()): void {
    const { camera, distance } = this.rig;
    this.adaptResolution(dt);
    const { graphics } = this.settings;
    const { sim } = this;
    this.environment.update(Math.min(dt, 0.1));
    const { night, rain, exposure, glow } = this.environment.now;
    world.uTime.value = sim.time + blend * TICK;
    world.uEye.value.copy(camera.position);
    this.landmarks.update(world.uTime.value);
    this.city.update(camera, distance, graphics);
    for (const f of this.furniture) f.update(camera);
    this.streetLife.update(camera);
    for (const boats of this.boats) boats.visible = distance < 30_000;
    this.trains.update(distance, blend);
    this.trafficLights.update(distance, blend, sim.time, graphics.streetLights ? night : 0);
    this.rain.update(camera, graphics.raindrops ? rain : 0);
    this.vehicles.update(camera, distance, blend);
    this.battle.update(plan, focus, camera, distance, world.uTime.value, graphics, this.pixelRatio);
    if (this.battle.hasChanged) this.shadowKey = '';
    this.updateShadows(distance);
    this.renderer.toneMappingExposure = exposure;
    if (graphics.glow) this.glow.render(this.scene, camera, glow);
    else this.renderer.render(this.scene, camera);
  }

  /** Fits the shadow map around the visible part of the city. */
  private updateShadows(distance: number): void {
    if (!this.settings.graphics.shadows) return;
    const toSun = this.sunDirection.copy(world.uSunDirection.value);
    this.sunRight.crossVectors(new Vector3(0, 1, 0), toSun).normalize();
    this.sunUp.crossVectors(toSun, this.sunRight);
    // Sizes change in steps, and the map moves in whole texels, so that edges do not crawl.
    const wanted = Math.min(Math.max(distance * 1.25, 420), 9500);
    const radius = 1.3 ** Math.ceil(Math.log(wanted) / Math.log(1.3));
    const texel = (2 * radius) / SHADOW_MAP;
    const center = new Vector3(this.rig.x, 0, this.rig.z);
    const right = Math.round(center.dot(this.sunRight) / texel) * texel;
    const up = Math.round(center.dot(this.sunUp) / texel) * texel;
    const forward = center.dot(toSun);
    center
      .copy(this.sunRight)
      .multiplyScalar(right)
      .addScaledVector(this.sunUp, up)
      .addScaledVector(toSun, forward);

    const { shadow } = this.sun;
    const key = `${radius},${right},${up},${toSun.x},${toSun.y}`;
    if (key !== this.shadowKey) {
      this.shadowKey = key;
      const reach = radius * 1.5 + 700;
      this.sun.target.position.copy(center);
      this.sun.position.copy(center).addScaledVector(toSun, reach);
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
    const limit = this.sharpest();
    let next = this.pixelRatio;
    if (this.fpsBeforeDrop > 0 && fps < this.fpsBeforeDrop * 1.08) {
      // Fewer pixels did not help, for example because the browser itself limits the
      // frame rate to save power. Go back to a sharp picture and leave it alone.
      next = limit;
      this.canAdapt = false;
    } else if (fps < 45 && this.canAdapt && this.pixelRatio > MIN_PIXEL_RATIO) {
      next = Math.max(MIN_PIXEL_RATIO, this.pixelRatio * 0.8);
    }
    this.fpsBeforeDrop = next < this.pixelRatio ? fps : 0;
    this.setPixelRatio(next);
  }
}
