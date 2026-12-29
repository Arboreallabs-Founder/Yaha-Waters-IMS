-- Apply together with the release of the new project form.
-- Extends the 0123 rules to every project: a new project must have a company
-- and gets an automatic number, and editing an older project's details asks for
-- its customer PO no. and dates if they are missing.

drop trigger trg_projects_guard_details_ins on public.projects;
drop trigger trg_projects_guard_details_upd on public.projects;

create trigger trg_projects_guard_details_ins
  before insert on public.projects
  for each row execute function public.projects_guard_details();

create trigger trg_projects_guard_details_upd
  before update on public.projects
  for each row execute function public.projects_guard_details();
