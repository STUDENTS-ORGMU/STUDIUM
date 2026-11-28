create table if not exists public.notification_reactions (
  id uuid primary key default gen_random_uuid(),
  group_id text not null references public.study_groups(id) on delete cascade,
  event_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  emoji text not null check (emoji in ('👍','❤️','😂','😮','🔥','🎉','😢')),
  created_at timestamptz not null default now(),
  unique (group_id,event_id,user_id,emoji)
);
create index if not exists notification_reactions_event_idx on public.notification_reactions(group_id,event_id);
alter table public.notification_reactions enable row level security;
revoke all on public.notification_reactions from anon,authenticated;
grant select on public.notification_reactions to authenticated;
drop policy if exists "group members read announcement reactions" on public.notification_reactions;
create policy "group members read announcement reactions" on public.notification_reactions
  for select to authenticated using (public.is_group_member(group_id));

create or replace function public.toggle_notification_reaction(p_notification_id uuid,p_emoji text)
returns boolean language plpgsql security definer set search_path = public as $$
declare target_group text; target_event uuid; removed boolean;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_emoji not in ('👍','❤️','😂','😮','🔥','🎉','😢') then raise exception 'Unsupported reaction'; end if;
  select group_id,event_id into target_group,target_event
  from public.notifications
  where id=p_notification_id and user_id=auth.uid() and type='announcement';
  if not found or target_event is null then raise exception 'Announcement not found in your inbox'; end if;
  if not public.is_group_member(target_group) then raise exception 'You are not a member of this group'; end if;
  delete from public.notification_reactions
  where group_id=target_group and event_id=target_event and user_id=auth.uid() and emoji=p_emoji;
  removed := found;
  if not removed then
    insert into public.notification_reactions(group_id,event_id,user_id,emoji)
    values(target_group,target_event,auth.uid(),p_emoji);
  end if;
  return not removed;
end;
$$;
revoke all on function public.toggle_notification_reaction(uuid,text) from public,anon;
grant execute on function public.toggle_notification_reaction(uuid,text) to authenticated;