/** The player's money, in millions. */
export const STARTING_MONEY = 130;
export const INTERCEPTOR_PRICE = 1;
/** Paid for every rocket that is stopped. */
export const REWARD = 2;

export class Budget {
  /** Everything earned so far, without the money at the start. */
  earned = 0;

  constructor(public money = STARTING_MONEY) {}

  earn(amount: number): void {
    this.money += amount;
    this.earned += amount;
  }

  /** Takes the money if there is enough of it. */
  spend(amount: number): boolean {
    if (amount > this.money) return false;
    this.money -= amount;
    return true;
  }
}
