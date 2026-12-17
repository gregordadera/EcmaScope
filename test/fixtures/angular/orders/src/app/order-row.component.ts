import { Component, EventEmitter, Input, Output } from "@angular/core";
import type { Order } from "./order";

@Component({
  selector: "app-order-row",
  template: `
    <span>{{ row.customer.name }}</span>

    <button (click)="saved.emit(row)" [disabled]="!row || row.total === 0">Save</button>
  `,
})
export class OrderRowComponent {
  @Input({ alias: "order" }) row!: Order;
  @Output() saved = new EventEmitter<Order>();
}
