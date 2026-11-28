alter table public.notifications
  add column if not exists event_id uuid;

with broadcast_groups as (
  select group_id, created_at, title, body, gen_random_uuid() as event_id
  from public.notifications
  where type = 'announcement' and event_id is null
  group by group_id, created_at, title, body
)
update public.notifications n
set event_id = b.event_id
from broadcast_groups b
where n.type = 'announcement'
  and n.event_id is null
  and n.group_id = b.group_id
  and n.created_at = b.created_at
  and n.title = b.title
  and n.body = b.body;

create or replace function public.create_group_announcement(p_group_id text, p_title text, p_body text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_count integer;
  broadcast_id uuid := gen_random_uuid();
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not public.is_group_leader(p_group_id) then
    raise exception 'Only a group leader can send announcements';
  end if;
  if length(btrim(coalesce(p_title,''))) < 2 or length(btrim(coalesce(p_title,''))) > 120 then
    raise exception 'Announcement title must contain 2 to 120 characters';
  end if;
  if length(btrim(coalesce(p_body,''))) < 1 or length(btrim(coalesce(p_body,''))) > 3000 then
    raise exception 'Announcement text must contain 1 to 3000 characters';
  end if;
  insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata,event_id)
  select gm.group_id,gm.user_id,auth.uid(),'announcement',btrim(p_title),btrim(p_body),
    jsonb_build_object('broadcastId',broadcast_id),broadcast_id
  from public.group_members gm
  where gm.group_id = p_group_id;
  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;
revoke all on function public.create_group_announcement(text,text,text) from public,anon;
grant execute on function public.create_group_announcement(text,text,text) to authenticated;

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
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select group_id,event_id into target_group,target_event
  from public.notifications
  where id = p_notification_id and user_id = auth.uid();
  if not found then raise exception 'Notification not found in your inbox'; end if;
  if not public.is_group_leader(target_group) then
    raise exception 'Only a group leader can delete notifications for everyone';
  end if;
  if target_event is not null then
    delete from public.notifications where group_id = target_group and event_id = target_event;
  else
    delete from public.notifications where id = p_notification_id and group_id = target_group;
  end if;
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;
revoke all on function public.delete_group_notification(uuid) from public,anon;
grant execute on function public.delete_group_notification(uuid) to authenticated;

drop policy if exists "leaders delete own group notifications" on public.notifications;
revoke delete on public.notifications from authenticated;