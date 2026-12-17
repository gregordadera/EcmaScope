import { createRoot } from "react-dom/client";
import OrderList from "./ui/OrderList.js";
import { Cart } from "./orders/index.js";

const cart = Cart.empty();

const receipt = `
// @ai keep="A line of text that looks like a note"
`;

cart.add({ sku: "tea", amount: 2, price: 3.5 });

if (cart.total() > 0) {
  createRoot(document.body).render(<OrderList orders={[cart]} title={receipt} />);
}
