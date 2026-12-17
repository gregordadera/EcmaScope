export interface OrderLine {
  sku: string;
  amount: number;
  price: number;
}

export interface Order {
  readonly id: string;
  lines: OrderLine[];
  onPaid?: (at: Date) => void;
}

export type OrderId = Order["id"];

export type Page<T> = { items: T[]; next(): Promise<Page<T>> };

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- read by the reports
export enum Status {
  Open,
  "in-delivery",
  Paid = 10,
}
