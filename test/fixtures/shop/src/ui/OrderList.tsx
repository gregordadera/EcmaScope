import { memo, useState } from "react";
import { format, type Order } from "../orders/index.js";

interface Props {
  orders: Order[];
}

function OrderList({ orders }: Props) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <button onClick={() => setOpen(!open)}>
        Orders

        {orders.length}
      </button>
      {open ? orders.map(o => <OrderRow key={o.id} order={o} />) : null}
    </section>
  );
}

const OrderRow = memo(({ order }: { order: Order }) => <p>{format(order.lines.length)}</p>);

export default OrderList;
