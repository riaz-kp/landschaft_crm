-- Landschaft CRM — design project accounts, person by person (LC-29).
--
-- An employee record can carry "designAccounts": true. That person sees the
-- contract value and payments of design projects although their role has no
-- Accounts access (frontend/src/domain/money.ts). It is a setting on the person
-- and not on the role, because people who share a role do not all get it.
--
-- 1. app.guard_employee(): only someone who sees Accounts can give it or take
--    it away, so nobody can switch it on for themselves.
-- 2. Gives it to the Design Project Manager Saikrishna and to Musthafa.

create or replace function app.guard_employee() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  changed boolean;
begin
  -- The service role (Edge Functions, migrations) is not a signed-in employee.
  if auth.uid() is null then return new; end if;

  -- Only the super admin or the CEO hands out, or takes away, the top two roles.
  if not app.is_top() then
    if tg_op = 'INSERT' then
      changed := (new.data ->> 'role') in ('super_admin', 'ceo');
    else
      changed := (old.data ->> 'role') is distinct from (new.data ->> 'role')
        and ((old.data ->> 'role') in ('super_admin', 'ceo') or (new.data ->> 'role') in ('super_admin', 'ceo'));
    end if;
    if coalesce(changed, false) then
      raise exception 'Only a Super Admin or the CEO can give or change that role.' using errcode = '42501';
    end if;
  end if;

  -- Design project accounts are given by someone who sees Accounts themselves.
  if tg_op = 'INSERT' then
    changed := coalesce((new.data ->> 'designAccounts')::boolean, false);
  else
    changed := coalesce((new.data ->> 'designAccounts')::boolean, false)
      is distinct from coalesce((old.data ->> 'designAccounts')::boolean, false);
  end if;
  if changed and not (app.can('Employees', case when tg_op = 'INSERT' then 'create' else 'edit' end) and app.can('Accounts', 'view')) then
    raise exception 'Only an Employees manager who can see Accounts can give or take away design project accounts.' using errcode = '42501';
  end if;

  -- Editing your own profile: what sets your access, place and pay stays as it was.
  if tg_op = 'UPDATE' and not app.can('Employees', 'edit') then
    select bool_or((new.data -> k) is distinct from (old.data -> k)) into changed
    from unnest(array['role', 'department', 'designation', 'reportsTo', 'monthlySalary', 'responsibilities', 'joinedOn']) k;
    if changed then
      raise exception 'Your role, department, reporting line and salary are set by an Employees manager.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

-- Matched by name and role together, and it stops if that is not exactly these two people.
do $$
declare
  given integer;
begin
  update public.employees
  set data = data || '{"designAccounts": true}'::jsonb
  where (data ->> 'role' = 'design_pm' and lower(replace(data ->> 'name', ' ', '')) like 'saikrishna%')
     or (data ->> 'role' = 'design_member' and lower(data ->> 'name') like 'musthafa%');
  get diagnostics given = row_count;
  if given <> 2 then
    raise exception 'Expected Saikrishna and Musthafa, matched % people', given;
  end if;
end;
$$;
