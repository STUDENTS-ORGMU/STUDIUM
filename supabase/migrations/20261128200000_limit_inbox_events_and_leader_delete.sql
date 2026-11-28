-- Keep only the three requested inbox event types.
alter table public.notifications drop constraint if exists notifications_type_check;
delete from public.notifications where type not in ('homework_approved','homework_rejected','announcement');
alter table public.notifications add constraint notifications_type_check
  check (type in ('homework_approved','homework_rejected','announcement'));

-- Schedule changes and new group members no longer create inbox notifications.
drop trigger if exists group_member_join_notification on public.group_members;
drop function if exists public.notify_new_group_member();

create or replace function public.notify_group_record_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor uuid := auth.uid();
  suggestion_owner uuid;
  old_status text;
  new_status text;
begin
  if tg_op = 'UPDATE' and new.collection_name = 'taskSuggestions' then
    old_status := old.data->>'status';
    new_status := new.data->>'status';
    if old_status = 'pending' and new_status in ('approved','rejected') then
      suggestion_owner := coalesce(nullif(new.data->>'submittedBy','')::uuid,new.owner_user_id);
      if suggestion_owner is not null then
        insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
        values (
          new.group_id,suggestion_owner,actor,
          case when new_status = 'approved' then 'homework_approved' else 'homework_rejected' end,
          case when new_status = 'approved' then 'Предложение ДЗ принято' else 'Предложение ДЗ отклонено' end,
          coalesce(nullif(new.data->>'title',''),nullif(new.data->>'subject',''),'Твоё предложение домашнего задания'),
          jsonb_build_object('suggestionId',new.record_id,'publishedTaskId',new.data->>'publishedTaskId')
        );
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.notify_group_record_changes() from public,anon,authenticated;

-- A group leader may delete notifications from their own inbox only.
drop policy if exists "leaders delete own group notifications" on public.notifications;
create policy "leaders delete own group notifications" on public.notifications
  for delete to authenticated
  using (user_id = (select auth.uid()) and public.is_group_leader(group_id));
grant delete on public.notifications to authenticated;