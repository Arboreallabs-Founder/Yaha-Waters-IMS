-- No back-dated POs.
--
-- A new PO is dated the day it is created (India time); the date can't be
-- chosen. Editing a PO's date can't take it earlier than the day the PO was
-- first created (for a revision: the original PO's creation day). Revisions
-- keep copying the earlier revision's date as before.
--
-- Full admins (role admin, not a Factory Admin) are exempt, as are imports
-- and other server-side jobs (no signed-in user). Existing POs are left as
-- they are: the check only runs on new POs and on a changed date.

create or replace function public.auth_is_full_admin()
returns boolean
language sql stable security definer
set search_path to 'public'
as $$
  select coalesce((select role = 'admin' and not is_factory_admin from public.profiles where id = auth.uid()), false)
$$;

grant execute on function public.auth_is_full_admin() to authenticated;

create or replace function public.purchase_orders_guard_po_date()
returns trigger
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_today   date := (now() at time zone 'Asia/Kolkata')::date;
  v_created date;
begin
  if auth.uid() is null or public.auth_is_full_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' and new.root_po_id is null then
    -- A brand-new PO: always today.
    new.po_date := v_today;
    return new;
  end if;

  if tg_op = 'UPDATE' and new.po_date is not distinct from old.po_date then
    return new;
  end if;

  -- A revision copying a date already used in its chain is fine.
  if tg_op = 'INSERT' and exists (
    select 1 from public.purchase_orders
     where (id = new.root_po_id or root_po_id = new.root_po_id)
       and po_date is not distinct from new.po_date
  ) then
    return new;
  end if;

  select (created_at at time zone 'Asia/Kolkata')::date into v_created
    from public.purchase_orders
   where id = coalesce(new.root_po_id, new.id);
  v_created := coalesce(v_created, v_today);

  if new.po_date is null then
    raise exception 'PO date is required.' using errcode = 'check_violation';
  end if;
  if new.po_date < v_created then
    raise exception 'PO date can''t be before %, the day this PO was created. Only a full Admin can back-date a PO.',
      to_char(v_created, 'DD Mon YYYY')
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_purchase_orders_guard_po_date on public.purchase_orders;
create trigger trg_purchase_orders_guard_po_date
  before insert or update of po_date on public.purchase_orders
  for each row execute function public.purchase_orders_guard_po_date();
