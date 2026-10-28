/** Splits an agreed fare into what the customer pays and what Airgo adds (percent off, capped). */
function splitFare(totalPrice, percent, maxDiscount) {
    const fare = Math.round(Number(String(totalPrice ?? '').replace(/[^0-9.]/g, '')) || 0);
    let discount = Math.round(fare * (Number(percent) || 0) / 100);
    if (Number(maxDiscount) > 0) discount = Math.min(discount, Math.round(Number(maxDiscount)));
    discount = Math.max(0, Math.min(discount, fare));
    return { fare, discount, customerPays: fare - discount };
}

module.exports = { splitFare };
