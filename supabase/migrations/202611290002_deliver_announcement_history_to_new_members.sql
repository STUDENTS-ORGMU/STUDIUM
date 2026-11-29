-- Backfill the group's announcement history into a newly joined student's inbox.
-- Existing recipients keep their original inbox rows and read states.
create or replace function public.deliver_announcement_history_to_new_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.role <> 'student' then
    return new;
  end if;

  insert into public.notifications (
    group_id, user_id, actor_id, type, title, body, metadata, created_at, event_id
  )
  select
    new.group_id,
    new.user_id,
    announcement.actor_id,
    'announcement',
    announcement.title,
    announcement.body,
    announcement.metadata,
    announcement.created_at,
    announcement.event_id
  from (
    select distinct on (n.event_id)
      n.actor_id, n.type, n.title, n.body, n.metadata, n.created_at, n.event_id
    from public.notifications n
    where n.group_id = new.group_id
      and n.type = 'announcement'
      and n.event_id is not null
    order by n.event_id, n.created_at asc, n.id asc
  ) announcement;

  return new;
end;
$$;

revoke all on function public.deliver_announcement_history_to_new_member() from public, anon, authenticated;

drop trigger if exists deliver_announcement_history_after_join on public.group_members;
create trigger deliver_announcement_history_after_join
  after insert on public.group_members
  for each row
  execute function public.deliver_announcement_history_to_new_member();
