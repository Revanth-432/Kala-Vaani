BEGIN;
ALTER TABLE orders ADD COLUMN previous_gateway_id TEXT,
  ADD COLUMN payment_issue TEXT,
  ADD COLUMN money_action TEXT,
  ADD COLUMN money_status TEXT,
  ADD COLUMN money_reference TEXT,
  ADD COLUMN money_account TEXT,
  ADD COLUMN money_actor UUID;
CREATE UNIQUE INDEX orders_money_reference_key ON orders(money_reference);
CREATE INDEX orders_razorpay_order_id_idx ON orders(razorpay_order_id);
CREATE INDEX orders_money_status_idx ON orders(money_status);
COMMIT;
