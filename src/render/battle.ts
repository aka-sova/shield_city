import {
  BoxGeometry,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Euler,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Points,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type Camera,
  type Texture,
} from 'three';
import type { GraphicsSettings } from '../settings';
import { isFollowed, type Blast, type Rocket } from '../sim/defense';
import type { Fire } from '../sim/damage';
import { interceptorAt, rocketAt, type Point } from '../sim/flight';
import { hash2, smoothstep } from '../sim/noise';
import { Random } from '../sim/random';
import type { Simulation } from '../sim/simulation';
import { convoyAt, isDisabled, isDriving, UNITS, type Unit } from '../sim/units';
import { world, worldMaterial } from './atmosphere';
import { shadedShape, type CityView } from './buildings';
import { Beams, RangeDome } from './coverage';
import { Particles, Trails } from './particles';
import { PlanningView, RangeRing, type Plan } from './planning';
import { craneGeometry, createUnitModel, lorryGeometry, unitMaterial, type UnitModel } from './units';

const MISSILES = 200;
const LORRIES = 64;
const CRANES = 8;
const RUINS = 400;
const SCARS = 200;
const COLLAPSE_TIME = 1.7;
const REBUILDING_TIME = 4;
/** Seconds after which nothing is left of a rocket's smoke. */
const SMOKE_TIME = 20;
/** Seconds that a rocket's motor burns after its launch. */
const BURN_TIME = 4;
/** Fires drawn at the same time; the closest ones win. */
const FIRES = 36;
const X = new Vector3(1, 0, 0);
const UNIT_RING = new Color(0.95, 0.72, 0.3);

/** Rubble of unit size, to be stretched over the footprint of a building. */
function rubbleGeometry(): BufferGeometry {
  const rng = new Random(321);
  return shadedShape(
    Array.from({ length: 64 }, (_, i): [BufferGeometry, number, number, number] => {
      const x = rng.range(-0.52, 0.52);
      const z = rng.range(-0.52, 0.52);
      const heap = 1 - Math.max(Math.abs(x), Math.abs(z));
      const slab = i % 3 === 0;
      const box = new BoxGeometry(slab ? 0.26 : 0.12, slab ? 0.08 : 0.22, slab ? 0.2 : 0.1)
        .applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(rng.range(-0.6, 0.6), rng.range(0, 6), rng.range(-0.6, 0.6))))
        .translate(x, heap * rng.range(0.4, 1), z);
      const shade = rng.range(0.55, 1);
      return [box, shade, shade * 0.95, shade * 0.88];
    }),
  );
}

const missileGeometry = () =>
  shadedShape([
    [new CylinderGeometry(0.5, 0.5, 0.82, 8).rotateZ(-Math.PI / 2).translate(-0.09, 0, 0), 1, 1, 1],
    [new ConeGeometry(0.5, 0.18, 8).rotateZ(-Math.PI / 2).translate(0.41, 0, 0), 0.35, 0.35, 0.35],
    [new BoxGeometry(0.12, 2.6, 0.12).translate(-0.42, 0, 0), 0.5, 0.5, 0.5],
    [new BoxGeometry(0.12, 0.12, 2.6).translate(-0.42, 0, 0), 0.5, 0.5, 0.5],
  ]);

/** Signs over tracked rockets: always the same size on screen, and never hidden. */
class Markers {
  readonly points: Points;
  private readonly position = new Float32BufferAttribute(MISSILES * 3, 3).setUsage(DynamicDrawUsage);
  private readonly look = new Float32BufferAttribute(MISSILES, 1).setUsage(DynamicDrawUsage);
  private count = 0;

  constructor() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aDanger', this.look);
    this.points = new Points(
      geometry,
      new ShaderMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
        uniforms: { uTime: world.uTime, uPixels: { value: 1 } },
        vertexShader: /* glsl */ `
          attribute float aDanger;
          uniform float uPixels;
          varying float vDanger;
          void main() {
            vec3 transformed = position;
            #include <project_vertex>
            vDanger = aDanger;
            gl_PointSize = 19.0 * uPixels;
          }`,
        fragmentShader: /* glsl */ `
          varying float vDanger;
          void main() {
            // 0: not yet known, 1: will hit something, 2: harmless, 3: seen, but the radar is busy with others.
            vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
            float d = p.x + p.y;
            float alpha = vDanger > 2.5 ? smoothstep(0.4, 0.3, length(p)) : smoothstep(0.96, 0.86, d) * smoothstep(0.62, 0.72, d);
            vec3 color = vDanger > 2.5 ? vec3(1.0, 0.7, 0.2) : vDanger > 1.5 ? vec3(0.62, 0.7, 0.76) : vDanger > 0.5 ? vec3(1.0, 0.16, 0.08) : vec3(1.0, 0.7, 0.2);
            gl_FragColor = vec4(color, alpha * (vDanger > 1.5 ? 0.55 : 1.0));
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.points.frustumCulled = false;
    this.points.renderOrder = 20;
  }

  clear(): void {
    this.count = 0;
  }

  add([x, y, z]: Point, rocket: Rocket): void {
    if (this.count === MISSILES) return;
    this.position.setXYZ(this.count, x, y, z);
    const { danger } = rocket;
    this.look.setX(this.count++, danger === null ? (isFollowed(rocket) ? 0 : 3) : danger ? 1 : 2);
  }

  finish(pixelRatio: number): void {
    (this.points.material as ShaderMaterial).uniforms.uPixels.value = pixelRatio;
    this.points.visible = this.count > 0;
    this.points.geometry.setDrawRange(0, this.count);
    this.position.needsUpdate = this.look.needsUpdate = true;
  }
}

/** Everything that fights, burns or lies in ruins. */
export class BattleView {
  readonly group = new Group();
  /** Something still changed since the last frame, such as a building or a unit. */
  hasChanged = false;
  private readonly smoke: Particles;
  private readonly fire: Particles;
  private readonly trails: Trails;
  private readonly markers = new Markers();
  private readonly missiles: InstancedMesh;
  private readonly rubble: InstancedMesh;
  private readonly scars: InstancedMesh;
  private readonly lorries: InstancedMesh;
  private readonly cranes: InstancedMesh;
  private readonly targets: InstancedMesh;
  private readonly planning: PlanningView;
  /** One for each unit. */
  private readonly rings: RangeRing[] = [];
  private readonly domes: RangeDome[] = [];
  private readonly beams = new Beams();
  private readonly models = new Map<Unit, { model: UnitModel; key: string }>();
  private seenEvents = 0;
  private seenTrees = 0;
  private lastScar = -1;
  private scarCount = 0;
  /** Buildings that fall or rise right now: from one share of their height to another. */
  private changing: { building: number; start: number; from: number; to: number; ruin: number; rubble: number }[] = [];
  /** Place of each ruin in `rubble`, the share of the building that stands, and places that are free again. */
  private readonly ruins = new Map<number, { ruin: number; standing: number; rubble: number }>();
  private readonly freeRuins: number[] = [];
  private cranesKey = '';
  private readonly matrix = new Matrix4();
  private readonly quaternion = new Quaternion();
  private readonly vector = new Vector3();
  private readonly scale = new Vector3();

  constructor(
    private readonly sim: Simulation,
    private readonly city: CityView,
    /** Clears and rebuilds the small things around a place. */
    private readonly refresh: (x: number, z: number) => void,
    noise: Texture,
  ) {
    this.smoke = new Particles('smoke', noise);
    this.fire = new Particles('fire', noise);
    this.trails = new Trails(noise);
    this.planning = new PlanningView(sim.grid, sim.terrain);
    const instanced = (geometry: BufferGeometry, material: ConstructorParameters<typeof InstancedMesh>[1], count: number) => {
      const mesh = new InstancedMesh(geometry, material, count);
      mesh.setColorAt(0, new Color(1, 1, 1));
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      return mesh;
    };
    this.missiles = instanced(
      missileGeometry(),
      worldMaterial('missile', { vertexColors: true }, { emissive: 'totalEmissiveRadiance += diffuseColor.rgb * 0.12;' }),
      MISSILES,
    );
    this.rubble = instanced(
      rubbleGeometry(),
      worldMaterial('rubble', { vertexColors: true }, { emissive: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.1 * uNight;' }),
      RUINS,
    );
    this.rubble.castShadow = this.rubble.receiveShadow = true;
    this.lorries = instanced(lorryGeometry(), unitMaterial(), LORRIES);
    this.cranes = instanced(craneGeometry(), unitMaterial(), CRANES);
    this.lorries.castShadow = this.cranes.castShadow = true;
    this.scars = instanced(
      new CircleGeometry(1, 20).rotateX(-Math.PI / 2),
      worldMaterial(
        'scar',
        { color: 0x14110e, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -12 },
        {
          vertexHead: 'varying vec2 vScar;',
          vertexMain: 'vScar = position.xz;',
          fragmentHead: 'varying vec2 vScar;',
          color: /* glsl */ `
            float r = length(vScar);
            float rays = hash21(vec2(floor(atan(vScar.y, vScar.x) * 6.0), 3.0));
            diffuseColor.a = smoothstep(0.65 + 0.35 * rays, 0.25, r) * 0.9;`,
        },
      ),
      SCARS,
    );
    this.targets = instanced(
      new CircleGeometry(1, 40).rotateX(-Math.PI / 2),
      worldMaterial(
        'target',
        { color: 0x000000, transparent: true, depthTest: false, depthWrite: false },
        {
          vertexHead: 'varying vec2 vTarget;',
          vertexMain: 'vTarget = position.xz;',
          fragmentHead: 'varying vec2 vTarget;',
          color: /* glsl */ `
            float r = length(vTarget);
            float pulse = fract(uTime * 0.9);
            diffuseColor.a = (smoothstep(0.8, 0.86, r) * smoothstep(1.0, 0.95, r)) * 0.95
              + smoothstep(0.1, 0.0, abs(r - (1.0 - pulse) * 0.8)) * 0.5 * pulse;`,
          emissive: 'totalEmissiveRadiance += vec3(1.3, 0.12, 0.06);',
        },
      ),
      MISSILES,
    );
    this.targets.renderOrder = 12;
    this.group.add(
      this.missiles,
      this.rubble,
      this.scars,
      this.targets,
      this.trails.mesh,
      this.smoke.points,
      this.fire.points,
      this.markers.points,
      this.planning.group,
      this.beams.mesh,
      this.lorries,
      this.cranes,
    );
  }

  update(
    plan: Plan | null,
    focus: ReadonlyMap<Unit, number>,
    camera: Camera,
    distance: number,
    time: number,
    graphics: GraphicsSettings,
    pixelRatio: number,
  ): void {
    this.hasChanged = false;
    const { defense, damage, forces } = this.sim;
    this.updateUnits(plan, focus, distance, time, graphics.coverage);
    this.planning.update(plan, camera, time, graphics.coverage);
    this.updateBuildings(time);
    this.updateCranes(time);

    // Fewer particles when effects are off, but everything stays visible.
    const quality = graphics.effects ? 1 : 0.35;
    this.smoke.clear();
    this.fire.clear();
    this.trails.clear();
    this.markers.clear();
    this.drawMissiles(camera, time);
    this.drawBeams(time, graphics.coverage);
    for (const blast of defense.blasts) this.drawBlast(blast, time - blast.time, quality, camera);
    const away = (f: Fire) => (f.x - camera.position.x) ** 2 + (f.z - camera.position.z) ** 2;
    [...damage.fires]
      .sort((a, b) => away(a) - away(b))
      .slice(0, graphics.effects ? FIRES : FIRES / 3)
      .forEach((fire) => this.drawFire(fire, time, quality));
    // Units that are out of action burn until somebody repairs them.
    for (const unit of forces.units) {
      if (!isDisabled(unit) || unit.isRepairing || isDriving(unit)) continue;
      const { x, y, z } = unit.spot;
      this.drawFire({ building: -1, x, y: y + 2, z, size: 7, start: time - 60, end: time + 60 }, time, quality);
    }
    this.smoke.finish(camera);
    this.fire.finish(camera);
    this.trails.finish();
    this.markers.finish(pixelRatio);
    this.updateFlash(time);
  }

  private updateUnits(plan: Plan | null, focus: ReadonlyMap<Unit, number>, distance: number, time: number, withDomes: boolean): void {
    const { forces, city, terrain } = this.sim;
    let lorries = 0;
    forces.units.forEach((unit, i) => {
      const { spot, move } = unit;
      const driving = isDriving(unit);
      const key = driving ? '' : `${spot.i},${spot.j}`;
      let entry = this.models.get(unit);
      if (!entry) {
        entry = { model: createUnitModel(unit.kind), key: '' };
        this.models.set(unit, entry);
        this.rings[i] = new RangeRing(terrain);
        this.domes[i] = new RangeDome();
        this.group.add(entry.model.group, this.rings[i].mesh, this.domes[i].mesh);
      }
      const { group } = entry.model;
      if (entry.key !== key) {
        // The small things in the street make room for it, and come back when it has left.
        if (entry.key) this.refresh(group.position.x, group.position.z);
        if (key) this.refresh(spot.x, spot.z);
        group.position.set(spot.x, spot.y + 0.1, spot.z);
        entry.key = key;
        this.hasChanged = true;
      }
      group.visible = !driving;
      entry.model.update(isDisabled(unit) || move || time < unit.readyAt ? 0 : time);
      if (driving) {
        const count = unit.kind === 'battery' ? 5 : 2;
        // Larger than life from afar, like everything that matters.
        const size = Math.min(Math.max(distance / 900, 1), 5);
        for (let n = 0; n < count && lorries < LORRIES; n++) {
          const at = convoyAt(move!, time, n * 17 * size);
          this.quaternion.setFromAxisAngle(this.vector.set(0, 1, 0), at.angle);
          this.matrix.compose(this.vector.set(at.x, at.y + 0.3, at.z), this.quaternion, this.scale.setScalar(size));
          this.lorries.setMatrixAt(lorries++, this.matrix);
        }
      }
      const { range } = UNITS[unit.kind];
      this.rings[i].hide();
      this.domes[i].hide();
      if (plan || focus.has(unit)) {
        this.rings[i].show(spot.x, spot.z, range, UNIT_RING, plan ? 0.5 : 0.8, distance);
        if (withDomes && !plan) this.domes[i].show(spot, range, UNIT_RING, focus.get(unit));
      }
    });
    this.lorries.count = lorries;
    this.lorries.instanceMatrix.needsUpdate = true;
    for (; this.seenTrees < forces.clearedTrees.length; this.seenTrees++) {
      const tree = forces.clearedTrees[this.seenTrees];
      this.city.removeTree(tree, city.trees[tree]);
    }
  }

  private updateBuildings(time: number): void {
    const { damage, city } = this.sim;
    for (; this.seenEvents < damage.events.length; this.seenEvents++) {
      const { building, damage: amount, standing, time: start } = damage.events[this.seenEvents];
      const b = city.buildings[building];
      this.city.blacken(building, b, amount);
      this.hasChanged = true;
      const ruined = this.ruins.get(building);
      if (standing < 1 && !ruined) {
        // `height` is what is left of the building.
        const ruin = this.freeRuins.pop() ?? this.rubble.count;
        if (ruin < RUINS && ruin === this.rubble.count) this.rubble.count++;
        const entry = { ruin, standing, rubble: b.height };
        this.ruins.set(building, entry);
        this.changing = this.changing.filter((c) => c.building !== building);
        this.changing.push({ building, start, from: 1, to: standing, ruin, rubble: entry.rubble });
        this.refresh(b.x, b.z);
      } else if (standing === 1 && ruined) {
        this.changing = this.changing.filter((c) => c.building !== building);
        this.changing.push({ building, start, from: ruined.standing, to: 1, ...ruined });
        this.ruins.delete(building);
        this.refresh(b.x, b.z);
      }
    }
    for (const c of this.changing) {
      const isFalling = c.to < c.from;
      const t = smoothstep(0, 1, (time - c.start) / (isFalling ? COLLAPSE_TIME : REBUILDING_TIME));
      const b = city.buildings[c.building];
      this.city.lower(c.building, b, c.from + (c.to - c.from) * (isFalling ? t * t : t));
      if (c.ruin < RUINS) {
        const heap = isFalling ? t : 1 - t;
        this.quaternion.setFromAxisAngle(this.vector.set(0, 1, 0), b.angle);
        this.matrix.compose(
          this.vector.set(b.x, b.y, b.z),
          this.quaternion,
          this.scale.set(b.width * 1.15 * (heap > 0 ? 1 : 0.001), Math.max(0.01, (c.rubble + 2.5) * 1.25 * heap), b.depth * 1.15),
        );
        this.rubble.setMatrixAt(c.ruin, this.matrix);
        this.rubble.setColorAt(c.ruin, new Color(0x9a9184).multiplyScalar(0.8 + 0.3 * b.tint));
        this.rubble.instanceMatrix.needsUpdate = this.rubble.instanceColor!.needsUpdate = true;
        if (!isFalling && t === 1) this.freeRuins.push(c.ruin);
      }
      this.hasChanged = true;
    }
    this.changing = this.changing.filter((c) => time < c.start + (c.to < c.from ? COLLAPSE_TIME : REBUILDING_TIME));
  }

  /** A crane stands beside every building that a crew repairs, and slowly turns. */
  private updateCranes(time: number): void {
    const { crews, city } = this.sim;
    const jobs = crews.jobs.slice(0, CRANES);
    jobs.forEach(({ building, start }, i) => {
      const b = city.buildings[building];
      const size = Math.min(Math.max((b.height + 14) / 30, 0.8), 5);
      const reach = b.width / 2 + 2 * size;
      this.quaternion.setFromAxisAngle(this.vector.set(0, 1, 0), b.angle + Math.PI + Math.sin((time - start) * 0.5) * 0.7);
      this.matrix.compose(
        this.vector.set(b.x + Math.cos(b.angle) * reach, b.y, b.z - Math.sin(b.angle) * reach),
        this.quaternion,
        this.scale.setScalar(size),
      );
      this.cranes.setMatrixAt(i, this.matrix);
    });
    this.cranes.count = jobs.length;
    this.cranes.instanceMatrix.needsUpdate = true;
    const key = jobs.map((j) => j.building).join();
    if (key !== this.cranesKey) this.hasChanged = true;
    this.cranesKey = key;
  }

  private drawBeams(time: number, isOn: boolean): void {
    this.beams.clear();
    for (const { path, state, ended, tracking } of isOn ? this.sim.defense.rockets : []) {
      if (!tracking) continue;
      const { x, y, z } = tracking.radar.spot;
      const target = rocketAt(path, state === 'flying' ? time : ended);
      this.beams.add([x, y + 6, z], target, time - tracking.since, tracking.until === null ? 0 : time - tracking.until);
    }
    this.beams.finish();
  }

  private drawMissiles(camera: Camera, time: number): void {
    const { rockets, interceptors } = this.sim.defense;
    let count = 0;
    let targets = 0;
    const body = (at: (t: number) => Point, length: number, width: number, color: Color, away: number) => {
      if (count === MISSILES) return;
      const [x, y, z] = at(time);
      const before = at(time - 0.08);
      this.vector.set(x - before[0], y - before[1], z - before[2]);
      if (this.vector.lengthSq() < 1e-6) this.vector.set(0, 1, 0);
      this.quaternion.setFromUnitVectors(X, this.vector.normalize());
      // Larger than life from afar, or they would be lost in the sky.
      const size = Math.min(Math.max(away / 260, 1), 16);
      this.matrix.compose(this.vector.set(x, y, z), this.quaternion, this.scale.set(length * size, width * size, width * size));
      this.missiles.setMatrixAt(count, this.matrix);
      this.missiles.setColorAt(count++, color);
    };
    const distanceTo = ([x, y, z]: Point) => camera.position.distanceTo(this.vector.set(x, y, z));

    for (const rocket of rockets) {
      const at = (t: number) => rocketAt(rocket.path, t);
      const { start } = rocket.path;
      const end = rocket.state === 'flying' ? time : Math.min(time, rocket.ended);
      if (time < start + BURN_TIME + SMOKE_TIME) this.trails.add(at, start, Math.min(end, start + BURN_TIME), time, (age) => [4 + age * 2.2, 0.75 * Math.max(0, 1 - age / SMOKE_TIME)]);
      if (rocket.state !== 'flying') continue;
      const here = at(time);
      const away = distanceTo(here);
      this.trails.add(at, Math.max(start, time - 1.5), time, time, (age) => [3, 0.5 * Math.max(0, 1 - age / 1.5)]);
      body(at, 6, 0.5, ROCKET, away);
      const burning = time < start + BURN_TIME;
      const glow = Math.max(burning ? 26 : 5, away * (burning ? 0.012 : 0.0045));
      if (burning) this.fire.add(...here, glow, 5, 2.6, 0.9, 1);
      else this.fire.add(...here, glow, 1.7, 0.5, 0.22, 0.8);
      if (rocket.detected === null) continue;
      this.markers.add(here, rocket);
      if (rocket.danger && targets < MISSILES) {
        const [x, y, z] = rocket.path.to;
        const radius = Math.max(38, distanceTo(rocket.path.to) * 0.011);
        this.quaternion.identity();
        this.matrix.compose(this.vector.set(x, y + 4, z), this.quaternion, this.scale.set(radius, 1, radius));
        this.targets.setMatrixAt(targets++, this.matrix);
      }
    }
    for (const interceptor of interceptors) {
      const { path, state } = interceptor;
      const at = (t: number) => interceptorAt(path, t);
      const isFlying = state === 'flying';
      const end = isFlying ? time : interceptor.ended;
      this.trails.add(at, path.start, end, time, (age) => [1.6 + age * 1.5, 0.85 * Math.max(0, 1 - age / 17) ** 1.4]);
      // Smoke around the launcher.
      const since = time - path.start;
      for (let i = 0; i < 9 && since < 7; i++) {
        const spin = hash2(interceptor.id, i, 401) * Math.PI * 2;
        const reach = (4 + 13 * hash2(interceptor.id, i, 402)) * (1 - Math.exp(-since * 1.8));
        this.smoke.add(
          path.from[0] + Math.cos(spin) * reach + since,
          path.from[1] - 3 + since * 1.2 * hash2(interceptor.id, i, 403),
          path.from[2] + Math.sin(spin) * reach,
          4 + since * 3.2, 0.82, 0.8, 0.77, 0.6 * Math.max(0, 1 - since / 7),
        );
      }
      if (!isFlying) continue;
      const here = at(time);
      const away = distanceTo(here);
      body(at, 3.2, 0.3, INTERCEPTOR, away);
      this.fire.add(...here, Math.max(9, away * 0.011), 5, 3.2, 1.5, 1);
    }
    this.missiles.count = count;
    this.targets.count = targets;
    this.missiles.instanceMatrix.needsUpdate = this.missiles.instanceColor!.needsUpdate = true;
    this.targets.instanceMatrix.needsUpdate = true;
  }

  private drawBlast(blast: Blast, age: number, quality: number, camera: Camera): void {
    if (age < 0) return;
    const { id, kind, x, y, z, size } = blast;
    const random = (i: number, salt: number) => hash2(id, i, 410 + salt);
    if (id > this.lastScar && kind !== 'collapse') {
      this.lastScar = id;
      if (kind === 'ground') this.addScar(x, y, z);
    }
    const inAir = kind === 'air' || kind === 'miss';
    // From afar, blasts are drawn larger, as they would be lost against the sky.
    const away = camera.position.distanceTo(this.vector.set(x, y, z));
    const power = (size / 30) * Math.min(Math.max(away / 1500, 1), inAir ? 4.5 : 2.5);
    if (kind !== 'collapse' && kind !== 'water') {
      const flash = Math.exp(-age * 7);
      if (flash > 0.02) this.fire.add(x, y, z, 170 * power * (0.5 + 0.5 * flash), 2.4 * flash, 1.7 * flash, 0.95 * flash, 1);
      for (let i = 0; i < 7 && age < 1.1; i++) {
        const [dx, dy, dz] = onSphere(random(i, 0), random(i, 1));
        const reach = 13 * power * (1 - Math.exp(-age * 6));
        const heat = 1 - age / 1.1;
        this.fire.add(x + dx * reach, y + Math.abs(dy) * reach, z + dz * reach, (14 + 24 * age) * power, 4.5 * heat, 1.9 * heat * heat, 0.5 * heat ** 3, heat);
      }
      const sparks = Math.round((22 * size * quality) / 30);
      for (let i = 0; i < sparks && age < 2.6; i++) {
        const [dx, dy, dz] = onSphere(random(i, 2), random(i, 3));
        const speed = (30 + 55 * random(i, 4)) * Math.sqrt(power);
        const travelled = (speed * (1 - Math.exp(-age * 1.3))) / 1.3;
        const height = y + (inAir ? dy : Math.abs(dy)) * travelled - 4.9 * age * age;
        const heat = Math.max(0, 1 - age / (1.2 + 1.4 * random(i, 5)));
        this.fire.add(x + dx * travelled, height, z + dz * travelled, 3.4, 3.6 * heat, 1.7 * heat, 0.5 * heat, heat);
      }
    }
    if (kind === 'water') {
      for (let i = 0; i < 16 && age < 3.4; i++) {
        const [dx, , dz] = onSphere(random(i, 0), random(i, 1));
        const up = (12 + 20 * random(i, 2)) * age - 8 * age * age;
        this.smoke.add(x + dx * 7 * age, Math.max(0, up), z + dz * 7 * age, 7 + 5 * age, 0.95, 0.98, 1, 0.8 * (1 - age / 3.4));
      }
      return;
    }
    const isDust = kind === 'collapse';
    const life = isDust ? 14 : inAir ? 11 : 9;
    const puffs = Math.max(4, Math.round((isDust ? 26 : inAir ? 11 : 15) * Math.min(1, size / 30 + 0.4) * quality));
    const fade = Math.max(0, 1 - age / life);
    for (let i = 0; i < puffs && fade > 0; i++) {
      const [dx, dy, dz] = onSphere(random(i, 6), random(i, 7));
      const spread = (isDust ? size * 1.5 : 15 * power) * (0.4 + 0.8 * random(i, 8)) * (1 - Math.exp(-age * (isDust ? 0.9 : 2)));
      const rise = isDust ? (5 + 14 * random(i, 9)) * (1 - Math.exp(-age * 0.6)) : inAir ? dy * spread : Math.abs(dy) * spread * 1.8 + age * 2.5;
      const grown = isDust ? 13 + 2.6 * age : (13 + 25 * (1 - Math.exp(-age * 0.9))) * power;
      const shade = inAir ? 0.3 + 0.3 * (1 - fade) : 0.5;
      this.smoke.add(
        x + dx * spread + age * 1.6, y + rise + (isDust ? 2 : 0), z + dz * spread + age * 0.4,
        grown, shade, shade * (inAir ? 1 : 0.88), shade * (inAir ? 1 : 0.72), 0.8 * fade * smoothstep(0, 0.25, age),
      );
    }
  }

  private drawFire(fire: Fire, time: number, quality: number): void {
    const { x, y, z, size, start, end } = fire;
    const strength = smoothstep(start, start + 3, time) * smoothstep(end, end - 25, time);
    if (strength <= 0) return;
    const seed = Math.floor(x * 7 + z * 13);
    const flames = Math.round(11 * quality) + 2;
    for (let i = 0; i < flames; i++) {
      const t = (time * (0.8 + 0.5 * hash2(seed, i, 420)) + hash2(seed, i, 421)) % 1;
      const spin = hash2(seed, i, 422) * 6.283;
      const reach = size * 0.42 * hash2(seed, i, 423) * (1 - 0.5 * t);
      const heat = (1 - t) * strength;
      this.fire.add(
        x + Math.cos(spin) * reach, y + size * 0.95 * t, z + Math.sin(spin) * reach,
        size * (0.85 - 0.5 * t), 3 * heat, 1.15 * heat * (1 - 0.4 * t), 0.24 * heat, Math.min(1, t * 6),
      );
    }
    const puffs = Math.round(15 * quality) + 1;
    for (let i = 0; i < puffs; i++) {
      const t = (time / 17 + (i + hash2(seed, i, 424) * 0.5) / puffs) % 1;
      const sway = Math.sin(i * 2.4 + time * 0.2) * 9 * t;
      this.smoke.add(
        x + 70 * t * t + 14 * t + sway, y + size * 0.6 + 150 * t ** 0.85, z + 12 * t + sway * 0.6,
        size * 0.9 + 44 * t, 0.12 + 0.2 * t, 0.115 + 0.19 * t, 0.11 + 0.18 * t,
        0.72 * (1 - t) ** 1.3 * smoothstep(0, 0.06, t) * Math.min(1, strength * 1.5),
      );
    }
  }

  private addScar(x: number, y: number, z: number): void {
    const i = this.scarCount++ % SCARS;
    this.quaternion.setFromAxisAngle(this.vector.set(0, 1, 0), i * 1.7);
    const radius = 8 + 4 * hash2(i, 0, 430);
    this.matrix.compose(this.vector.set(x, y + 0.12, z), this.quaternion, this.scale.set(radius, 1, radius));
    this.scars.setMatrixAt(i, this.matrix);
    this.scars.count = Math.min(this.scarCount, SCARS);
    this.scars.instanceMatrix.needsUpdate = true;
  }

  /** The brightest explosion or launch lights up its surroundings. */
  private updateFlash(time: number): void {
    const flash = world.uFlash.value.set(0, 0, 0, 0);
    const offer = (x: number, y: number, z: number, strength: number) => {
      if (strength > flash.w) flash.set(x, y, z, strength);
    };
    for (const { kind, x, y, z, time: start, size } of this.sim.defense.blasts) {
      const age = time - start;
      if (age >= 0 && age < 1.5 && kind !== 'collapse' && kind !== 'water') offer(x, y + 6, z, size * 0.08 * Math.exp(-age * 5));
    }
    for (const { path } of this.sim.defense.interceptors) {
      const age = time - path.start;
      if (age < 1.2) offer(path.from[0], path.from[1] + 4, path.from[2], 0.8 * (1 - age / 1.2));
    }
  }
}

const ROCKET = new Color(0.32, 0.3, 0.26);
const INTERCEPTOR = new Color(0.8, 0.8, 0.76);

function onSphere(a: number, b: number): Point {
  const y = a * 2 - 1;
  const r = Math.sqrt(1 - y * y);
  return [Math.cos(b * 6.283) * r, y, Math.sin(b * 6.283) * r];
}
