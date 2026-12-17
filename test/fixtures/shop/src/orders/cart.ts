import { calculateTotal } from "./pricing.js";
import type { Order, OrderLine } from "./order.js";

abstract class Basket<T> {
  protected abstract readonly items: T[];
  abstract clear(): void;
}

/**
 * The lines one customer is about to buy. Prices are added up when asked.
 * @ai caution="The checkout service reads its fields by name" role="Aggregate"
 */
export class Cart extends Basket<OrderLine> implements Order {
  // @ai keep="Called by the checkout page through its name"
  static empty(): Cart {
    return new Cart("none");
  }

  #discount = 0;
  protected readonly items: OrderLine[] = [];

  constructor(public readonly id: string, private readonly owner?: string) {
    super();
  }

  get lines(): OrderLine[] {
    return this.items;
  }

  set lines(next: OrderLine[]) {
    this.items.length = 0;
    this.items.push(...next);
  }

  get discount(): number {
    return this.#discount;
  }

  add = (line: OrderLine): void => {
    this.items.push(line);
  };

  clear(): void {
    // TODO: keep the lines for an undo
    this.items.length = 0;
  }

  total(): number {
    return calculateTotal(this) - (this.#discount ?? 0);
  }
}
