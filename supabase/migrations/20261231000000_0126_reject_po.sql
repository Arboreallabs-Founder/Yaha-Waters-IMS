-- Reject a PO that is waiting for a signature.
--
-- Until now an approver could only sign. A revision (R1, R2…) had no way
-- back: making it already superseded the previous version and cancelled its
-- lines, so a revision nobody wanted left the PO with nothing live at all.
--
--   * Revision rejected (or discarded by its creator): the version it
--     replaced comes back as it was, receipts moved back onto its lines, and
--     the revision is kept as a cancelled record with who rejected it and why.
--   * Brand-new PO rejected: it goes back to draft, signatures cleared, for
--     its creator to fix and Sign & Send again.
--
-- Also closes a gap that let goods be received against a PO that was never
-- signed: a GRN line can now only point at a PO that has been sent.

-- 1. Who rejected a PO, when, and why.
alter table public.purchase_orders
  add column if not exists rejected_by uuid references public.profiles(id) on delete set null,
  add column if not exists rejected_at timestamptz,
  add column if not exists rejection_reason text;

create index if not exists idx_purchase_orders_rejected_by on public.purchase_orders(rejected_by);

-- 2. A revision's line remembers the line it was copied from, and the copied
--    line remembers the status it had, so a rejection can put both back.
alter table public.po_lines
  add column if not exists revised_from_line_id uuid references public.po_lines(id) on delete set null,
  add column if not exists status_before_revision public.po_line_status;

create index if not exists idx_po_lines_revised_from_line_id on public.po_lines(revised_from_line_id);

-- 3. clone_po_revision — same as the live definition, plus: each copied line
--    records revised_from_line_id, and the old lines record their status
--    before they are cancelled.
create or replace function public.clone_po_revision(p_old_po_id uuid, p_kind text, p_line_id uuid, p_patch jsonb, p_actor uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_role       public.role;
  v_old        record;
  v_root_id    uuid;
  v_root_po_no text;
  v_new_id     uuid;
  v_new_revno  int;
  v_new_po_no  text;
  v_line       record;
  v_new_line_id uuid;
  v_target     record;
  v_is_header  boolean := p_kind in ('header', 'header_vendor');
begin
  select role into v_role from public.profiles where id = p_actor;
  if v_role not in ('admin','team_lead') then
    return jsonb_build_object('error','Only Admin / Team Lead can edit this PO.');
  end if;

  select * into v_old from public.purchase_orders where id = p_old_po_id;
  if not found then return jsonb_build_object('error','PO not found.'); end if;
  if v_old.status not in ('sent','partial','completed') then
    return jsonb_build_object('error','This PO can no longer be edited.');
  end if;

  if p_kind in ('remove','update') then
    select * into v_target from public.po_lines where id = p_line_id and po_id = p_old_po_id;
    if not found then return jsonb_build_object('error','Line not found.'); end if;

    if p_kind = 'remove' and v_target.qty_received > 0 then
      return jsonb_build_object('error','Cannot remove a line that already has receipts against it — reduce the ordered quantity instead.');
    end if;

    if p_kind = 'update' and v_target.qty_received > 0 then
      if coalesce((p_patch->>'qty_ordered')::numeric, v_target.qty_ordered) < v_target.qty_received then
        return jsonb_build_object('error', format('Cannot set ordered quantity below what has already been received (%s).', v_target.qty_received));
      end if;
      if (p_patch->>'component_id') is not null and (p_patch->>'component_id')::uuid <> v_target.component_id then
        return jsonb_build_object('error','Cannot change the component on a line that already has receipts — remove and re-add a fresh line instead.');
      end if;
    end if;
  end if;

  v_root_id := coalesce(v_old.root_po_id, v_old.id);
  select po_no into v_root_po_no from public.purchase_orders where id = v_root_id;

  select coalesce(max(revision_no), 0) + 1 into v_new_revno
    from public.purchase_orders
   where id = v_root_id or root_po_id = v_root_id;

  v_new_po_no := v_root_po_no || 'R' || v_new_revno;

  insert into public.purchase_orders
    (po_no, vendor_id, po_date, status, is_informal, source,
     delivery_terms, payment_terms, freight_terms, gst_percent,
     delivery_address, terms_conditions,
     root_po_id, revision_no, created_by, is_consumables)
  values (
    v_new_po_no,
    case when v_is_header and p_patch ? 'vendor_id' then (p_patch->>'vendor_id')::uuid else v_old.vendor_id end,
    v_old.po_date, 'draft', v_old.is_informal, v_old.source,
    v_old.delivery_terms, v_old.payment_terms, v_old.freight_terms, v_old.gst_percent,
    v_old.delivery_address,
    case when v_is_header and p_patch ? 'terms_conditions' then coalesce(p_patch->>'terms_conditions', '') else v_old.terms_conditions end,
    v_root_id, v_new_revno, p_actor, v_old.is_consumables
  )
  returning id into v_new_id;

  for v_line in select * from public.po_lines where po_id = p_old_po_id loop
    if p_kind = 'remove' and v_line.id = p_line_id then
      continue;
    end if;

    if p_kind = 'update' and v_line.id = p_line_id then
      perform set_config('yaha.po_line_approval_bypass', 'off', true);
      insert into public.po_lines
        (po_id, component_id, project_id, requisition_line_id, qty_ordered, rate, amount, expected_date, created_by,
         revised_from_line_id)
      values (
        v_new_id,
        coalesce((p_patch->>'component_id')::uuid, v_line.component_id),
        nullif(p_patch->>'project_id','')::uuid,
        v_line.requisition_line_id,
        coalesce((p_patch->>'qty_ordered')::numeric, v_line.qty_ordered),
        (p_patch->>'rate')::numeric,
        (p_patch->>'amount')::numeric,
        nullif(p_patch->>'expected_date','')::date,
        p_actor,
        v_line.id
      )
      returning id into v_new_line_id;
    else
      perform set_config('yaha.po_line_approval_bypass', 'on', true);
      insert into public.po_lines
        (po_id, component_id, project_id, requisition_line_id, qty_ordered, rate, amount, expected_date,
         approval_status, approved_by, approved_at, rejection_reason, created_by,
         revised_from_line_id)
      values (
        v_new_id, v_line.component_id, v_line.project_id, v_line.requisition_line_id,
        v_line.qty_ordered, v_line.rate, v_line.amount, v_line.expected_date,
        v_line.approval_status, v_line.approved_by, v_line.approved_at, v_line.rejection_reason, p_actor,
        v_line.id
      )
      returning id into v_new_line_id;
    end if;

    update public.grn_lines set po_line_id = v_new_line_id where po_line_id = v_line.id;
  end loop;

  if p_kind = 'add' then
    perform set_config('yaha.po_line_approval_bypass', 'off', true);
    insert into public.po_lines
      (po_id, component_id, project_id, qty_ordered, rate, amount, expected_date, created_by)
    values (
      v_new_id, (p_patch->>'component_id')::uuid, nullif(p_patch->>'project_id','')::uuid,
      (p_patch->>'qty_ordered')::numeric, (p_patch->>'rate')::numeric, (p_patch->>'amount')::numeric,
      nullif(p_patch->>'expected_date','')::date, p_actor
    );
  end if;

  perform set_config('yaha.po_line_approval_bypass', 'off', true);

  update public.po_lines
     set status_before_revision = line_status, line_status = 'cancelled', qty_received = 0
   where po_id = p_old_po_id;

  update public.purchase_orders
     set total_amount = (select coalesce(sum(amount), 0) from public.po_lines where po_id = v_new_id)
   where id = v_new_id;

  update public.purchase_orders
     set status = 'superseded', superseded_by = v_new_id
   where id = p_old_po_id;

  return jsonb_build_object('ok', true, 'id', v_new_id, 'po_no', v_new_po_no);
end; $function$;

-- 4. Revisions still waiting today were made before step 3, so link their
--    lines to the lines they copied. Lines are paired by component, project
--    and requisition line, in the order they were created.
with r as (
  select l.id, l.po_id, o.id as prev_po_id,
         row_number() over (partition by l.po_id, l.component_id, l.project_id, l.requisition_line_id order by l.created_at, l.id) as n,
         l.component_id, l.project_id, l.requisition_line_id
    from public.po_lines l
    join public.purchase_orders po on po.id = l.po_id
    join public.purchase_orders o on o.superseded_by = po.id
   where po.status in ('draft', 'pending_signature') and l.revised_from_line_id is null
), p as (
  select l.id, l.po_id,
         row_number() over (partition by l.po_id, l.component_id, l.project_id, l.requisition_line_id order by l.created_at, l.id) as n,
         l.component_id, l.project_id, l.requisition_line_id
    from public.po_lines l
   where l.po_id in (select prev_po_id from r)
)
update public.po_lines t
   set revised_from_line_id = p.id
  from r join p
    on p.po_id = r.prev_po_id
   and p.component_id is not distinct from r.component_id
   and p.project_id is not distinct from r.project_id
   and p.requisition_line_id is not distinct from r.requisition_line_id
   and p.n = r.n
 where t.id = r.id;

-- 5. reject_po — reject (or, for its creator, discard) a PO not yet sent.
create or replace function public.reject_po(p_po_id uuid, p_reason text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_actor      uuid := auth.uid();
  v_role       public.role;
  v_po         record;
  v_prev       record;
  v_reason     text := nullif(btrim(coalesce(p_reason, '')), '');
  v_signed     smallint[];
  v_required   smallint[];
  v_slot       smallint;
  v_is_signer  boolean := false;
  v_is_creator boolean;
  v_is_admin   boolean;
  v_orphans    int;
  v_name       text;
begin
  if v_actor is null then
    return jsonb_build_object('error', 'Not signed in.');
  end if;
  select role, full_name into v_role, v_name from public.profiles where id = v_actor;

  select * into v_po from public.purchase_orders where id = p_po_id for update;
  if not found then
    return jsonb_build_object('error', 'PO not found.');
  end if;
  if v_po.status not in ('draft', 'pending_signature') then
    return jsonb_build_object('error', 'Only a PO that hasn''t been sent yet can be rejected.');
  end if;

  v_is_creator := v_po.created_by = v_actor;
  v_is_admin   := v_role in ('admin', 'founder');

  -- Is it this person's turn to sign? Same slot logic as _record_signature.
  if v_po.status = 'pending_signature' then
    select coalesce(array_agg(slot), array[]::smallint[]) into v_signed
      from public.document_signatures where document_type = 'po' and document_id = p_po_id;
    select array(
      select distinct s from unnest(
        array[1::smallint] ||
        coalesce((select array_agg(approver_order) from public.approval_rights where document_type = 'po'), array[]::smallint[])
      ) as s order by s
    ) into v_required;
    select min(s) into v_slot from unnest(v_required) as s where s <> all(v_signed);
    v_is_signer := v_slot > 1 and exists (
      select 1 from public.approval_rights
       where document_type = 'po' and approver_order = v_slot and user_id = v_actor);
  end if;

  select * into v_prev from public.purchase_orders where superseded_by = p_po_id for update;

  if found then
    -- A revision: reject it and bring back the version it replaced.
    if not (v_is_creator or v_is_signer or v_is_admin) then
      return jsonb_build_object('error', 'Only the approver whose turn it is to sign, the person who made this revision, or an Admin / Founder can reject it.');
    end if;
    if v_reason is null and not v_is_creator then
      return jsonb_build_object('error', 'Enter a reason for rejecting it.');
    end if;

    -- Every receipt on the revision must have a line to go back to.
    select count(*) into v_orphans
      from public.grn_lines g
      join public.po_lines l on l.id = g.po_line_id
     where l.po_id = p_po_id
       and not exists (select 1 from public.po_lines o where o.id = l.revised_from_line_id and o.po_id = v_prev.id);
    if v_orphans > 0 then
      return jsonb_build_object('error', format('%s has goods received against a line that isn''t on %s, so it can''t be rejected.', v_po.po_no, v_prev.po_no));
    end if;

    update public.purchase_orders set status = 'sent', superseded_by = null where id = v_prev.id;

    update public.po_lines
       set line_status = case when status_before_revision = 'cancelled' then 'cancelled'::public.po_line_status else 'pending'::public.po_line_status end,
           qty_received = 0,
           status_before_revision = null
     where po_id = v_prev.id;

    -- Moving each receipt fires rollup_po_line, which recounts that line and
    -- the PO's status from the GRNs.
    update public.grn_lines g
       set po_line_id = l.revised_from_line_id
      from public.po_lines l
     where l.id = g.po_line_id and l.po_id = p_po_id;

    perform public.recompute_po_status(v_prev.id);

    update public.po_lines set line_status = 'cancelled', qty_received = 0 where po_id = p_po_id;

    update public.purchase_orders
       set status = 'cancelled',
           rejected_by = v_actor,
           rejected_at = now(),
           rejection_reason = coalesce(v_reason, 'Discarded by the person who made it.')
     where id = p_po_id;

    if v_po.created_by is distinct from v_actor then
      insert into public.notifications(type, message, link_path, created_by, recipient_id)
      values ('po_rejected',
              format('%s rejected %s: %s. %s is back in force.', coalesce(v_name, 'An approver'), v_po.po_no, v_reason, v_prev.po_no),
              '/purchase-orders/' || p_po_id, v_actor, v_po.created_by);
    end if;

    return jsonb_build_object('ok', true, 'restored_id', v_prev.id, 'restored_po_no', v_prev.po_no);
  end if;

  -- A brand-new PO: send it back to draft.
  if v_po.status <> 'pending_signature' then
    return jsonb_build_object('error', 'This PO is still a draft — edit it, or delete it if it isn''t needed.');
  end if;
  if not (v_is_signer or v_is_admin) then
    return jsonb_build_object('error', 'Only the approver whose turn it is to sign, or an Admin / Founder, can reject this PO.');
  end if;
  if v_reason is null then
    return jsonb_build_object('error', 'Enter a reason for rejecting it.');
  end if;

  delete from public.document_signatures where document_type = 'po' and document_id = p_po_id;

  update public.purchase_orders
     set status = 'draft', rejected_by = v_actor, rejected_at = now(), rejection_reason = v_reason
   where id = p_po_id;

  if v_po.created_by is distinct from v_actor then
    insert into public.notifications(type, message, link_path, created_by, recipient_id)
    values ('po_rejected',
            format('%s sent %s back to draft: %s', coalesce(v_name, 'An approver'), v_po.po_no, v_reason),
            '/purchase-orders/' || p_po_id, v_actor, v_po.created_by);
  end if;

  return jsonb_build_object('ok', true, 'sent_back', true);
end; $function$;

revoke execute on function public.reject_po(uuid, text) from anon, public;
grant  execute on function public.reject_po(uuid, text) to authenticated;

-- 6. Goods can only be received against a PO that has been signed and sent.
--    The lookup runs as definer so roles that can't read purchase_orders
--    (e.g. the floor) still get the check.
create or replace function public._po_line_po(p_line_id uuid, out po_no text, out status public.po_status)
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select po.po_no, po.status
    from public.po_lines l join public.purchase_orders po on po.id = l.po_id
   where l.id = p_line_id;
$function$;

revoke all on function public._po_line_po(uuid) from public, anon;
grant execute on function public._po_line_po(uuid) to authenticated;

create or replace function public.grn_line_before_insert()
 returns trigger
 language plpgsql
 set search_path to 'public'
as $function$
declare
  v_ord  numeric;
  v_recv numeric;
  v_err  text;
  v_po_no     text;
  v_po_status public.po_status;
begin
  if new.po_line_id is null and new.project_id is null then new.is_untagged := true; end if;

  if new.po_line_id is not null then
    select x.po_no, x.status into v_po_no, v_po_status from public._po_line_po(new.po_line_id) x;
    if v_po_status not in ('sent', 'partial', 'completed') then
      raise exception '% hasn''t been signed and sent (it is %), so nothing can be received against it.',
        v_po_no, replace(v_po_status::text, '_', ' ')
        using errcode = 'check_violation';
    end if;
  end if;

  if new.po_line_id is not null and new.jw_line_id is null then
    v_err := public.po_line_over_receipt_error(new.po_line_id, new.qty_received);
    if v_err is not null then
      raise exception '%', v_err using errcode = 'check_violation';
    end if;
  end if;

  if new.jw_line_id is not null then
    select l.qty_sent,
           greatest(coalesce(l.qty_returned, 0),
                    coalesce((select sum(g.qty_received) from public.grn_lines g where g.jw_line_id = l.id), 0))
      into v_ord, v_recv
      from public.job_work_lines l where l.id = new.jw_line_id;

    if v_ord is not null and v_recv + new.qty_received > v_ord + 1e-6 then
      raise exception
        'Over-receipt blocked: job-work line has % remaining (sent %, already received or awaiting inspection %); this GRN line adds %.',
        greatest(v_ord - v_recv, 0), v_ord, v_recv, new.qty_received
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end $function$;
