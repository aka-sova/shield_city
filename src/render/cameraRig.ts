import { MathUtils, PerspectiveCamera, Vector2, Vector3 } from 'three';
import { clamp, lerp, smoothstep } from '../sim/noise';
import type { Simulation } from '../sim/simulation';
import { PLANET_RADIUS } from '../sim/world';
import { curvatureDrop } from './atmosphere';

export const MIN_DISTANCE = 45;
export const MAX_DISTANCE = 130_000;
const TALLEST_ROOF = 330;

/** Default viewing angle in degrees below the horizontal, by distance from the ground. */
const PITCH_PROFILE: [distance: number, pitch: number][] = [
  [45, 15],
  [300, 27],
  [2000, 38],
  [12_000, 45],
  [45_000, 41],
  [130_000, 35],
];

function defaultPitch(distance: number): number {
  for (let i = 1; i < PITCH_PROFILE.length; i++) {
    const [d1, p1] = PITCH_PROFILE[i];
    const [d0, p0] = PITCH_PROFILE[i - 1];
    if (distance <= d1) return lerp(p0, p1, smoothstep(Math.log(d0), Math.log(d1), Math.log(distance)));
  }
  return PITCH_PROFILE[PITCH_PROFILE.length - 1][1];
}

export interface View {
  x: number;
  z: number;
  distance: number;
  yaw?: number;
  /** Change to the default viewing angle, in degrees; as low as possible at most. */
  tilt?: number;
}

interface Flight {
  from: Required<View>;
  to: Required<View>;
  elapsed: number;
  duration: number;
}

/**
 * A camera that looks at a point on the ground from a distance between a street
 * corner and space. Zooming and dragging keep the ground under the cursor fixed.
 */
export class CameraRig {
  readonly camera = new PerspectiveCamera(48, 1, 1, 1000);
  x = 0;
  z = 0;
  distance = MAX_DISTANCE;
  /** Compass direction of view in radians; 0 looks north. */
  yaw = 0;
  /** The player's adjustment to the default viewing angle, in degrees. */
  tilt = 0;
  /** Counts how often the player took over the camera. */
  touched = 0;
  private targetDistance = MAX_DISTANCE;
  private zoomAnchor: { ground: Vector2; cursor: Vector2 } | null = null;
  private dragAnchor: Vector2 | null = null;
  private flight: Flight | null = null;
  private groundY = 0;
  private lift = 0;
  private readonly ray = new Vector3();

  constructor(private readonly sim: Simulation) {}

  get altitude(): number {
    return this.camera.position.y;
  }

  resize(width: number, height: number): void {
    this.camera.aspect = width / height;
    this.place();
  }

  jumpTo(view: View): void {
    this.flight = null;
    this.zoomAnchor = null;
    this.x = view.x;
    this.z = view.z;
    this.yaw = view.yaw ?? this.yaw;
    this.distance = this.targetDistance = view.distance;
    this.tilt = this.allowedTilt(view);
    this.groundY = this.groundAt(view.x, view.z);
    this.lift = this.liftNeeded();
    this.place();
  }

  flyTo(view: View, duration = 2.6): void {
    this.zoomAnchor = null;
    this.dragAnchor = null;
    const { x, z, distance, yaw, tilt } = this;
    const turn = view.yaw === undefined ? 0 : MathUtils.euclideanModulo(view.yaw - yaw + Math.PI, 2 * Math.PI) - Math.PI;
    this.flight = {
      from: { x, z, distance, yaw, tilt },
      to: { x: view.x, z: view.z, distance: view.distance, yaw: yaw + turn, tilt: this.allowedTilt(view) },
      elapsed: 0,
      duration,
    };
  }

  /** Zooms by a factor; the ground at `cursor` (in -1..1 screen coordinates) stays in place. */
  zoom(factor: number, cursor: Vector2 | null): void {
    this.takeControl();
    this.targetDistance = clamp(this.targetDistance * factor, MIN_DISTANCE, MAX_DISTANCE);
    const ground = cursor && this.groundUnder(cursor);
    this.zoomAnchor = cursor && ground ? { ground, cursor: cursor.clone() } : null;
  }

  startDrag(cursor: Vector2): void {
    this.takeControl();
    this.zoomAnchor = null;
    this.targetDistance = this.distance;
    this.dragAnchor = this.groundUnder(cursor);
  }

  drag(cursor: Vector2, dx: number, dy: number): void {
    if (this.dragAnchor) this.holdGround(this.dragAnchor, cursor);
    else this.pan(-dx * this.distance, dy * this.distance);
  }

  endDrag(): void {
    this.dragAnchor = null;
  }

  /** Moves right and forward, in metres. */
  pan(right: number, forward: number): void {
    this.takeControl();
    this.zoomAnchor = null;
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    this.x += right * cos + forward * sin;
    this.z += right * sin - forward * cos;
    this.keepInBounds();
  }

  rotate(yaw: number, tiltDegrees: number): void {
    this.takeControl();
    this.zoomAnchor = null;
    this.yaw += yaw;
    const base = defaultPitch(this.distance);
    this.tilt = clamp(this.tilt + tiltDegrees, this.lowestPitch() - this.lookUp() - base, 88 - base);
  }

  update(dt: number): void {
    if (this.flight) {
      const f = this.flight;
      f.elapsed += dt;
      const t = smoothstep(0, 1, f.elapsed / f.duration);
      this.distance = Math.exp(lerp(Math.log(f.from.distance), Math.log(f.to.distance), t));
      // Move sideways while high up: the point we zoom to stays steady on screen.
      const change = f.to.distance - f.from.distance;
      const travelled = change / f.from.distance;
      const s =
        Math.abs(travelled) > 0.5 ? (this.distance - f.from.distance) / change : t;
      this.x = lerp(f.from.x, f.to.x, s);
      this.z = lerp(f.from.z, f.to.z, s);
      this.yaw = lerp(f.from.yaw, f.to.yaw, t);
      this.tilt = lerp(f.from.tilt, f.to.tilt, t);
      this.targetDistance = this.distance;
      if (f.elapsed >= f.duration) this.flight = null;
    } else if (this.distance !== this.targetDistance) {
      const ratio = this.targetDistance / this.distance;
      this.distance =
        Math.abs(ratio - 1) < 0.0005 ? this.targetDistance : this.distance * Math.pow(ratio, 1 - Math.exp(-dt * 8));
    }
    this.keepInBounds();
    const ease = 1 - Math.exp(-dt * 6);
    this.groundY += (this.groundAt(this.x, this.z) - this.groundY) * ease;
    this.lift += (this.liftNeeded() - this.lift) * ease;
    this.place();
    if (this.zoomAnchor) {
      this.holdGround(this.zoomAnchor.ground, this.zoomAnchor.cursor);
      if (this.distance === this.targetDistance) this.zoomAnchor = null;
    }
  }

  /** Where the view through a screen point meets the curved ground, unless that is far away. */
  groundUnder(cursor: Vector2): Vector2 | null {
    const { position } = this.camera;
    const dir = this.ray.set(cursor.x, cursor.y, 0.5).unproject(this.camera).sub(position).normalize();
    const a = (dir.x * dir.x + dir.z * dir.z) / (2 * PLANET_RADIUS);
    const c = position.y - this.groundY;
    const root = dir.y * dir.y - 4 * a * c;
    if (dir.y >= 0 || root < 0) return null;
    // Numerically stable form of the nearer solution of a*t^2 + dir.y*t + c = 0.
    const t = (2 * c) / (-dir.y + Math.sqrt(root));
    return t < this.distance * 3.2 ? new Vector2(position.x + dir.x * t, position.z + dir.z * t) : null;
  }

  /** Where a place appears on screen: x and y in -1..1, z above 1 if it is behind the camera. */
  toScreen({ x, y, z }: { x: number; y: number; z: number }, out: Vector3): Vector3 {
    const { position } = this.camera;
    const drop = curvatureDrop(Math.hypot(x - position.x, z - position.z));
    return out.set(x, y - drop, z).project(this.camera);
  }

  /** The player asked to look at another place, without turning or zooming. */
  goTo(x: number, z: number, smoothly: boolean): void {
    this.takeControl();
    this.dragAnchor = null;
    // From space the whole map is in view already, so come closer.
    const view = { x, z, distance: Math.min(this.distance, 12_000), yaw: this.yaw, tilt: this.tilt };
    // Close to the ground, a flight would lead through the houses.
    if (smoothly && this.distance > 400) this.flyTo(view, 0.7);
    else this.jumpTo(view);
  }

  private holdGround(ground: Vector2, cursor: Vector2): void {
    const now = this.groundUnder(cursor);
    if (!now) return;
    this.x += ground.x - now.x;
    this.z += ground.y - now.y;
    this.keepInBounds();
    this.place();
  }

  private allowedTilt({ tilt = 0, distance }: View): number {
    return Math.max(tilt, this.lowestPitch(distance) - this.lookUp(distance) - defaultPitch(distance));
  }

  private takeControl(): void {
    this.touched++;
    this.flight = null;
  }

  private lowestPitch(distance = this.distance): number {
    return lerp(5, 24, smoothstep(Math.log(1500), Math.log(60_000), Math.log(distance)));
  }

  /** How far the view can turn up into the sky once the camera is as low as it gets, in degrees. */
  private lookUp(distance = this.distance): number {
    return lerp(32, 0, smoothstep(Math.log(9000), Math.log(30_000), Math.log(distance)));
  }

  private keepInBounds(): void {
    // The higher the camera, the closer it stays to the city, so it is easy to find again.
    const limit = lerp(21_000, 5000, smoothstep(20_000, 110_000, this.distance));
    const r = Math.hypot(this.x, this.z);
    if (r <= limit) return;
    this.x *= limit / r;
    this.z *= limit / r;
  }

  private groundAt(x: number, z: number): number {
    return Math.max(0, this.sim.terrain.heightAt(x, z));
  }

  private offset(): Vector3 {
    const base = defaultPitch(this.distance);
    const pitch = MathUtils.degToRad(clamp(base + this.tilt, this.lowestPitch(), 88));
    const flat = Math.cos(pitch) * this.distance;
    return new Vector3(-Math.sin(this.yaw) * flat, Math.sin(pitch) * this.distance, Math.cos(this.yaw) * flat);
  }

  /** How much the camera must rise to clear the hills and roofs around it. */
  private liftNeeded(): number {
    const offset = this.offset();
    const y = this.groundY + offset.y;
    let clear = 0;
    for (const [dx, dz] of [[0, 0], [5, 5], [-5, 5], [5, -5], [-5, -5]]) {
      const x = this.x + offset.x + dx;
      const z = this.z + offset.z + dz;
      const building = y < TALLEST_ROOF ? this.sim.city.buildingAt(x, z) : undefined;
      clear = Math.max(clear, building ? building.y + building.height + 6 : this.groundAt(x, z) + 4);
    }
    return Math.max(0, clear - y);
  }

  private place(): void {
    const { camera } = this;
    const offset = this.offset();
    camera.position.set(this.x + offset.x, this.groundY + offset.y + this.lift, this.z + offset.z);
    const away = Math.hypot(offset.x, offset.z);
    camera.lookAt(this.x, this.groundY - curvatureDrop(away), this.z);
    const up = this.lowestPitch() - defaultPitch(this.distance) - this.tilt;
    if (up > 0) camera.rotateX(MathUtils.degToRad(Math.min(up, this.lookUp())));
    // A 24-bit depth buffer cannot span 1 m to 500 km. As nothing is close to the
    // camera once it is above the rooftops, the near plane moves away with altitude.
    const height = camera.position.y;
    camera.near = clamp((height - TALLEST_ROOF) * 0.2, 0.8, 8000);
    camera.far = Math.sqrt(2 * PLANET_RADIUS * height) * 1.25 + 90_000;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
}
