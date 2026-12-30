import type { Vector2 } from 'three';
import type { CameraRig } from '../render/cameraRig';
import type { Plan } from '../render/planning';
import { INTERCEPTOR_PRICE } from '../sim/budget';
import { GOAL } from '../sim/campaign';
import type { Obstacle } from '../sim/grid';
import type { Simulation } from '../sim/simulation';
import { isWorking, MAGAZINE, repairPrice, UNITS, type Unit, type UnitKind } from '../sim/units';
import type { Hud, Label } from './hud';
import type { Inspector } from './inspector';
import { describeUnit, moneyText, rangeText, unitName } from './unitInfo';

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
const button = (id: string) => byId<HTMLButtonElement>(id);
const setText = (element: HTMLElement, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};
/** "Azor", "Azor and Holon", "Azor, Holon and Bat Yam". */
const listOf = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The player's orders: buying, moving, loading and repairing, and when the next attack may come. */
export class Command {
  /** The unit being placed, where it would stand right now. */
  plan: Plan | null = null;
  /** What the player places: a new unit, or one that moves. */
  private placing: { kind: UnitKind; unit: Unit | null } | null = null;
  private cursor: Vector2 | null = null;
  private planKey = '';
  /** The camera shows the first attack by itself until the player moves it: its `touched` count at the start. */
  private following: number | null = null;
  private readonly rows: Record<UnitKind, { count: HTMLElement; buy: HTMLButtonElement; chips: HTMLElement }>;
  private readonly chips = new Map<Unit, HTMLButtonElement>();
  /** Marks the chosen place from far away, where the squares are too small to see. */
  private readonly pin: Label;
  /** The end of the game that the player has already seen. */
  private seenOutcome: Simulation['campaign']['outcome'] = null;

  constructor(
    private readonly sim: Simulation,
    private readonly rig: CameraRig,
    private readonly hud: Hud,
    private readonly canvas: HTMLCanvasElement,
    private readonly inspector: Inspector,
  ) {
    this.rows = { radar: this.createRow('radar'), battery: this.createRow('battery') };
    this.pin = hud.addLabel('', 'unit plan', null, 250, Infinity);
    const { forces, crews } = sim;
    const withSelected = (order: (unit: Unit) => void) => () => {
      if (inspector.selected) order(inspector.selected);
    };
    button('attack').onclick = () => this.startAttack();
    button('load-all').onclick = () => {
      for (const unit of forces.of('battery')) if (!unit.isLoading) forces.setLoading(unit, true, sim.time);
    };
    button('repair-city').onclick = () => (crews.isOn = !crews.isOn);
    button('info-move').onclick = withSelected((unit) =>
      this.placing?.unit === unit ? this.cancel() : this.begin(unit.kind, unit),
    );
    button('info-load').onclick = withSelected((unit) => forces.setLoading(unit, !unit.isLoading, sim.time));
    button('info-repair').onclick = withSelected((unit) => forces.repair(unit));
    button('outcome-continue').onclick = () => (byId('outcome').hidden = true);
    button('outcome-restart').onclick = () => location.reload();
  }

  get isPlacing(): boolean {
    return this.placing !== null;
  }

  private createRow(kind: UnitKind) {
    const row = document.createElement('div');
    row.className = 'kind';
    const text = document.createElement('div');
    const count = document.createElement('small');
    text.append(Object.assign(document.createElement('b'), { textContent: UNITS[kind].name }), count);
    const buy = document.createElement('button');
    buy.onclick = () => (this.placing && !this.placing.unit && this.placing.kind === kind ? this.cancel() : this.begin(kind));
    row.append(text, buy);
    const chips = document.createElement('div');
    chips.className = 'chips';
    byId('units').append(row, chips);
    return { count, buy, chips };
  }

  /** Starts to choose a place for a new unit, or for one that moves. The camera stays where it is. */
  begin(kind: UnitKind, unit: Unit | null = null): void {
    if (unit ? !this.canMove(unit) : !this.sim.forces.canAfford(kind)) return;
    this.placing = { kind, unit };
    this.planKey = '';
    this.canvas.classList.add('placing');
  }

  private canMove(unit: Unit): boolean {
    return !unit.move && this.sim.time >= unit.readyAt;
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
    const { forces, time } = this.sim;
    const { kind, unit } = this.placing;
    if (unit ? forces.move(unit, this.plan.spot, time) : forces.buy(kind, this.plan.spot, time)) this.cancel();
  }

  private startAttack(): void {
    const { campaign, time, defense, forces } = this.sim;
    if (!campaign.startAttack(time)) return;
    this.cancel();
    if (this.sim.speed === 0) this.hud.togglePause();
    // The first attack is shown to the player; later the view is theirs.
    if (defense.attack!.number > 1) return;
    const { x, z } = forces.of('battery')[0].spot;
    this.watch(x, z, 5500);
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
      const { x, z } = this.sim.forces.of('battery')[0].spot;
      const [target] = attack.areas;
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
    const key = `${Math.round(ground.x / 3)},${Math.round(ground.y / 3)},${Math.round(Math.log(distance) * 8)}`;
    if (key === this.planKey) return;
    this.planKey = key;
    // The farther away the camera, the harder it is to point at a single square.
    const reach = Math.min(Math.max(distance * 0.06, 25), 600);
    this.plan = { ...this.placing, ...this.sim.forces.findSpot(this.placing.kind, ground.x, ground.y, reach) };
  }

  update(): void {
    if (this.placing) this.updatePlan();
    this.updatePin();
    this.followAttack();
    this.updateStatus();
    this.updateUnits();
    this.updateOrders();
    this.updateMessage();
    this.updateReport();
    this.updateOutcome();
  }

  private updatePin(): void {
    const { plan, pin } = this;
    pin.position = plan && { x: plan.spot.x, y: plan.spot.y + 12, z: plan.spot.z };
    if (!plan) return;
    setText(pin.element.firstElementChild as HTMLElement, plan.unit ? unitName(plan.unit) : UNITS[plan.kind].name);
    pin.element.classList.toggle('blocked', plan.obstacle !== null);
  }

  private updateStatus(): void {
    const { budget, campaign } = this.sim;
    setText(byId('money'), moneyText(budget.money));
    const strength = Math.ceil(campaign.strength);
    setText(byId('strength'), `${strength}%`);
    const bar = byId('strength-bar');
    bar.style.setProperty('--share', String(strength / 100));
    bar.classList.toggle('low', strength <= 40);
  }

  private updateUnits(): void {
    const { forces, time } = this.sim;
    for (const kind of KINDS) {
      const { count, buy, chips } = this.rows[kind];
      const isBuying = this.placing?.kind === kind && !this.placing.unit;
      setText(count, rangeText(kind));
      setText(buy, isBuying ? 'Cancel' : `Buy ${moneyText(UNITS[kind].price)}`);
      buy.disabled = !isBuying && !forces.canAfford(kind);
      const isReserved = buy.disabled && this.sim.budget.money >= UNITS[kind].price;
      buy.title = isReserved ? 'Keep enough money for the other kind of unit first' : '';
      const units = forces.of(kind);
      chips.hidden = units.length === 0;
      for (const unit of units) {
        let chip = this.chips.get(unit);
        if (!chip) {
          chip = document.createElement('button');
          chip.onclick = () => this.inspector.select(this.inspector.selected === unit ? null : unit);
          this.chips.set(unit, chip);
          chips.append(chip);
        }
        const { status, alert } = describeUnit(unit, this.sim);
        setText(chip, kind === 'battery' ? `${unit.number}: ${unit.ammunition}/${MAGAZINE}` : String(unit.number));
        chip.title = chip.ariaLabel = `${unitName(unit)}: ${status}`;
        chip.classList.toggle('alert', alert);
        chip.classList.toggle('busy', !alert && (unit.isLoading || !isWorking(unit, time)));
        chip.classList.toggle('chosen', unit === this.inspector.selected);
      }
    }
  }

  private updateOrders(): void {
    const { forces, crews, damage, budget, campaign, defense, time } = this.sim;
    const batteries = forces.of('battery');
    const missing = batteries.reduce((sum, u) => sum + MAGAZINE - u.ammunition, 0);
    const canLoad = (u: Unit) => u.ammunition < MAGAZINE && !u.isLoading && isWorking(u, time) && budget.money >= INTERCEPTOR_PRICE;
    const loadAll = button('load-all');
    loadAll.hidden = batteries.length === 0;
    loadAll.disabled = !batteries.some(canLoad);
    const isLoading = batteries.some((u) => u.isLoading);
    setText(
      loadAll,
      missing === 0 ? 'Batteries are full' : `${loadAll.disabled && isLoading ? 'Loading' : 'Load'} ${missing} interceptors, ${moneyText(missing * INTERCEPTOR_PRICE)}`,
    );

    const repairCity = button('repair-city');
    repairCity.ariaPressed = String(crews.isOn);
    const broken = damage.broken.size;
    const buildings = `${broken} building${broken === 1 ? '' : 's'}`;
    setText(
      repairCity,
      crews.isOn
        ? broken === 0
          ? 'Repair crews are waiting'
          : crews.isShortOfMoney
            ? 'Repairs wait for money'
            : `Repairing ${buildings}, stop`
        : broken === 0
          ? 'Send repair crews'
          : `Repair ${buildings}, ${moneyText(crews.price)}`,
    );

    const attack = button('attack');
    attack.disabled = !campaign.isReady;
    const number = (defense.attack?.number ?? 0) + 1;
    const bonus = campaign.earlyBonus(time);
    setText(
      attack,
      defense.isUnderAttack
        ? `Attack ${number - 1} of ${Math.max(GOAL, number - 1)}`
        : number === 1
          ? 'Start the first attack'
          : bonus > 0
            ? `Attack ${number} now, +${moneyText(bonus)}`
            : `Attack ${number} now`,
    );

    const { selected } = this.inspector;
    if (!selected) return;
    const isMoving = this.placing?.unit === selected;
    const move = button('info-move');
    setText(move, isMoving ? 'Cancel' : 'Move');
    move.disabled = !isMoving && !this.canMove(selected);
    const load = button('info-load');
    load.hidden = selected.kind !== 'battery';
    load.disabled = !selected.isLoading && !canLoad(selected);
    const empty = MAGAZINE - selected.ammunition;
    setText(load, selected.isLoading ? 'Stop loading' : empty === 0 ? 'Full' : `Load ${empty}, ${moneyText(empty * INTERCEPTOR_PRICE)}`);
    const repair = button('info-repair');
    repair.hidden = selected.health === 1;
    repair.disabled = selected.isRepairing || selected.move !== null || budget.money < repairPrice(selected);
    setText(repair, selected.isRepairing ? 'Repairing' : `Repair, ${moneyText(repairPrice(selected))}`);
  }

  private updateMessage(): void {
    const message = byId('message');
    const text = this.message();
    message.hidden = text === '';
    setText(message, text);
    message.classList.toggle('alert', this.sim.defense.isUnderAttack && !this.placing);
    message.classList.toggle('blocked', this.plan?.obstacle != null);
  }

  private message(): string {
    const { defense, forces, campaign, time } = this.sim;
    if (this.placing) {
      if (this.plan?.obstacle) return REASONS[this.plan.obstacle];
      const { kind, unit } = this.placing;
      return unit
        ? `Click a green spot to send ${unitName(unit)} there. Esc cancels.`
        : `Click a green spot to place the ${UNITS[kind].name.toLowerCase()}. Esc cancels.`;
    }
    const { attack } = defense;
    if (attack && attack.end === null) {
      const flying = defense.rockets.filter((r) => r.state === 'flying');
      if (!flying.some((r) => r.detected !== null)) return 'Rockets launched in the south. Target not known yet.';
      const dangers = flying.filter((r) => r.danger).map((r) => r.path.start + r.path.duration - time);
      const heading = `Rockets heading for ${listOf(attack.areas.map((a) => a.name))}`;
      return dangers.length === 0 ? heading : `${heading}. Next impact in ${Math.max(0, Math.ceil(Math.min(...dangers)))} s`;
    }
    if (campaign.nextAttack !== null) {
      const left = `Next attack in ${Math.max(0, Math.ceil(campaign.nextAttack - time))} s`;
      const spotted = forces.units.filter((u) => u.isSpotted && !u.move);
      if (spotted.length === 0) return left;
      return `${left}. The enemy knows where ${listOf(spotted.map(unitName))} ${spotted.length === 1 ? 'stands' : 'stand'}.`;
    }
    if (attack) return '';
    return campaign.isReady ? 'Ready. Start the first attack when you like.' : 'Buy a radar and a battery to defend the city.';
  }

  private updateReport(): void {
    const { defense, campaign } = this.sim;
    const { attack } = defense;
    const report = byId('report');
    report.hidden = attack === null;
    if (!attack) return;
    const isOver = attack.end !== null;
    const lines: [string, number | string][] = [
      ['Rockets', attack.launched],
      ['Stopped', attack.intercepted],
      ['Fell on empty ground', attack.harmless],
      ['Hit the city', attack.hits],
      ['Buildings damaged', attack.damaged.size - attack.destroyed],
      ['Buildings destroyed', attack.destroyed],
      ...(attack.units.size > 0 ? [['Units hit', attack.units.size] as [string, number]] : []),
      ['Paid for rockets', moneyText(attack.earned)],
      ...(isOver && campaign.grant > 0 ? [['Paid for holding out', moneyText(campaign.grant)] as [string, string]] : []),
    ];
    const key = `${attack.number},${attack.end},${lines.join()}`;
    if (report.dataset.key === key) return;
    report.dataset.key = key;
    const title = document.createElement('h2');
    title.textContent = isOver ? `Attack ${attack.number} is over` : `Attack ${attack.number}`;
    const list = document.createElement('dl');
    for (const [name, value] of lines) {
      list.append(
        Object.assign(document.createElement('dt'), { textContent: name }),
        Object.assign(document.createElement('dd'), { textContent: String(value) }),
      );
    }
    report.replaceChildren(title, list);
  }

  /** Tells the player once that the game is won or lost. */
  private updateOutcome(): void {
    const { campaign, defense, forces } = this.sim;
    const { outcome } = campaign;
    if (outcome === this.seenOutcome) return;
    this.seenOutcome = outcome;
    this.cancel();
    const stopped = forces.units.reduce((sum, u) => sum + u.stopped, 0);
    const attacks = defense.attack?.number ?? 0;
    const isLost = outcome === 'lost';
    byId('outcome').classList.toggle('lost', isLost);
    setText(byId('outcome-title'), isLost ? 'The city has fallen' : 'You held the city');
    setText(
      byId('outcome-text'),
      isLost
        ? `Too much of it lies in ruins after ${attacks} attack${attacks === 1 ? '' : 's'}. Your batteries stopped ${stopped} rockets.`
        : `It stands at ${Math.ceil(campaign.strength)}% after ${attacks} attacks. Your batteries stopped ${stopped} rockets. The attacks go on if you want to see how long you last.`,
    );
    button('outcome-continue').hidden = isLost;
    byId('outcome').hidden = false;
  }
}
