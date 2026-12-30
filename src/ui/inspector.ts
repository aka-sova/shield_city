import { Vector3, type Vector2 } from 'three';
import type { CameraRig } from '../render/cameraRig';
import { CELL } from '../sim/grid';
import type { Simulation } from '../sim/simulation';
import { placeOf, UNITS, type Unit } from '../sim/units';
import type { Hud, Label } from './hud';
import { describeUnit, unitName, type UnitInfo } from './unitInfo';

/** Names on the map appear from this distance; closer by, the units themselves are easy to see. */
const LABEL_DISTANCE = 900;
/** A unit is found this many pixels around its middle, however small it looks. */
const PICK_RADIUS = 15;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const create = <K extends keyof HTMLElementTagNameMap>(tag: K, textContent: string, className = '') =>
  Object.assign(document.createElement(tag), { textContent, className });

/** Tells the player about units: briefly under the mouse, in full after a click. */
export class Inspector {
  selected: Unit | null = null;
  /** The unit under the mouse, in the world or on the minimap. */
  pointed: Unit | null = null;
  /** The unit in the panel. */
  private shown: Unit | null = null;
  private cursor: Vector2 | null = null;
  private unitOnMap: Unit | null = null;
  /** Mouse position in pixels. */
  private mouse = { x: 0, y: 0 };
  private readonly labels = new Map<Unit, Label>();
  private readonly point = new Vector3();

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    private readonly hud: Hud,
    private readonly canvas: HTMLCanvasElement,
  ) {
    byId('info-close').onclick = () => this.select(null);
    byId('info-show').onclick = () => {
      if (this.selected) this.rig.flyTo({ ...this.placeOf(this.selected), distance: 260 }, 1.8);
    };
    // Far enough away to see the whole dome.
    byId('info-range').onclick = () => {
      if (this.selected) this.rig.flyTo({ ...this.placeOf(this.selected), distance: UNITS[this.selected.kind].range * 3.2 }, 1.8);
    };
  }

  /** The units whose range is shown in the world, and how strongly: a selected one stays in the background. */
  get focus(): Map<Unit, number> {
    const focus = new Map<Unit, number>();
    if (this.selected) focus.set(this.selected, 0.55);
    if (this.pointed) focus.set(this.pointed, 1);
    return focus;
  }

  select(unit: Unit | null): void {
    this.selected = unit;
  }

  /** The mouse is over the world, in -1..1 coordinates, or has left it. */
  hover(cursor: Vector2 | null): void {
    this.cursor = cursor;
    if (cursor) this.mouse = { x: (cursor.x * 0.5 + 0.5) * window.innerWidth, y: (0.5 - cursor.y * 0.5) * window.innerHeight };
  }

  /** The mouse is over a unit on the minimap, or not any more. */
  hoverOnMap(unit: Unit | null, x = 0, y = 0): void {
    this.unitOnMap = unit;
    if (unit) this.mouse = { x, y };
  }

  click(cursor: Vector2): void {
    this.select(this.unitUnder(cursor));
  }

  private placeOf(unit: Unit) {
    const { x, z } = placeOf(unit, this.sim.time);
    return { x, z };
  }

  private unitUnder(cursor: Vector2): Unit | null {
    const { innerWidth: width, innerHeight: height } = window;
    const { position, fov } = this.rig.camera;
    let best: Unit | null = null;
    let bestShare = 1;
    for (const unit of this.sim.forces.units) {
      const { x, y, z } = placeOf(unit, this.sim.time);
      const { size } = unit.spot;
      const p = this.rig.toScreen({ x, y: y + 3, z }, this.point);
      if (p.z > 1) continue;
      const away = Math.hypot(position.x - x, position.y - y, position.z - z);
      const pixelsPerMetre = height / (2 * Math.tan((fov * Math.PI) / 360) * away);
      const radius = Math.max(PICK_RADIUS, size * CELL * 0.6 * pixelsPerMetre);
      let share = Math.hypot((p.x - cursor.x) * width, (p.y - cursor.y) * height) / 2 / radius;
      if (this.isOnLabel(unit, cursor)) share = Math.min(share, 0.5);
      if (share >= bestShare || this.isHidden(unit)) continue;
      best = unit;
      bestShare = share;
    }
    return best;
  }

  private isOnLabel(unit: Unit, cursor: Vector2): boolean {
    const label = this.labels.get(unit);
    if (!label || label.element.hidden) return false;
    const { left, right, top, bottom } = label.element.firstElementChild!.getBoundingClientRect();
    const x = (cursor.x * 0.5 + 0.5) * window.innerWidth;
    const y = (0.5 - cursor.y * 0.5) * window.innerHeight;
    return x > left - 4 && x < right + 4 && y > top - 4 && y < bottom + 4;
  }

  /** Whether a building stands in front of a unit. From farther away its name shows where it is. */
  private isHidden(unit: Unit): boolean {
    if (this.rig.distance > LABEL_DISTANCE) return false;
    const spot = placeOf(unit, this.sim.time);
    const { position } = this.rig.camera;
    const away = Math.hypot(position.x - spot.x, position.z - spot.z);
    for (let d = 5; d < away - 5; d += 5) {
      const t = d / away;
      const building = this.sim.city.buildingAt(position.x + (spot.x - position.x) * t, position.z + (spot.z - position.z) * t);
      if (building && building.y + building.height > position.y + (spot.y + 6 - position.y) * t) return true;
    }
    return false;
  }

  /** `isPlacing`: the mouse is busy with a new place for a unit. */
  update(isPlacing: boolean): void {
    this.updateLabels();
    this.pointed = isPlacing ? null : (this.unitOnMap ?? (this.cursor && this.unitUnder(this.cursor)));
    this.canvas.classList.toggle('pointing', this.pointed !== null);
    this.updateTooltip();
    this.updatePanel();
  }

  private updateLabels(): void {
    for (const unit of this.sim.forces.units) {
      let label = this.labels.get(unit);
      if (!label) {
        label = this.hud.addLabel(unitName(unit), `unit ${unit.kind}`, null, LABEL_DISTANCE, 45_000);
        this.labels.set(unit, label);
      }
      const { x, y, z } = placeOf(unit, this.sim.time);
      label.position = { x, y: y + 12, z };
      label.element.classList.toggle('chosen', unit === this.selected || unit === this.pointed);
    }
  }

  private updateTooltip(): void {
    const tooltip = byId('tooltip');
    tooltip.hidden = this.pointed === null;
    if (!this.pointed) return;
    const info = describeUnit(this.pointed, this.sim);
    if (!this.isEdgeInView(this.pointed)) info.range += ', beyond this view';
    fill(tooltip, info, () => [create('b', info.name), ...summary(info), create('p', info.range, 'dim')]);
    const { offsetWidth: width, offsetHeight: height } = tooltip;
    const { x, y } = this.mouse;
    const left = x + 16 + width > window.innerWidth - 8 ? x - 16 - width : x + 16;
    const top = Math.max(8, Math.min(y + 16, window.innerHeight - height - 8));
    tooltip.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(top)}px)`;
  }

  /** Whether any of the outline of a unit's range is on screen. */
  private isEdgeInView({ kind, spot }: Unit): boolean {
    const { range } = UNITS[kind];
    for (let i = 0; i < 48; i++) {
      const angle = (i / 48) * 2 * Math.PI;
      const p = this.rig.toScreen({ x: spot.x + Math.cos(angle) * range, y: spot.y, z: spot.z + Math.sin(angle) * range }, this.point);
      if (p.z < 1 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1) return true;
    }
    return false;
  }

  private updatePanel(): void {
    const panel = byId('info');
    const isNew = this.selected !== this.shown;
    this.shown = this.selected;
    panel.hidden = this.selected === null;
    if (!this.selected) return;
    const info = describeUnit(this.selected, this.sim);
    fill(byId('info-text'), info, () => {
      const list = create('dl', '');
      for (const [name, value] of info.facts) list.append(create('dt', name), create('dd', value));
      return [create('h2', info.name), ...summary(info), create('p', `${info.range}. ${info.about}`, 'dim'), list];
    });
    // In a low window the panel may lie below the visible part of the column.
    if (isNew) panel.scrollIntoView({ block: 'nearest' });
  }
}

/** Writes new content only when the information changed. */
function fill(element: HTMLElement, info: UnitInfo, content: () => HTMLElement[]): void {
  const key = JSON.stringify(info);
  if (element.dataset.key === key) return;
  element.dataset.key = key;
  element.replaceChildren(...content());
}

function summary({ status, alert, meters }: UnitInfo): HTMLElement[] {
  return [
    create('p', status, alert ? 'warning' : ''),
    ...meters.map(({ name, value, max, isLoad, text }) => {
      const row = create('div', '', 'meter');
      const bar = create('i', '');
      bar.style.setProperty('--share', String(value / max));
      bar.classList.toggle('low', isLoad ? value >= max : value <= max * 0.25);
      row.append(create('span', name), create('span', text ?? `${value} of ${max}`), bar);
      return row;
    }),
  ];
}
