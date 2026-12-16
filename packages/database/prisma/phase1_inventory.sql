-- Apply once before deploying the API. Existing order limits are not physical stock.
-- Sellers must confirm available units before retail sales resume.
BEGIN;
ALTER TABLE products ADD COLUMN available_stock INTEGER NOT NULL DEFAULT 0 CHECK (available_stock >= 0);
ALTER TABLE orders ADD COLUMN checkout_id UUID,
  ADD COLUMN stock_debited BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN reserved_until TIMESTAMP(3);
CREATE INDEX orders_checkout_id_idx ON orders(checkout_id);
CREATE INDEX orders_reserved_until_idx ON orders(reserved_until);
COMMIT;
