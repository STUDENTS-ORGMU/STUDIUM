-- Make group announcement delivery idempotent.
-- A client-generated request_id identifies one intentional press of "Send to all".
create table if not exists public.announcement_broadcast_requests (
  id uuid primary key default gen_random_uuid(),
  group_id text not null references public.study_groups(id) on delete cascade,
  request_id uuid not null,
  created_by uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (group_id, request_id)
);

alter table public.announcement_broadcast_requests enable row level security;
revoke all on public.announcement_broadcast_requests from public, anon, authenticated;

create or replace function public.create_group_announcement(
  p_group_id text,
  p_title text,
  p_body text,
  p_request_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_count integer;
  broadcast_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not public.is_group_leader(p_group_id) then
    raise exception 'Only a group leader can send announcements';
  end if;
  if p_request_id is null then raise exception 'Missing announcement request id'; end if;
  if length(btrim(coalesce(p_title,''))) < 2 or length(btrim(coalesce(p_title,''))) > 120 then
    raise exception 'Announcement title must contain 2 to 120 characters';
  end if;
  if length(btrim(coalesce(p_body,''))) < 1 or length(btrim(coalesce(p_body,''))) > 3000 then
    raise exception 'Announcement text must contain 1 to 3000 characters';
  end if;

  insert into public.announcement_broadcast_requests(group_id, request_id, created_by)
  values (p_group_id, p_request_id, auth.uid())
  on conflict (group_id, request_id) do nothing
  returning id into broadcast_id;

  -- A retry of the same form submission must not create another announcement.
  if broadcast_id is null then
    return 0;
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

revoke all on function public.create_group_announcement(text,text,text,uuid) from public, anon;
grant execute on function public.create_group_announcement(text,text,text,uuid) to authenticated;

-- Prevent older clients from calling the non-idempotent three-argument endpoint.
revoke all on function public.create_group_announcement(text,text,text) from public, anon, authenticated;
