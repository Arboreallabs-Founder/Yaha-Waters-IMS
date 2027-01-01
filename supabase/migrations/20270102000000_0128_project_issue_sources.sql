-- Where the material issued to a project came from.
--
-- The Material Status report showed "Received Qty" (only GRNs tagged to the
-- project) next to "WIP Qty" (everything issued, including from general stock
-- or another project's receipts), so WIP looked like it had no GRN behind it.
-- This traces every issue back to the GRN its stock originally came in on —
-- following lot splits (parent_lot_id / source_lot_id) up to the first lot
-- that carries a GRN line — so the report can show each source with its date.
--
-- Same scope as v_project_consumption: issue and return movements tagged to
-- the project, job-work sends excluded. Runs as the caller, so RLS applies.

create or replace function public.project_issue_sources(p_project_id uuid)
 returns table (
   component_id   uuid,
   qty            numeric,
   source_kind    text,   -- this_project | stock | other_project | no_grn
   grn_id         uuid,
   grn_no         text,
   received_at    timestamptz,
   po_no          text,
   from_project_id uuid,
   from_project_no text
 )
 language sql
 stable
 security invoker
 set search_path to 'public'
as $function$
  with recursive issued as (
    select m.lot_id, m.component_id, sum(-m.qty) as qty
      from public.stock_movements m
     where m.project_id = p_project_id
       and m.movement_type in ('issue', 'return')
       and m.reference_type is distinct from 'job_work'
       and m.lot_id is not null
     group by m.lot_id, m.component_id
    having sum(-m.qty) <> 0
  ),
  chain as (
    select i.lot_id as start_id, l.id as cur_id, l.grn_line_id,
           coalesce(l.source_lot_id, l.parent_lot_id) as up, 0 as depth
      from issued i join public.inventory_lots l on l.id = i.lot_id
    union all
    select c.start_id, p.id, p.grn_line_id, coalesce(p.source_lot_id, p.parent_lot_id), c.depth + 1
      from chain c join public.inventory_lots p on p.id = c.up
     where c.grn_line_id is null and c.depth < 25
  ),
  origin as (
    select distinct on (start_id) start_id, grn_line_id
      from chain
     order by start_id, (grn_line_id is null), depth
  )
  select i.component_id,
         sum(i.qty) as qty,
         case when gl.id is null then 'no_grn'
              when gl.project_id = p_project_id then 'this_project'
              when gl.project_id is null then 'stock'
              else 'other_project' end as source_kind,
         g.id, g.grn_no, g.received_at, po.po_no,
         gl.project_id, pr.project_no
    from issued i
    left join origin o on o.start_id = i.lot_id
    left join public.grn_lines gl on gl.id = o.grn_line_id
    left join public.grns g on g.id = gl.grn_id
    left join public.po_lines pl on pl.id = gl.po_line_id
    left join public.purchase_orders po on po.id = pl.po_id
    left join public.projects pr on pr.id = gl.project_id
   group by i.component_id, 3, g.id, g.grn_no, g.received_at, po.po_no, gl.project_id, pr.project_no;
$function$;

revoke execute on function public.project_issue_sources(uuid) from anon, public;
grant  execute on function public.project_issue_sources(uuid) to authenticated;
