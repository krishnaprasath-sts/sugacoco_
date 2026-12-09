-- Client document "Software change Requirements Update" and the client's answers of 2026-12-08.
-- Part shipments, refund per order, invoice check before the BL release, bank charges, unit-wise users,
-- freight forwarder, quantity units, and the final packaging / BL type lists.
-- Check lists here must match server/src (services/checks.ts, workflow/documents.ts, routes/options.ts, routes/refunds.ts).

-- ───────────── Part shipments (S2, D3) ─────────────
-- One PI can go in several shipments ("slots"). Each shipment is its own order row and runs the whole flow
-- (advance, QC, packaging, documentation, balance, BL, delivery, completion). Rows of one PI share
-- shipment_group_id (= id of the first shipment). containers_total is the same on every row of the group.
ALTER TABLE orders
  ADD COLUMN containers_total SMALLINT UNSIGNED NULL AFTER packaging_types,      -- containers of the whole order
  ADD COLUMN shipment_containers SMALLINT UNSIGNED NULL AFTER containers_total,  -- containers in this shipment
  ADD COLUMN shipment_group_id INT UNSIGNED NULL AFTER shipment_containers,
  ADD COLUMN shipment_no SMALLINT UNSIGNED NOT NULL DEFAULT 1 AFTER shipment_group_id,
  ADD COLUMN forwarder_name VARCHAR(150) NULL AFTER shipment_no,                 -- freight forwarder company (D4)
  ADD KEY idx_orders_shipment_group (shipment_group_id, shipment_no),
  ADD KEY idx_orders_unit (manufacturing_unit);

-- updated_at is set to itself so this bookkeeping does not show as a change to the order.
UPDATE orders SET shipment_group_id = id, updated_at = updated_at;

-- A later shipment carries the same PI number as the first one.
ALTER TABLE orders DROP INDEX uq_orders_pi_number, ADD UNIQUE KEY uq_orders_pi_shipment (pi_number, shipment_no);

-- ───────────── Unit-wise users (AD3, AD4) ─────────────
-- A user with a unit sees and is told about only the orders of that unit. NULL = every unit.
ALTER TABLE users ADD COLUMN manufacturing_unit VARCHAR(100) NULL AFTER can_view_pricing;

-- ───────────── Bank charges (A1) ─────────────
-- What the bank deducted, entered by Accounts when a payment is approved.
ALTER TABLE payment_verifications
  ADD COLUMN bank_charges DECIMAL(15,2) NULL AFTER amount_received,
  ADD CONSTRAINT chk_payment_verifications_charges CHECK (bank_charges IS NULL OR bank_charges >= 0);

-- ───────────── Dropdown lists ─────────────
ALTER TABLE option_lists DROP CONSTRAINT chk_option_lists_key;
ALTER TABLE option_lists ADD CONSTRAINT chk_option_lists_key
  CHECK (list_key IN ('INCOTERM','MANUFACTURING_UNIT','PACKAGING_TYPE','BL_TYPE','SHIPMENT_DOCUMENT','QUANTITY_UNIT'));

-- Packaging methods in the client's priority order (S4). The starter values are hidden, not deleted:
-- orders that already use one keep it.
UPDATE option_lists SET is_active = 0, sort_order = sort_order + 100
WHERE list_key = 'PACKAGING_TYPE' AND label NOT IN ('Pallets', 'Bundle', 'Cartons', 'Bale', 'Floor / Loose Loading');
INSERT INTO option_lists (list_key, label, sort_order) VALUES
  ('PACKAGING_TYPE', 'Pallets', 1), ('PACKAGING_TYPE', 'Bundle', 2), ('PACKAGING_TYPE', 'Cartons', 3),
  ('PACKAGING_TYPE', 'Bale', 4), ('PACKAGING_TYPE', 'Floor / Loose Loading', 5)
ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order), is_active = 1;

-- BL types as sent by the client.
UPDATE option_lists SET is_active = 0, sort_order = sort_order + 100
WHERE list_key = 'BL_TYPE' AND label NOT IN ('Original BL', 'Telex BL', 'SeaWay BL', 'Draft BL');
INSERT INTO option_lists (list_key, label, sort_order) VALUES
  ('BL_TYPE', 'Original BL', 1), ('BL_TYPE', 'Telex BL', 2), ('BL_TYPE', 'SeaWay BL', 3), ('BL_TYPE', 'Draft BL', 4)
ON DUPLICATE KEY UPDATE sort_order = VALUES(sort_order), is_active = 1;

-- Units for order lines and packed quantity (P1). The first six were a fixed list in the order form until now.
INSERT INTO option_lists (list_key, label, sort_order) VALUES
  ('QUANTITY_UNIT', 'MT', 1), ('QUANTITY_UNIT', 'KG', 2), ('QUANTITY_UNIT', 'Pcs', 3),
  ('QUANTITY_UNIT', 'Bags', 4), ('QUANTITY_UNIT', 'Cartons', 5), ('QUANTITY_UNIT', 'Litres', 6);

-- Two more documents in the pre-shipment checklist (D2, D7): on the standard list and on every open order.
INSERT INTO option_lists (list_key, label, sort_order) VALUES
  ('SHIPMENT_DOCUMENT', 'LUT', 9), ('SHIPMENT_DOCUMENT', 'Let Export Order Copy', 10)
ON DUPLICATE KEY UPDATE is_active = 1;
INSERT IGNORE INTO order_document_checklist (order_id, label, sort_order)
SELECT o.id, d.label, d.sort_order
FROM orders o JOIN (SELECT 'LUT' AS label, 109 AS sort_order UNION ALL SELECT 'Let Export Order Copy', 110) d
WHERE o.status NOT IN ('CLOSED', 'CANCELLED');

-- Sea freight is no longer a reason to demand the shipping charge (S1): the field is offered for these incoterms
-- and stays optional. The flag keeps its column name; only its meaning in the app changed.

-- ───────────── Invoice check before the BL release (S5, D6) ─────────────
ALTER TABLE order_checks DROP CONSTRAINT chk_order_checks_key;
ALTER TABLE order_checks ADD CONSTRAINT chk_order_checks_key CHECK (check_key IN (
  'LAB_REPORTS','LOADING_PHOTOS','INVOICE_CHECKED','INVOICE_CONFIRMED',
  'DOCS_COURIERED','COURIER_CONFIRMED','DOCS_EMAILED','DOCS_RECEIVED','DELIVERED'));

-- ───────────── Scanned copy of the couriered documents (D5) ─────────────
ALTER TABLE order_documents DROP CONSTRAINT chk_order_documents_category;
ALTER TABLE order_documents ADD CONSTRAINT chk_order_documents_category CHECK (category IN (
  'QUOTATION','PI','ADVANCE_VOUCHER','BALANCE_VOUCHER',
  'CONTAINER_IMAGE','LOADING_IMAGE','QC_MEDIA','LAB_REPORT',
  'PACKAGING_IMAGE','PACKAGING_DOC',
  'SHIPPING_DOC','LOADING_BILL','COURIER_SCAN','OTHER'));

-- ───────────── Refund on an order (S3, A2) ─────────────
-- Sales asks → Accounts approves or rejects → Accounts confirms the money was paid back → Sales closes it.
CREATE TABLE order_refunds (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  amount DECIMAL(15,2) NOT NULL,
  currency CHAR(3) NOT NULL,
  reason VARCHAR(2000) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'REQUESTED',   -- REQUESTED | APPROVED | REJECTED | REFUNDED | CLOSED
  requested_by INT UNSIGNED NOT NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by INT UNSIGNED NULL,
  decided_at DATETIME NULL,
  decision_remarks VARCHAR(2000) NULL,
  refunded_on DATE NULL,                             -- date the money left the company bank
  refund_reference VARCHAR(100) NULL,
  refunded_by INT UNSIGNED NULL,
  refunded_at DATETIME NULL,
  closed_by INT UNSIGNED NULL,
  closed_at DATETIME NULL,
  KEY idx_order_refunds_order (order_id),
  KEY idx_order_refunds_status (status),
  CONSTRAINT fk_order_refunds_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_order_refunds_requested_by FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_order_refunds_decided_by FOREIGN KEY (decided_by) REFERENCES users(id),
  CONSTRAINT fk_order_refunds_refunded_by FOREIGN KEY (refunded_by) REFERENCES users(id),
  CONSTRAINT fk_order_refunds_closed_by FOREIGN KEY (closed_by) REFERENCES users(id),
  CONSTRAINT chk_order_refunds_status CHECK (status IN ('REQUESTED','APPROVED','REJECTED','REFUNDED','CLOSED')),
  CONSTRAINT chk_order_refunds_amount CHECK (amount > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
