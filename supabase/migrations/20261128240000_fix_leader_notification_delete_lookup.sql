create or replace function public.delete_group_notification(p_notification_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target_group text;
  target_event uuid;
  deleted_count integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  -- Resolve the notification first; authorization is based on group leadership,
  -- not on whether the leader happens to have a personal inbox copy.
  select group_id, event_id
    into target_group, target_event
  from public.notifications
  where id = p_notification_id;

  if not found then
    raise exception 'Notification not found';
  end if;

  if not public.is_group_leader(target_group) then
    raise exception 'Only a group leader can delete notifications for everyone';
  end if;

  if target_event is not null then
    delete from public.notifications
    where group_id = target_group and event_id = target_event;
  else
    -- Homework decisions are personal events, so remove only this inbox entry.
    delete from public.notifications
    where id = p_notification_id and group_id = target_group;
  end if;

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke all on function public.delete_group_notification(uuid) from public, anon;
grant execute on function public.delete_group_notification(uuid) to authenticated;
