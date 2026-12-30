import type { Budget } from './budget';
import type { Damage } from './damage';

const CREWS = 3;
/** Price, and seconds of work, for a damaged and for a destroyed building. */
const DAMAGED = { price: 2, time: 10 };
const DESTROYED = { price: 6, time: 25 };

export interface Job {
  building: number;
  start: number;
  end: number;
}

/** Repairs the city for as long as the player wants and there is money for it. */
export class Crews {
  isOn = false;
  jobs: Job[] = [];

  constructor(
    private readonly damage: Damage,
    private readonly budget: Budget,
  ) {}

  private work = (building: number) => (this.damage.amount[building] >= 1 ? DESTROYED : DAMAGED);

  private get waiting(): number[] {
    return [...this.damage.broken].filter((b) => !this.jobs.some((j) => j.building === b));
  }

  /** What it costs to repair everything that nobody works on yet. */
  get price(): number {
    return this.waiting.reduce((sum, b) => sum + this.work(b).price, 0);
  }

  /** There is work to do, but no money for it. */
  get isShortOfMoney(): boolean {
    const { waiting } = this;
    return waiting.length > 0 && this.jobs.length < CREWS && waiting.every((b) => this.work(b).price > this.budget.money);
  }

  step(time: number): void {
    for (const { building, end } of this.jobs) if (time >= end) this.damage.repair(building, time);
    this.jobs = this.jobs.filter((j) => time < j.end);
    if (!this.isOn || this.jobs.length === CREWS) return;
    // The quick and cheap work comes first.
    const waiting = this.waiting.sort((a, b) => this.work(a).price - this.work(b).price);
    for (const building of waiting.slice(0, CREWS - this.jobs.length)) {
      const { price, time: duration } = this.work(building);
      if (!this.budget.spend(price)) return;
      this.damage.quench(building, time);
      this.jobs.push({ building, start: time, end: time + duration });
    }
  }
}
