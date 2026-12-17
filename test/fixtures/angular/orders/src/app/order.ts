export interface Customer {
  name: string;
}

export interface Order {
  id: number;
  total: number;
  customer: Customer;
}
