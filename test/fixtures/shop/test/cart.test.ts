import { expect, test } from "vitest";
import { Cart } from "../src/orders/cart.js";

const tea = { sku: "tea", amount: 2, price: 3.5 };

test("a cart adds up", () => {
  const cart = Cart.empty();
  cart.add(tea);
  expect(cart.total()).toBeGreaterThan(7);
});
