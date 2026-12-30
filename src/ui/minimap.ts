import type { CameraRig } from '../render/cameraRig';
import type { Settings } from '../settings';
import { isFollowed } from '../sim/defense';
import type { Simulation } from '../sim/simulation';
import { coastX, RIVER_END_X, RIVER_MOUTH_X, riverZ } from '../sim/terrain';
import { isDisabled, isDriving, placeOf, UNITS, type Unit, type UnitKind } from '../sim/units';
import { SETTLEMENTS } from '../sim/world';
import type { Command } from './command';
import type { Inspector } from './inspector';

/** The map covers the defended cities, with north at the top. Its size is in pixels. */
const WIDTH = 190;
const HEIGHT = 240;
const WEST = -8000;
const NORTH = -12_000;
const METRES_PER_PIXEL = 108;
/** Twice as many pixels as needed keep it crisp on every screen. */
const SHARPNESS = 2;
/** Ten times a second is enough: even a rocket needs that long for half a pixel. */
const INTERVAL = 100;
const PICK_RADIUS = 9;

/** Places far enough apart for their names. */
const NAMED = ['Herzliya', 'Tel Aviv', 'Petah Tikva', 'Holon', 'Rishon LeZion'];

const COLORS = { danger: '#ff3b1f', unknown: '#ffb733', harmless: '#a9b6c1', interceptor: '#ffffff', unit: '#f2b04a', free: '#3fe07a' };

const toMap = (x: number, z: number): [number, number] => [(x - WEST) / METRES_PER_PIXEL, (z - NORTH) / METRES_PER_PIXEL];
const fromMap = (x: number, y: number): [number, number] => [WEST + x * METRES_PER_PIXEL, NORTH + y * METRES_PER_PIXEL];

/** A small map of the whole area: units with their reach, and what the radar sees. */
export class Minimap {
  private readonly element = document.getElementById('minimap')!;
  private readonly context: CanvasRenderingContext2D;
  private drawn = -Infinity;

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    private readonly command: Command,
    private readonly inspector: Inspector,
    private readonly settings: Settings,
  ) {
    drawLand(this.addCanvas(), sim);
    this.context = this.addCanvas();
    this.attachMouse();
    const show = () => {
      this.element.hidden = !settings.graphics.minimap;
      if (this.element.hidden) inspector.hoverOnMap(null);
    };
    settings.onChange(show);
    show();
  }

  private addCanvas(): CanvasRenderingContext2D {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH * SHARPNESS;
    canvas.height = HEIGHT * SHARPNESS;
    this.element.append(canvas);
    const context = canvas.getContext('2d')!;
    context.scale(SHARPNESS, SHARPNESS);
    return context;
  }

  private attachMouse(): void {
    const { element, inspector } = this;
    const position = (e: PointerEvent): [number, number] => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return [((e.clientX - left) / width) * WIDTH, ((e.clientY - top) / height) * HEIGHT];
    };
    let isDragging = false;
    element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const at = position(e);
      // While placing, the map only moves the view: the unit goes where the player clicks in the world.
      const unit = this.command.isPlacing ? null : this.unitAt(...at);
      if (unit) {
        inspector.select(unit);
        return;
      }
      isDragging = true;
      inspector.hoverOnMap(null);
      element.setPointerCapture(e.pointerId);
      this.rig.goTo(...fromMap(...at), !matchMedia('(prefers-reduced-motion: reduce)').matches);
    });
    element.addEventListener('pointermove', (e) => {
      const at = position(e);
      if (isDragging) this.rig.goTo(...fromMap(...at), false);
      else inspector.hoverOnMap(this.unitAt(...at), e.clientX, e.clientY);
    });
    for (const name of ['pointerup', 'pointercancel'] as const) element.addEventListener(name, () => (isDragging = false));
    element.addEventListener('pointerleave', () => inspector.hoverOnMap(null));
  }

  private unitAt(x: number, y: number): Unit | null {
    let best: Unit | null = null;
    let bestDistance = PICK_RADIUS;
    for (const unit of this.sim.forces.units) {
      const at = placeOf(unit, this.sim.time);
      const [ux, uy] = toMap(at.x, at.z);
      const distance = Math.hypot(ux - x, uy - y);
      if (distance >= bestDistance) continue;
      best = unit;
      bestDistance = distance;
    }
    return best;
  }

  /** `now` is real time in milliseconds. */
  update(now: number): void {
    if (!this.settings.graphics.minimap || now - this.drawn < INTERVAL) return;
    this.drawn = now;
    this.context.clearRect(0, 0, WIDTH, HEIGHT);
    this.drawView();
    this.drawUnits();
    this.drawRockets();
  }

  /** The part of the map that the camera sees. */
  private drawView(): void {
    const { camera, distance, x, z, yaw } = this.rig;
    if (distance > 40_000) return;
    const { context } = this;
    const [tx, ty] = toMap(x, z);
    const [cx, cy] = toMap(camera.position.x, camera.position.z);
    const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    const length = Math.max(Math.hypot(tx - cx, ty - cy) * 1.7, 15);
    context.beginPath();
    context.moveTo(cx, cy);
    context.arc(cx, cy, length, yaw - Math.PI / 2 - half, yaw - Math.PI / 2 + half);
    context.closePath();
    context.fillStyle = 'rgb(255 255 255 / 12%)';
    context.strokeStyle = 'rgb(255 255 255 / 50%)';
    context.lineWidth = 1;
    context.fill();
    context.stroke();
  }

  private drawUnits(): void {
    const { plan } = this.command;
    const { selected, pointed } = this.inspector;
    for (const unit of this.sim.forces.units) {
      if (unit === plan?.unit) continue;
      const at = placeOf(unit, this.sim.time);
      if (isDriving(unit)) this.drawWay(at, unit.spot);
      // It covers nothing while it drives.
      const range = isDriving(unit) ? 0 : UNITS[unit.kind].range;
      this.drawUnit(unit.kind, at, range, isDisabled(unit) ? COLORS.danger : COLORS.unit, unit === selected || unit === pointed);
    }
    if (plan) this.drawUnit(plan.kind, plan.spot, UNITS[plan.kind].range, plan.obstacle ? COLORS.danger : COLORS.free, true);
  }

  /** Where a convoy is going. */
  private drawWay(from: { x: number; z: number }, to: { x: number; z: number }): void {
    const { context } = this;
    context.beginPath();
    context.moveTo(...toMap(from.x, from.z));
    context.lineTo(...toMap(to.x, to.z));
    context.strokeStyle = COLORS.unit;
    context.lineWidth = 1.5;
    context.setLineDash([3, 2]);
    context.stroke();
    context.setLineDash([]);
  }

  private drawUnit(kind: UnitKind, at: { x: number; z: number }, range: number, color: string, isChosen: boolean): void {
    const { context } = this;
    const [x, y] = toMap(at.x, at.z);
    context.beginPath();
    context.arc(x, y, range / METRES_PER_PIXEL, 0, 2 * Math.PI);
    context.strokeStyle = color;
    context.lineWidth = isChosen ? 1.5 : 1;
    context.globalAlpha = isChosen ? 1 : 0.55;
    context.setLineDash(kind === 'radar' ? [2, 4] : []);
    context.stroke();
    context.setLineDash([]);
    context.globalAlpha = 1;
    // The radar is a dot and the battery a square.
    context.beginPath();
    if (kind === 'radar') context.arc(x, y, 3.2, 0, 2 * Math.PI);
    else context.rect(x - 3.5, y - 3.5, 7, 7);
    context.strokeStyle = isChosen ? '#fff' : '#17130a';
    context.lineWidth = isChosen ? 3 : 2;
    context.stroke();
    context.fillStyle = color;
    context.fill();
  }

  /** Rockets appear once the radar has found them, in the colours of their signs in the sky. */
  private drawRockets(): void {
    const { context } = this;
    const { rockets, interceptors } = this.sim.defense;
    const tracked = rockets.filter((r) => r.state === 'flying' && r.detected !== null);
    const dangers = tracked.filter((r) => r.danger);
    context.lineWidth = 1;
    context.strokeStyle = COLORS.danger;
    for (const { position, path } of dangers) {
      const [tx, ty] = toMap(path.to[0], path.to[2]);
      context.globalAlpha = 0.45;
      context.beginPath();
      context.moveTo(...toMap(position[0], position[2]));
      context.lineTo(tx, ty);
      context.stroke();
      context.globalAlpha = 1;
      context.beginPath();
      context.arc(tx, ty, 3, 0, 2 * Math.PI);
      context.stroke();
    }
    context.fillStyle = COLORS.interceptor;
    for (const { state, path } of interceptors) {
      if (state !== 'flying') continue;
      const share = (this.sim.time - path.start) / path.duration;
      const [x, y] = toMap(path.from[0] + (path.to[0] - path.from[0]) * share, path.from[2] + (path.to[2] - path.from[2]) * share);
      context.fillRect(x - 1, y - 1, 2, 2);
    }
    for (const rocket of [...tracked.filter((r) => !r.danger), ...dangers]) {
      const { position, danger } = rocket;
      const [mx, my] = toMap(position[0], position[2]);
      // Those that are still outside the map wait at its edge.
      const x = Math.min(Math.max(mx, 4), WIDTH - 4);
      const y = Math.min(Math.max(my, 4), HEIGHT - 4);
      // Small while harmless, or while the radar has no time for it.
      const r = danger === false || !isFollowed(rocket) ? 2.5 : 4;
      context.beginPath();
      context.moveTo(x, y - r);
      context.lineTo(x + r, y);
      context.lineTo(x, y + r);
      context.lineTo(x - r, y);
      context.closePath();
      context.fillStyle = danger === null ? COLORS.unknown : danger ? COLORS.danger : COLORS.harmless;
      context.fill();
    }
  }
}

/** Coast, river, city blocks and main roads. Drawn once, as they never change. */
function drawLand(context: CanvasRenderingContext2D, { city, roads }: Simulation): void {
  context.fillStyle = '#12303f';
  context.fillRect(0, 0, WIDTH, HEIGHT);

  context.beginPath();
  context.moveTo(WIDTH, 0);
  for (let y = 0; y <= HEIGHT; y++) {
    const [, z] = fromMap(0, y);
    context.lineTo(toMap(coastX(z), z)[0], y);
  }
  context.lineTo(WIDTH, HEIGHT);
  context.closePath();
  context.fillStyle = '#2b3529';
  context.fill();

  for (const { corners, district } of city.blocks) {
    context.beginPath();
    for (const [x, z] of corners) context.lineTo(...toMap(x, z));
    context.closePath();
    context.fillStyle = district === 'park' ? '#4f7a45' : district === 'towers' ? '#a3aebb' : '#7a858c';
    context.fill();
  }

  context.beginPath();
  for (let x = RIVER_MOUTH_X; x < RIVER_END_X; x += 200) context.lineTo(...toMap(x, riverZ(x)));
  context.strokeStyle = '#2f6d8c';
  context.lineWidth = 1.2;
  context.stroke();

  context.beginPath();
  for (const { a, b, kind } of roads.edges) {
    if (kind !== 'highway' && kind !== 'ayalon') continue;
    context.moveTo(...toMap(roads.nodes[a].x, roads.nodes[a].z));
    context.lineTo(...toMap(roads.nodes[b].x, roads.nodes[b].z));
  }
  context.strokeStyle = '#a8a294';
  context.lineWidth = 0.8;
  context.stroke();

  context.font = '600 9px Bahnschrift, "Segoe UI", sans-serif';
  context.textAlign = 'center';
  context.fillStyle = 'rgb(255 255 255 / 80%)';
  context.strokeStyle = 'rgb(11 16 22 / 70%)';
  context.lineWidth = 2.5;
  context.lineJoin = 'round';
  for (const { name, x, z } of SETTLEMENTS.filter((s) => NAMED.includes(s.name))) {
    const [mx, my] = toMap(x, z);
    context.strokeText(name, mx, my + 3);
    context.fillText(name, mx, my + 3);
  }
}
