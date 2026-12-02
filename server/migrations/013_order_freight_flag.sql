-- "Sea freight included" (shipping charge required) is now remembered on the order itself.
-- Until now it was looked up by the incoterm's name each time, so renaming or deleting an incoterm in
-- Dropdown lists silently switched the rule off for orders already using it.
ALTER TABLE orders ADD COLUMN freight_included TINYINT(1) NOT NULL DEFAULT 0 AFTER incoterm;

-- updated_at is set to itself so this bookkeeping does not show as a change to the order.
UPDATE orders o JOIN option_lists ol ON ol.list_key = 'INCOTERM' AND ol.label = o.incoterm
SET o.freight_included = ol.needs_shipping, o.updated_at = o.updated_at
WHERE ol.needs_shipping = 1;
