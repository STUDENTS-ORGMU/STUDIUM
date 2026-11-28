-- STUDIUM personal inbox and group event notifications.
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  group_id text not null references public.study_groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  type text not null check (type in ('homework_approved','homework_rejected','schedule_changed','member_joined','announcement')),
  title text not null,
  body text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_user_created_idx
  on public.notifications(user_id, created_at desc);
create index if not exists notifications_group_created_idx
  on public.notifications(group_id, created_at desc);

alter table public.notifications enable row level security;
drop policy if exists "users read own notifications" on public.notifications;
create policy "users read own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "users mark own notifications read" on public.notifications;
create policy "users mark own notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
revoke all on public.notifications from anon, authenticated;
grant select, update on public.notifications to authenticated;

-- Notify group members when a homework suggestion receives a final decision
-- or when a lesson is added/changed. The trigger runs with table-owner rights
-- so notification delivery does not depend on client-side fan-out.
create or replace function public.notify_group_record_changes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  recipient_id uuid;
  actor uuid := auth.uid();
  suggestion_owner uuid;
  subject_name text;
  old_status text;
  new_status text;
  notice_title text;
  notice_body text;
  notice_type text;
begin
  if tg_op = 'UPDATE' and new.collection_name = 'taskSuggestions' then
    old_status := old.data->>'status';
    new_status := new.data->>'status';
    if old_status = 'pending' and new_status in ('approved','rejected') then
      suggestion_owner := coalesce(new.owner_user_id, nullif(new.data->>'submittedBy','')::uuid);
      if suggestion_owner is not null then
        insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
        values (
          new.group_id, suggestion_owner, actor,
          case when new_status = 'approved' then 'homework_approved' else 'homework_rejected' end,
          case when new_status = 'approved' then 'Предложение ДЗ принято' else 'Предложение ДЗ отклонено' end,
          coalesce(nullif(new.data->>'title',''), nullif(new.data->>'subject',''), 'Твоё предложение домашнего задания'),
          jsonb_build_object('suggestionId',new.record_id,'publishedTaskId',new.data->>'publishedTaskId')
        );
      end if;
    end if;
  elsif new.collection_name = 'lessons' and (tg_op = 'INSERT' or
    (old.data->>'subject',old.data->>'weekday',old.data->>'weekNumber',old.data->>'startsAt',old.data->>'endsAt',old.data->>'room',old.data->>'periodCount')
    is distinct from
    (new.data->>'subject',new.data->>'weekday',new.data->>'weekNumber',new.data->>'startsAt',new.data->>'endsAt',new.data->>'room',new.data->>'periodCount')) then
    subject_name := coalesce(nullif(new.data->>'subject',''),'Занятие');
    notice_type := 'schedule_changed';
    notice_title := case when tg_op = 'INSERT' then 'Добавлена новая пара' else 'Изменение расписания' end;
    notice_body := subject_name || ' · ' ||
      coalesce(new.data->>'startsAt','время уточняется') || '–' ||
      coalesce(new.data->>'endsAt','') || ', ' ||
      coalesce(new.data->>'room','аудитория не указана');
    for recipient_id in select user_id from public.group_members
      where group_id = new.group_id and user_id is distinct from actor
    loop
      insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
      values(new.group_id,recipient_id,actor,notice_type,notice_title,notice_body,
        jsonb_build_object('lessonId',new.record_id,'weekday',new.data->>'weekday','weekNumber',new.data->>'weekNumber'));
    end loop;
  end if;
  return new;
end;
$$;

drop trigger if exists group_record_notifications on public.group_records;
create trigger group_record_notifications
  after insert or update on public.group_records
  for each row execute function public.notify_group_record_changes();

-- Notify the group when a new student joins.
create or replace function public.notify_new_group_member()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  joined_name text;
  recipient_id uuid;
begin
  if new.role <> 'student' then return new; end if;
  joined_name := coalesce(nullif(new.display_name,''),'Новый студент');
  for recipient_id in select user_id from public.group_members where group_id = new.group_id
  loop
    insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
    values(new.group_id,recipient_id,new.user_id,'member_joined','Новый одногруппник',
      joined_name || ' присоединился к группе.',
      jsonb_build_object('memberId',new.user_id));
  end loop;
  return new;
end;
$$;
drop trigger if exists group_member_join_notification on public.group_members;
create trigger group_member_join_notification
  after insert on public.group_members
  for each row execute function public.notify_new_group_member();

-- A single announcement is stored as an inbox item for every group member.
create or replace function public.create_group_announcement(p_title text, p_body text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted_count integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not public.is_group_leader((select gm.group_id from public.group_members gm where gm.user_id=auth.uid() and gm.role='leader' limit 1)) then
    raise exception 'Only a group leader can send announcements';
  end if;
  if length(btrim(coalesce(p_title,''))) < 2 or length(btrim(coalesce(p_title,''))) > 120 then
    raise exception 'Announcement title must contain 2 to 120 characters';
  end if;
  if length(btrim(coalesce(p_body,''))) < 1 or length(btrim(coalesce(p_body,''))) > 3000 then
    raise exception 'Announcement text must contain 1 to 3000 characters';
  end if;
  insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
  select gm.group_id,gm.user_id,auth.uid(),'announcement',btrim(p_title),btrim(p_body),'{}'::jsonb
  from public.group_members gm
  where gm.group_id = (
    select group_id from public.group_members
    where user_id=auth.uid() and role='leader'
    order by joined_at limit 1
  );
  get diagnostics inserted_count = row_count;
  return inserted_count;
end;
$$;
revoke all on function public.create_group_announcement(text,text) from public, anon;
grant execute on function public.create_group_announcement(text,text) to authenticated;
