import type { Budget } from './budget';
import type { Damage } from './damage';
import type { Defense } from './defense';
import type { Forces } from './units';

/** Attacks to survive. The player may go on after that. */
export const GOAL = 12;
/** Seconds between the end of an attack and the next one. */
const PREPARATION = 100;
/** Paid after every attack: a fixed amount and more for each attack so far. */
const GRANT = 12;
const GRANT_GROWTH = 2;
/** Paid per second for starting the next attack early. */
const EARLY_BONUS = 0.1;
/** How much of the city's strength a damaged building takes, for its damage, and a destroyed one. */
const DAMAGED = 1.2;
const PER_DAMAGE = 2;
const DESTROYED = 5;

/** The course of the game: when attacks come, and when it is won or lost. */
export class Campaign {
  outcome: 'won' | 'lost' | null = null;
  /** When the next attack begins by itself; null before the first one and during an attack. */
  nextAttack: number | null = null;
  /** The last payment for surviving an attack. */
  grant = 0;
  private finished = 0;

  constructor(
    private readonly defense: Defense,
    private readonly forces: Forces,
    private readonly damage: Damage,
    private readonly budget: Budget,
  ) {}

  /** 100 for an intact city. Repairs bring it back; at 0 the game is lost. */
  get strength(): number {
    let lost = 0;
    for (const b of this.damage.broken) {
      const amount = this.damage.amount[b];
      lost += amount >= 1 ? DESTROYED : DAMAGED + PER_DAMAGE * amount;
    }
    return Math.max(0, 100 - lost);
  }

  /** Whether the player can start an attack now. */
  get isReady(): boolean {
    return this.outcome !== 'lost' && !this.defense.isUnderAttack && this.forces.of('radar').length > 0 && this.forces.of('battery').length > 0;
  }

  earlyBonus(time: number): number {
    return this.nextAttack === null ? 0 : Math.max(0, Math.floor((this.nextAttack - time) * EARLY_BONUS));
  }

  /** The player does not wait for the next attack. */
  startAttack(time: number): boolean {
    if (!this.isReady) return false;
    const bonus = this.earlyBonus(time);
    if (!this.defense.startAttack(time)) return false;
    this.budget.earn(bonus);
    this.nextAttack = null;
    return true;
  }

  step(time: number): void {
    if (this.outcome === 'lost') return;
    const { attack } = this.defense;
    if (this.strength <= 0) {
      this.outcome = 'lost';
      this.nextAttack = null;
      return;
    }
    if (attack && attack.end !== null && attack.number > this.finished) {
      this.finished = attack.number;
      this.grant = GRANT + GRANT_GROWTH * attack.number;
      this.budget.earn(this.grant);
      this.nextAttack = time + PREPARATION;
      if (attack.number === GOAL) this.outcome = 'won';
    }
    if (this.nextAttack !== null && time >= this.nextAttack && this.defense.startAttack(time)) this.nextAttack = null;
  }
}
