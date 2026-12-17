"use strict";

function header(title) {
  return "# " + title;
}

exports.header = header;

exports.report = function (orders) {
  return orders.length === 0 ? header("nothing") : header(orders.length + " orders");
};

module.exports.WIDTH = 80;
