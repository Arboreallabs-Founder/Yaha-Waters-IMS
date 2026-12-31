-- A revision of a PO that had already received goods skipped its signatures.
--
-- clone_po_revision moves the old PO's receipts onto the new revision's
-- lines. Each move fires rollup_po_line → recompute_po_status, which turned
-- the brand-new draft revision straight into 'partial' or 'completed' — so it
-- never went through draft → pending_signature → sent, and nobody signed it.
--
-- Fix: recompute_po_status leaves a PO alone until it has been sent (and
-- once it is superseded or cancelled). sign_po recomputes the moment a PO is
-- fully signed, so a revision that already holds receipts lands on the right
-- status (partial / completed) instead of plain 'sent'.

create or replace function public.recompute_po_status(p_po uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare n_total int; n_received int; n_partial int; n_cancelled int; v_cur public.po_status;
begin
  select status into v_cur from public.purchase_orders where id = p_po;
  if v_cur in ('draft', 'pending_signature', 'superseded', 'cancelled') then return; end if;

  select count(*),
         count(*) filter (where line_status='received'),
         count(*) filter (where line_status='partial'),
         count(*) filter (where line_status='cancelled')
    into n_total, n_received, n_partial, n_cancelled
    from public.po_lines where po_id = p_po;
  if n_total = 0 then return; end if;
  if n_received + n_cancelled = n_total then
    update public.purchase_orders set status='completed' where id=p_po;
  elsif n_received > 0 or n_partial > 0 then
    update public.purchase_orders set status='partial' where id=p_po;
  end if;
end; $function$;

create or replace function public.sign_po(p_po_id uuid, p_signature_id uuid, p_actor uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_res jsonb;
begin
  select public._record_signature('po', p_po_id, p_signature_id, p_actor) into v_res;
  if v_res ? 'error' then return v_res; end if;
  if (v_res->>'fully_signed')::boolean then
    update public.purchase_orders set status = 'sent' where id = p_po_id and status in ('draft','pending_signature');
    perform public.recompute_po_status(p_po_id);
  else
    update public.purchase_orders set status = 'pending_signature' where id = p_po_id and status = 'draft';
  end if;
  return v_res;
end; $function$;
