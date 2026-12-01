// Stands in for the Razorpay SDK: orders live in memory.
const { _setRazorpay } = require("../../services/razorpay");

function install() {
  const orders = new Map();
  let seq = 0;
  const fake = {
    orders: {
      create: jest.fn(async (opts) => {
        seq += 1;
        const order = { id: `order_test_${seq}`, amount: opts.amount, currency: opts.currency, notes: opts.notes || {} };
        orders.set(order.id, order);
        return order;
      }),
      fetch: jest.fn(async (id) => {
        const order = orders.get(id);
        if (!order) throw new Error("order not found");
        return order;
      }),
    },
  };
  _setRazorpay(fake);
  return fake;
}

module.exports = { install };
