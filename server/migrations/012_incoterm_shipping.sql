-- Client rule of 2026-12-02: sea freight is included in CIF, DAP and DDP, so the shipping charge must be
-- entered on orders with those incoterms. It is not included in FOB, where the shipping charge stays optional.
-- The flag is kept per incoterm so MD/Admin can set it for incoterms added later (Dropdown lists).
ALTER TABLE option_lists ADD COLUMN needs_shipping TINYINT(1) NOT NULL DEFAULT 0 AFTER is_active;

UPDATE option_lists SET needs_shipping = 1 WHERE list_key = 'INCOTERM' AND label IN ('CIF', 'DAP', 'DDP');
