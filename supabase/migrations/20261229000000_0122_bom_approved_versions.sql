-- Keep a frozen copy of every approved project BOM.
--
-- When a BOM goes for approval again, the approver sees what changed since the
-- version last approved. Regenerating a BOM replaces its lines, so the approved
-- version has to be saved at the moment of approval. A trigger does it, so no
-- approval can skip it. The table is read-only for the app, and only people who
-- can approve a BOM (Admin / Team Lead, not a Factory Admin) can read it.

create table public.bom_approved_versions (
  id          uuid primary key default gen_random_uuid(),
  bom_id      uuid not null references public.boms(id) on delete cascade,
  version_no  integer not null,
  approved_at timestamptz not null,
  approved_by uuid references public.profiles(id) on delete set null,
  -- [{component_id, component_no, name, required_qty, source, note}]
  lines       jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  unique (bom_id, version_no)
);

create index bom_approved_versions_approved_by_idx on public.bom_approved_versions (approved_by);

alter table public.bom_approved_versions enable row level security;
revoke all on public.bom_approved_versions from anon, authenticated;
grant select on public.bom_approved_versions to authenticated;

create policy bom_approved_versions_sel on public.bom_approved_versions
  for select to authenticated
  using (public.auth_role() in ('admin', 'team_lead') and not public.auth_is_factory_admin());

create or replace function public.boms_save_approved_version()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
begin
  insert into public.bom_approved_versions (bom_id, version_no, approved_at, approved_by, lines)
  select new.id,
         coalesce((select max(v.version_no) from public.bom_approved_versions v where v.bom_id = new.id), 0) + 1,
         coalesce(new.approved_at, now()),
         new.approved_by,
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'component_id', l.component_id, 'component_no', c.component_no, 'name', c.name,
                    'required_qty', l.required_qty, 'source', l.source, 'note', l.note) order by c.component_no)
           from public.bom_lines l
           left join public.components c on c.id = l.component_id
           where l.bom_id = new.id), '[]'::jsonb);
  return null;
end $$;

revoke all on function public.boms_save_approved_version() from public, anon, authenticated;

create trigger trg_boms_save_approved_version_ins
  after insert on public.boms
  for each row when (new.status = 'approved')
  execute function public.boms_save_approved_version();

create trigger trg_boms_save_approved_version_upd
  after update on public.boms
  for each row when (new.status = 'approved' and old.status is distinct from new.status)
  execute function public.boms_save_approved_version();

-- Existing BOMs, 1: approved now. Their lines haven't changed since approval.
insert into public.bom_approved_versions (bom_id, version_no, approved_at, approved_by, lines)
select b.id, 1, coalesce(b.approved_at, b.first_approved_at), b.approved_by,
       coalesce((
         select jsonb_agg(jsonb_build_object(
                  'component_id', l.component_id, 'component_no', c.component_no, 'name', c.name,
                  'required_qty', l.required_qty, 'source', l.source, 'note', l.note) order by c.component_no)
         from public.bom_lines l
         left join public.components c on c.id = l.component_id
         where l.bom_id = b.id), '[]'::jsonb)
from public.boms b
where b.status = 'approved';

-- Existing BOMs, 2: approved once, since edited and not approved again. Rebuild
-- the lines as they stood at that approval from the change history: the last
-- event of each line up to then, unless that event deleted it. The approver
-- comes from the approval notification, where there was one.
insert into public.bom_approved_versions (bom_id, version_no, approved_at, approved_by, lines)
select b.id, 1, b.first_approved_at,
       (select pr.id
        from public.notifications n
        join public.profiles pr on n.message like pr.full_name || ' approved the BOM for %'
        where n.project_id = b.project_id and n.type::text = 'bom_approved'
          and n.created_at between b.first_approved_at - interval '1 minute' and b.first_approved_at + interval '1 minute'
        limit 1),
       s.lines
from public.boms b
cross join lateral (
  select jsonb_agg(jsonb_build_object(
           'component_id', e.d->>'component_id', 'component_no', c.component_no, 'name', c.name,
           'required_qty', (e.d->>'required_qty')::numeric, 'source', e.d->>'source', 'note', e.d->>'note') order by c.component_no) as lines
  from (
    select distinct on (a.row_id) a.action, a.new_data as d
    from public.audit_log a
    where a.table_name = 'bom_lines'
      and coalesce(a.new_data, a.old_data)->>'bom_id' = b.id::text
      and a.occurred_at <= b.first_approved_at
    order by a.row_id, a.occurred_at desc
  ) e
  left join public.components c on c.id = (e.d->>'component_id')::uuid
  where e.action <> 'delete'
) s
where b.status <> 'approved' and b.first_approved_at is not null and s.lines is not null;
