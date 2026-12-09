-- Paused at the user's request (9 Dec 2026): back-dated POs are allowed again
-- until they ask for the rule to be switched back on. To re-enable:
--   alter table public.purchase_orders enable trigger trg_purchase_orders_guard_po_date;
alter table public.purchase_orders disable trigger trg_purchase_orders_guard_po_date;
