// SMS texts (plain GSM characters, kept short so each message is a single SMS where possible).
const { DATA } = require("./catalog");
const STORE_PHONE = DATA.store.phone;
const ascii = t => String(t).replace(/[^\x20-\x7E]/g, "-");

const orderSms = {
  placed: o => `HySpark: Order #${o.id} confirmed. Total Rs.${o.total}. ${o.deliveryMode === "Pickup" ? "Pay at store when you collect." : "Pay on delivery."} Help: ${STORE_PHONE}`,
  paid: o => `HySpark: Payment of Rs.${o.total} received for order #${o.id}. Thank you!`,
  status: (o, st) => ({
    "Confirmed": `HySpark: Order #${o.id} is confirmed. We will update you soon.`,
    "Ready for Pickup": `HySpark: Order #${o.id} is ready for pickup at HySpark Mobiles, Ramanathapuram. Call ${STORE_PHONE}.`,
    "Out for Delivery": `HySpark: Order #${o.id} is out for delivery today. Call ${STORE_PHONE} for help.`,
    "Delivered": `HySpark: Order #${o.id} delivered. Thank you for shopping with HySpark Mobiles!`,
    "Cancelled": `HySpark: Order #${o.id} has been cancelled. Call ${STORE_PHONE} for details.`
  })[st]
};

const ticketSms = {
  created: t => ascii(`HySpark: Repair ticket #${t.id} booked (${t.title}). Estimate Rs.${t.price}. We will keep you posted.`),
  status: (t, st) => ({
    "Waiting": `HySpark: Repair #${t.id} is waiting for shop approval.`,
    "Accepted": `HySpark: Your repair slot #${t.id} is ACCEPTED${t.date ? " for " + t.date + (t.slot ? " " + t.slot : "") : ""}. See you at HySpark Mobiles.`,
    "Rejected": `HySpark: Sorry, repair slot #${t.id} could not be accepted. Call ${STORE_PHONE} to pick another time.`,
    "Checked In": `HySpark: Repair #${t.id} is checked in at our lab.`,
    "In Progress": `HySpark: Repair #${t.id} is in progress.`,
    "Ready": `HySpark: Repair #${t.id} is READY. Please collect your phone from HySpark Mobiles. Call ${STORE_PHONE}.`,
    "Completed": `HySpark: Repair #${t.id} completed. 90-day warranty applies. Thank you!`,
    "Cancelled": `HySpark: Repair #${t.id} has been cancelled. Call ${STORE_PHONE} for details.`
  })[st]
};

module.exports = { orderSms, ticketSms, ascii };
