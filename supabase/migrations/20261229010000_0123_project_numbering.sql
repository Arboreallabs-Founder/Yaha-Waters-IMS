-- Automatic project numbers: <company>/<calendar year>/<series>, e.g.
-- YWSPL/2026/001 and YWS/2026/001. Each company counts separately and starts
-- again at 001 every January (India time). A deleted project's number is not
-- used again, which is why the count is kept in its own table.
--
-- Projects created before this keep their hand-typed number and have no company.
-- This migration only covers projects that have a company, so the old New
-- project form keeps working; 0124 extends the rules to every project.

alter table public.projects
  add column company text check (company in ('YWSPL', 'YWS')),
  add column project_name text,
  add column is_internal boolean not null default false;

-- What lists, dropdowns and prints show: "YWSPL/2026/001 - VTL PH2 TAG1".
alter table public.projects
  add column project_label text generated always as (
    project_no || case when btrim(coalesce(project_name, '')) = '' then '' else ' - ' || btrim(project_name) end
  ) stored;

create table public.project_number_counters (
  company text not null,
  year    integer not null,
  last_no integer not null,
  primary key (company, year)
);
alter table public.project_number_counters enable row level security;
revoke all on public.project_number_counters from anon, authenticated;

create or replace function public.projects_guard_details()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_signed_in boolean := auth.uid() is not null;
  v_year int := extract(year from now() at time zone 'Asia/Kolkata')::int;
  v_no   int;
  v_po   text;
begin
  -- Imports and other server-side jobs (no signed-in user) may bring their own number.
  if not v_signed_in and (tg_op = 'UPDATE' or new.company is null) then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.project_no is distinct from old.project_no or new.company is distinct from old.company then
      raise exception 'The project number can''t be changed.';
    end if;
    -- Moving the phase or ticking "No BOM needed" must not ask for missing details.
    if (new.project_name, new.customer_id, new.customer_po_number, new.customer_po_value, new.order_date, new.delivery_date, new.is_internal)
       is not distinct from
       (old.project_name, old.customer_id, old.customer_po_number, old.customer_po_value, old.order_date, old.delivery_date, old.is_internal) then
      return new;
    end if;
  elsif new.company is null then
    raise exception 'Choose the company: YWSPL or YWS.';
  end if;

  if new.is_internal and (tg_op = 'INSERT' or not old.is_internal) or (tg_op = 'UPDATE' and old.is_internal and not new.is_internal) then
    if v_signed_in and not public.auth_is_full_admin() then
      raise exception 'Only an Admin can mark a project as internal.';
    end if;
  end if;

  -- Projects from before automatic numbers (no company) carry their name in the number.
  if new.company is not null and btrim(coalesce(new.project_name, '')) = '' then
    raise exception 'Enter the project name.';
  end if;

  if not new.is_internal then
    v_po := upper(regexp_replace(coalesce(new.customer_po_number, ''), '[^[:alnum:]]', '', 'g'));
    if v_po = '' or v_po ~ '^0+$' or v_po in ('NA', 'NIL', 'NONE', 'TBD') then
      raise exception 'Enter the customer PO no. It can''t be blank, NA or 0.';
    end if;
    if new.order_date is null or new.delivery_date is null then
      raise exception 'Enter the order date and the delivery date.';
    end if;
  end if;
  if new.delivery_date < new.order_date then
    raise exception 'The delivery date can''t be before the order date.';
  end if;

  if tg_op = 'INSERT' then
    insert into public.project_number_counters as c (company, year, last_no)
    values (new.company, v_year, 1)
    on conflict (company, year) do update set last_no = c.last_no + 1
    returning last_no into v_no;
    new.project_no := new.company || '/' || v_year || '/' || lpad(v_no::text, greatest(3, length(v_no::text)), '0');
  end if;
  return new;
end $$;

revoke all on function public.projects_guard_details() from public, anon, authenticated;

create trigger trg_projects_guard_details_ins
  before insert on public.projects
  for each row when (new.company is not null)
  execute function public.projects_guard_details();

create trigger trg_projects_guard_details_upd
  before update on public.projects
  for each row when (new.company is not null or old.company is not null)
  execute function public.projects_guard_details();
