import type { Vector2 } from 'three';
import type { CameraRig } from '../render/cameraRig';
import type { Plan } from '../render/planning';
import { MAGAZINE, UNITS, type UnitKind } from '../sim/defense';
import type { Obstacle } from '../sim/grid';
import type { Simulation } from '../sim/simulation';
import type { Hud } from './hud';
import type { Inspector } from './inspector';
import { describeUnit, rangeText } from './unitInfo';

const REASONS: Record<Obstacle, string> = {
  road: 'A road is in the way.',
  building: 'A building is in the way.',
  unit: 'Another unit is in the way.',
  landmark: 'This landmark must stay clear.',
  water: 'Too close to the water.',
  slope: 'The ground is too steep.',
  edge: 'Outside the area you defend.',
};
const KINDS: UnitKind[] = ['radar', 'battery'];

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const setText = (element: HTMLElement, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};

/** The player's orders: placing units and starting an attack. */
export class Command {
  /** The unit being placed, where it would stand right now. */
  plan: Plan | null = null;
  private placing: UnitKind | null = null;
  private cursor: Vector2 | null = null;
  private planKey = '';
  /** The camera shows the attack by itself until the player moves it: its `touched` count at the start. */
  private following: number | null = null;
  private readonly rows: Record<UnitKind, { name: HTMLButtonElement; state: HTMLElement; button: HTMLButtonElement }>;

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    private readonly hud: Hud,
    private readonly canvas: HTMLCanvasElement,
    private readonly inspector: Inspector,
  ) {
    this.rows = Object.fromEntries(KINDS.map((kind) => [kind, this.createRow(kind)])) as Command['rows'];
    byId('attack').onclick = () => this.startAttack();
    byId('info-move').onclick = () => {
      const { selected } = this.inspector;
      if (selected) this.begin(selected.kind);
    };
  }

  get isPlacing(): boolean {
    return this.placing !== null;
  }

  private createRow(kind: UnitKind) {
    const row = document.createElement('div');
    const name = Object.assign(document.createElement('button'), { textContent: UNITS[kind].name, className: 'name' });
    name.onclick = () => this.inspector.select(this.sim.defense.unit(kind) ?? null);
    const state = document.createElement('small');
    const text = document.createElement('div');
    text.append(name, state);
    const button = document.createElement('button');
    button.onclick = () => (this.placing === kind ? this.cancel() : this.begin(kind));
    row.append(text, button);
    byId('units').append(row);
    return { name, state, button };
  }

  begin(kind: UnitKind): void {
    if (this.sim.defense.isUnderAttack) return;
    this.placing = kind;
    this.planKey = '';
    this.canvas.classList.add('placing');
    // From space or from between the houses there is no overview of the free ground.
    const { distance } = this.rig;
    if (distance > 6500 || distance < 200) {
      const { x, z } = this.sim.defense.unit(kind)?.spot ?? this.rig;
      this.rig.flyTo({ x, z, distance: distance < 200 ? 1400 : 3900 }, 1.6);
    }
  }

  cancel(): void {
    this.placing = null;
    this.plan = null;
    this.canvas.classList.remove('placing');
  }

  /** The mouse moved to a place on the screen, in -1..1 coordinates. */
  hover(cursor: Vector2): void {
    this.cursor = cursor;
  }

  /** Esc: stops placing, or closes the information about a unit. */
  escape(): void {
    if (this.placing) this.cancel();
    else this.inspector.select(null);
  }

  /** The player clicked without dragging. */
  click(cursor: Vector2): void {
    if (!this.placing) {
      this.inspector.click(cursor);
      return;
    }
    this.cursor = cursor;
    this.updatePlan();
    if (!this.plan || this.plan.obstacle) return;
    if (this.sim.defense.place(this.placing, this.plan.spot)) this.cancel();
  }

  private startAttack(): void {
    const { defense } = this.sim;
    const battery = defense.unit('battery');
    if (!battery || !defense.startAttack(this.sim.time)) return;
    this.cancel();
    if (this.sim.speed === 0) this.hud.togglePause();
    this.watch(battery.spot.x, battery.spot.z, 5500);
    this.following = this.rig.touched;
  }

  /** Looks over a place and up into the sky where the rockets come from. */
  private watch(x: number, z: number, distance: number): void {
    const { origin } = this.sim.defense.attack!;
    const view = { x, z, distance, yaw: Math.atan2(origin.x - x, z - origin.z), tilt: -46 };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) this.rig.jumpTo(view);
    else this.rig.flyTo(view, 4);
  }

  /** Once the target is known, both it and the battery come into view. */
  private followAttack(): void {
    const { attack, rockets } = this.sim.defense;
    if (this.following === null || !attack || !rockets.some((r) => r.detected !== null)) return;
    if (this.following === this.rig.touched) {
      const { x, z } = this.sim.defense.unit('battery')!.spot;
      const { target } = attack;
      const apart = Math.hypot(target.x - x, target.z - z);
      this.watch((x + target.x) / 2, (z + target.z) / 2, Math.max(5000, apart * 0.95));
    }
    this.following = null;
  }

  private updatePlan(): void {
    const ground = this.cursor && this.rig.groundUnder(this.cursor);
    if (!this.placing || !ground) {
      this.plan = null;
      this.planKey = '';
      return;
    }
    const { distance } = this.rig;
    const key = `${this.placing},${Math.round(ground.x / 3)},${Math.round(ground.y / 3)},${Math.round(Math.log(distance) * 8)}`;
    if (key === this.planKey) return;
    this.planKey = key;
    // The farther away the camera, the harder it is to point at a single square.
    const reach = Math.min(Math.max(distance * 0.06, 25), 300);
    this.plan = { kind: this.placing, ...this.sim.defense.findSpot(this.placing, ground.x, ground.y, reach) };
  }

  update(): void {
    const { defense } = this.sim;
    if (this.placing) this.updatePlan();
    this.followAttack();
    const { isUnderAttack, attack } = defense;
    for (const kind of KINDS) {
      const { name, state, button } = this.rows[kind];
      const unit = defense.unit(kind);
      name.disabled = !unit;
      if (!unit) setText(state, rangeText(kind));
      else setText(state, kind === 'radar' ? describeUnit(unit, this.sim).status : `${defense.ammunition} of ${MAGAZINE} interceptors`);
      setText(button, this.placing === kind ? 'Cancel' : unit ? 'Move' : 'Place');
      button.disabled = isUnderAttack;
    }
    byId<HTMLButtonElement>('info-move').disabled = isUnderAttack;
    const isReady = KINDS.every((kind) => defense.unit(kind));
    const button = byId<HTMLButtonElement>('attack');
    button.disabled = !isReady || isUnderAttack;
    setText(button, isUnderAttack ? 'Under attack' : attack ? 'Next attack' : 'Start attack');
    const message = byId('message');
    const text = this.message(isReady);
    message.hidden = text === '';
    setText(message, text);
    message.classList.toggle('alert', isUnderAttack);
    message.classList.toggle('blocked', this.plan?.obstacle != null);
    this.updateReport();
  }

  private message(isReady: boolean): string {
    const { defense, time } = this.sim;
    if (this.placing) {
      if (this.plan?.obstacle) return REASONS[this.plan.obstacle];
      return `Click a green spot to place the ${UNITS[this.placing].name.toLowerCase()}. Esc cancels.`;
    }
    const { attack } = defense;
    if (attack && attack.end === null) {
      const flying = defense.rockets.filter((r) => r.state === 'flying');
      if (!flying.some((r) => r.detected !== null)) return 'Rockets launched in the south. Target not known yet.';
      const dangers = flying.filter((r) => r.danger).map((r) => r.path.start + r.path.duration - time);
      if (dangers.length === 0) return `Rockets heading for ${attack.area}`;
      return `Rockets heading for ${attack.area}. Next impact in ${Math.max(0, Math.ceil(Math.min(...dangers)))} s`;
    }
    if (attack) return '';
    return isReady ? 'Ready. Start the attack when you like.' : 'Place the radar and the battery to defend the city.';
  }

  private updateReport(): void {
    const { attack } = this.sim.defense;
    const report = byId('report');
    report.hidden = attack === null;
    if (!attack) return;
    const lines: [string, number][] = [
      ['Rockets', attack.launched],
      ['Stopped', attack.intercepted],
      ['Fell on empty ground', attack.harmless],
      ['Hit the city', attack.hits],
      ['Buildings damaged', attack.damaged.size - attack.destroyed],
      ['Buildings destroyed', attack.destroyed],
    ];
    const key = `${attack.number},${attack.end},${lines.map((l) => l[1]).join()}`;
    if (report.dataset.key === key) return;
    report.dataset.key = key;
    const title = document.createElement('h2');
    title.textContent = attack.end === null ? `Attack ${attack.number}` : `Attack ${attack.number} is over`;
    const list = document.createElement('dl');
    for (const [name, value] of lines) {
      list.append(
        Object.assign(document.createElement('dt'), { textContent: name }),
        Object.assign(document.createElement('dd'), { textContent: String(value) }),
      );
    }
    report.replaceChildren(title, list);
  }
}
