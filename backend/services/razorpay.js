// One Razorpay client, made on first use so the app (and the tests) can start
// without Razorpay keys set.
const Razorpay = require("razorpay");

let client = null;
function getRazorpay() {
  if (!client) {
    client = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });
  }
  return client;
}

// Tests swap in a fake.
function _setRazorpay(c) {
  client = c;
}

module.exports = { getRazorpay, _setRazorpay };
