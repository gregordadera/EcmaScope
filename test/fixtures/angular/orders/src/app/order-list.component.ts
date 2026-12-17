import { Component } from "@angular/core";
import { MoneyPipe } from "./money.pipe";
import type { Order } from "./order";
import { OrderRowComponent } from "./order-row.component";

@Component({
  selector: "app-order-list",
  imports: [OrderRowComponent, MoneyPipe],
  templateUrl: "./order-list.component.html",
})
export class OrderListComponent {
  orders: Order[] = [];
  busy = false;

  save(order: Order): void {
    this.orders = this.orders.map(o => (o.id === order.id ? order : o));
  }

  get total(): number {
    return this.orders.reduce((sum, o) => sum + o.total, 0);
  }
}
