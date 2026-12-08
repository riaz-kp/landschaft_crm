-- Comments on leads and tasks, and staff marking their own attendance.
--
-- 1. comments: one jsonb record per comment, filed under the lead's or the
--    task's stage when it was written (the lead panel's comments, the task
--    panel's daily updates). Same shape and access as the other office
--    collections; the History page records its changes like every other table.
--
-- 2. attendance: office staff already write the register (office insert /
--    update), so their own Check in / Check out needs nothing new. Foremen
--    could only read it; they may now write their own day — their own row
--    ("employee:<their id>:<date>"), marked as self-marked — and nobody else's.

create table public.comments (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);
alter table public.comments enable row level security;
create trigger stamp before update on public.comments for each row execute function app.stamp();
create trigger record_change after insert or update or delete on public.comments for each row execute function app.record_change();
create index comments_created_at on public.comments (created_at);
create index comments_subject on public.comments ((data ->> 'subjectId'));
alter publication supabase_realtime add table public.comments;
revoke all on public.comments from anon;

create policy "office read" on public.comments for select to authenticated using ((select app.is_office()));
create policy "office insert" on public.comments for insert to authenticated with check ((select app.is_office()));
create policy "office update" on public.comments for update to authenticated
  using ((select app.is_office())) with check ((select app.is_office()));
create policy "office delete" on public.comments for delete to authenticated using ((select app.is_office()));

create policy "foreman own attendance" on public.attendance for insert to authenticated
  with check (
    (select app.is_foreman())
    and id = 'employee:' || (select app.employee_id()) || ':' || (data ->> 'date')
    and data ->> 'kind' = 'employee'
    and data ->> 'personId' = (select app.employee_id())
    and (data ->> 'selfMarked')::boolean is true
  );
create policy "foreman update own attendance" on public.attendance for update to authenticated
  using (
    (select app.is_foreman())
    and data ->> 'kind' = 'employee'
    and data ->> 'personId' = (select app.employee_id())
  )
  with check (
    (select app.is_foreman())
    and id = 'employee:' || (select app.employee_id()) || ':' || (data ->> 'date')
    and data ->> 'kind' = 'employee'
    and data ->> 'personId' = (select app.employee_id())
    and (data ->> 'selfMarked')::boolean is true
  );
