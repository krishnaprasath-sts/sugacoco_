/**
 * Money received per order = the bank amount Accounts confirmed when approving
 * (falls back to the reported amount for approvals recorded before amountReceived was required).
 * Stored on the order as orders.received_amount (migration 010) and added to when Accounts approves
 * a payment (routes/payments.ts), so no query has to sum the payments table.
 */
export const RECEIVED = 'o.received_amount';
/**
 * What the customer has to pay on an order = advance payable + balance payable (credit used is already taken
 * off the balance). Used for "outstanding" everywhere: still to collect = PAYABLE − RECEIVED.
 * The amounts payable can be changed while the order is open (they no longer have to add up to the order
 * total), so outstanding follows them and not the order total.
 */
export const PAYABLE = '(o.advance_amount + o.balance_amount)';
