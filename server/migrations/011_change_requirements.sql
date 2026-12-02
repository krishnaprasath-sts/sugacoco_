-- Client change request of 2026-12-02 ("Software Change Requirements - suga coco").
-- New flow: Gate-In → balance payment approval → BL release → documents courier / email → delivery → completion → review.
-- Status codes must match server/src/workflow/statuses.ts.

-- ───────────── Dropdown lists MD/Admin can change ─────────────
-- Orders copy the chosen label, so renaming or hiding an option never changes old orders.
CREATE TABLE option_lists (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  list_key VARCHAR(30) NOT NULL,             -- INCOTERM | MANUFACTURING_UNIT | PACKAGING_TYPE | BL_TYPE | SHIPMENT_DOCUMENT
  label VARCHAR(100) NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_option_lists (list_key, label),
  CONSTRAINT chk_option_lists_key CHECK (list_key IN ('INCOTERM','MANUFACTURING_UNIT','PACKAGING_TYPE','BL_TYPE','SHIPMENT_DOCUMENT'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO option_lists (list_key, label, sort_order) VALUES
  ('INCOTERM', 'FOB', 1), ('INCOTERM', 'CIF', 2), ('INCOTERM', 'DDP', 3), ('INCOTERM', 'DAP', 4),
  ('MANUFACTURING_UNIT', 'India', 1), ('MANUFACTURING_UNIT', 'Sri Lanka', 2),
  ('MANUFACTURING_UNIT', 'Thailand', 3), ('MANUFACTURING_UNIT', 'Indonesia', 4),
  -- Starter values only: the client has not sent these two lists yet. MD/Admin edits them under Dropdown lists.
  ('PACKAGING_TYPE', 'Bags', 1), ('PACKAGING_TYPE', 'Cartons', 2), ('PACKAGING_TYPE', 'Pallets', 3),
  ('PACKAGING_TYPE', 'Jumbo bags', 4), ('PACKAGING_TYPE', 'Loose / bulk', 5),
  ('BL_TYPE', 'Original BL', 1), ('BL_TYPE', 'Surrender / Telex release', 2), ('BL_TYPE', 'Sea waybill', 3),
  -- Pre-shipment documents every new order starts with (the list can be changed per order).
  ('SHIPMENT_DOCUMENT', 'Commercial Invoice', 1), ('SHIPMENT_DOCUMENT', 'Bill of Lading', 2),
  ('SHIPMENT_DOCUMENT', 'Packing List', 3), ('SHIPMENT_DOCUMENT', 'Certificate of Origin', 4),
  ('SHIPMENT_DOCUMENT', 'Fumigation Certificate', 5), ('SHIPMENT_DOCUMENT', 'Phytosanitary Certificate', 6),
  ('SHIPMENT_DOCUMENT', 'Insurance', 7), ('SHIPMENT_DOCUMENT', 'ISPM Certificate', 8);

-- ───────────── Customer / order / line fields (Sales) ─────────────
ALTER TABLE customers ADD COLUMN manufacturing_unit VARCHAR(100) NULL AFTER country;

ALTER TABLE orders
  ADD COLUMN shipping_charge DECIMAL(15,2) NOT NULL DEFAULT 0 AFTER total_value,   -- included in total_value
  ADD COLUMN incoterm VARCHAR(100) NULL AFTER payment_terms,
  ADD COLUMN manufacturing_unit VARCHAR(100) NULL AFTER incoterm,
  ADD COLUMN destination_country VARCHAR(100) NULL AFTER manufacturing_unit,
  ADD COLUMN destination_port VARCHAR(120) NULL AFTER destination_country,
  ADD COLUMN pre_production_remarks TEXT NULL AFTER remarks,                      -- shown to QC and Packaging
  ADD COLUMN packaging_types TEXT NULL AFTER packaging_status,                    -- JSON array of labels; Sales chooses, Packaging can update
  ADD COLUMN review_rating TINYINT UNSIGNED NULL AFTER closure_remarks,           -- 1 to 5, entered by Sales after delivery
  ADD COLUMN review_text TEXT NULL AFTER review_rating,
  ADD COLUMN reviewed_by INT UNSIGNED NULL AFTER review_text,
  ADD COLUMN reviewed_at DATETIME NULL AFTER reviewed_by,
  ADD CONSTRAINT fk_orders_reviewed_by FOREIGN KEY (reviewed_by) REFERENCES users(id),
  ADD CONSTRAINT chk_orders_shipping CHECK (shipping_charge >= 0),
  ADD CONSTRAINT chk_orders_review CHECK (review_rating IS NULL OR review_rating BETWEEN 1 AND 5);

ALTER TABLE order_items ADD COLUMN hsn_code VARCHAR(20) NULL AFTER product_name;
UPDATE order_items i JOIN products p ON p.id = i.product_id SET i.hsn_code = p.hs_code WHERE p.hs_code IS NOT NULL;

ALTER TABLE bill_releases ADD COLUMN bl_type VARCHAR(100) NULL AFTER document_type;

-- ───────────── New stage: shipped, waiting for documents courier and delivery ─────────────
ALTER TABLE orders DROP CONSTRAINT chk_orders_status;
ALTER TABLE orders ADD CONSTRAINT chk_orders_status CHECK (status IN (
  'AWAITING_ADVANCE_VERIFICATION','ADVANCE_REJECTED','AWAITING_QC','QC_IN_PROGRESS',
  'WAITING_FOR_MATERIALS','AWAITING_QUALITY_CHECK',
  'AWAITING_PACKAGING','PACKAGING_IN_PROGRESS','PACKAGING_ON_HOLD','PACKAGING_ISSUE',
  'READY_FOR_DOCUMENTATION','DOCUMENTATION_IN_PROGRESS','AWAITING_BALANCE_VERIFICATION','BALANCE_REJECTED',
  'AWAITING_DOCUMENT_RELEASE','AWAITING_DELIVERY','AWAITING_FINAL_VERIFICATION','CLOSED','CANCELLED'));

-- Lab reports (optional, any time).
ALTER TABLE order_documents DROP CONSTRAINT chk_order_documents_category;
ALTER TABLE order_documents ADD CONSTRAINT chk_order_documents_category CHECK (category IN (
  'QUOTATION','PI','ADVANCE_VOUCHER','BALANCE_VOUCHER',
  'CONTAINER_IMAGE','LOADING_IMAGE','QC_MEDIA','LAB_REPORT',
  'PACKAGING_IMAGE','PACKAGING_DOC',
  'SHIPPING_DOC','LOADING_BILL','OTHER'));

-- Yes/no steps on an order. One row per step, written when someone first ticks it.
CREATE TABLE order_checks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  check_key VARCHAR(30) NOT NULL,
  done TINYINT(1) NOT NULL DEFAULT 0,
  done_on DATE NULL,                         -- e.g. courier date, date the customer collected the shipment
  note VARCHAR(500) NULL,                    -- e.g. courier name and tracking number
  updated_by INT UNSIGNED NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_checks (order_id, check_key),
  KEY idx_order_checks_key (check_key, done, order_id),
  CONSTRAINT fk_order_checks_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_order_checks_user FOREIGN KEY (updated_by) REFERENCES users(id),
  CONSTRAINT chk_order_checks_key CHECK (check_key IN (
    'LAB_REPORTS','LOADING_PHOTOS','DOCS_COURIERED','COURIER_CONFIRMED','DOCS_EMAILED','DOCS_RECEIVED','DELIVERED'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Pre-shipment document checklist. Each order has its own list (Documentation adds / removes lines).
CREATE TABLE order_document_checklist (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT UNSIGNED NOT NULL,
  label VARCHAR(100) NOT NULL,
  is_done TINYINT(1) NOT NULL DEFAULT 0,
  done_by INT UNSIGNED NULL,
  done_at DATETIME NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_order_document_checklist (order_id, label),
  CONSTRAINT fk_order_document_checklist_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_order_document_checklist_user FOREIGN KEY (done_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Orders still open get the standard list.
INSERT INTO order_document_checklist (order_id, label, sort_order)
SELECT o.id, ol.label, ol.sort_order
FROM orders o JOIN option_lists ol ON ol.list_key = 'SHIPMENT_DOCUMENT'
WHERE o.status NOT IN ('CLOSED', 'CANCELLED');

-- Orders that were waiting for Accounts' final check now wait for courier / delivery first.
-- The history line is written under the person who made the last move, and says it was the process change.
-- Times are kept in UTC everywhere (see db/pool.ts); this script may run on a connection in local time, so say UTC here.
INSERT INTO order_status_history (order_id, from_status, to_status, remarks, changed_by, changed_at)
SELECT o.id, 'AWAITING_FINAL_VERIFICATION', 'AWAITING_DELIVERY',
       'Process updated: the order now stays open until documents are couriered and the shipment is delivered',
       COALESCE((SELECT h.changed_by FROM order_status_history h WHERE h.order_id = o.id ORDER BY h.id DESC LIMIT 1),
                o.updated_by, o.created_by),
       UTC_TIMESTAMP()
FROM orders o WHERE o.status = 'AWAITING_FINAL_VERIFICATION';
UPDATE orders SET status = 'AWAITING_DELIVERY', status_changed_at = UTC_TIMESTAMP() WHERE status = 'AWAITING_FINAL_VERIFICATION';
