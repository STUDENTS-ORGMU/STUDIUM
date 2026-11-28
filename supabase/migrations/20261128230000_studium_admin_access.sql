create or replace function public.is_studium_admin()
returns boolean language sql stable security invoker set search_path = ''
as $$ select (select auth.uid()) = '5c467a35-c7f4-4d6b-b3a3-592e2a179740'::uuid $$;
revoke all on function public.is_studium_admin() from public,anon;
grant execute on function public.is_studium_admin() to authenticated;
drop policy if exists "studium admin full access" on public.study_groups;
create policy "studium admin full access" on public.study_groups for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.group_members;
create policy "studium admin full access" on public.group_members for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.group_records;
create policy "studium admin full access" on public.group_records for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.profiles;
create policy "studium admin full access" on public.profiles for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.invite_codes;
create policy "studium admin full access" on public.invite_codes for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.notifications;
create policy "studium admin full access" on public.notifications for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.notification_reactions;
create policy "studium admin full access" on public.notification_reactions for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
drop policy if exists "studium admin full access" on public.username_logins;
create policy "studium admin full access" on public.username_logins for all to authenticated using (public.is_studium_admin()) with check (public.is_studium_admin());
create or replace function public.is_group_member(target_group_id text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.is_studium_admin()
    or exists(select 1 from public.group_members m where m.group_id=target_group_id and m.user_id=auth.uid());
$$;
create or replace function public.is_group_leader(target_group_id text)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select public.is_studium_admin()
    or exists(select 1 from public.group_members m where m.group_id=target_group_id and m.user_id=auth.uid() and m.role='leader');
$$;

drop policy if exists "studium admin full storage access" on storage.objects;
create policy "studium admin full storage access" on storage.objects
for all to authenticated
using (public.is_studium_admin())
with check (public.is_studium_admin());
