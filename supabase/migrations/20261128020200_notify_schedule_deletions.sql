create or replace function public.notify_group_record_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  recipient_id uuid;
  actor uuid := auth.uid();
  suggestion_owner uuid;
  subject_name text;
  old_status text;
  new_status text;
  notice_title text;
  notice_body text;
begin
  if tg_op = 'DELETE' and old.collection_name = 'lessons' then
    subject_name := coalesce(nullif(old.data->>'subject',''),'Занятие');
    for recipient_id in select user_id from public.group_members where group_id = old.group_id and user_id is distinct from actor loop
      insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
      values(old.group_id,recipient_id,actor,'schedule_changed','Пара удалена из расписания',
        subject_name || ' больше не будет в расписании.',jsonb_build_object('lessonId',old.record_id,'removed',true));
    end loop;
    return old;
  elsif tg_op = 'UPDATE' and new.collection_name = 'taskSuggestions' then
    old_status := old.data->>'status';
    new_status := new.data->>'status';
    if old_status = 'pending' and new_status in ('approved','rejected') then
      suggestion_owner := coalesce(nullif(new.data->>'submittedBy','')::uuid,new.owner_user_id);
      if suggestion_owner is not null then
        insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
        values(new.group_id,suggestion_owner,actor,
          case when new_status = 'approved' then 'homework_approved' else 'homework_rejected' end,
          case when new_status = 'approved' then 'Предложение ДЗ принято' else 'Предложение ДЗ отклонено' end,
          coalesce(nullif(new.data->>'title',''),nullif(new.data->>'subject',''),'Твоё предложение домашнего задания'),
          jsonb_build_object('suggestionId',new.record_id,'publishedTaskId',new.data->>'publishedTaskId'));
      end if;
    end if;
  elsif new.collection_name = 'lessons' and (tg_op = 'INSERT' or
    (old.data->>'subject',old.data->>'weekday',old.data->>'weekNumber',old.data->>'startsAt',old.data->>'endsAt',old.data->>'room',old.data->>'periodCount')
    is distinct from
    (new.data->>'subject',new.data->>'weekday',new.data->>'weekNumber',new.data->>'startsAt',new.data->>'endsAt',new.data->>'room',new.data->>'periodCount')) then
    subject_name := coalesce(nullif(new.data->>'subject',''),'Занятие');
    notice_title := case when tg_op = 'INSERT' then 'Добавлена новая пара' else 'Изменение расписания' end;
    notice_body := subject_name || ' · ' || coalesce(new.data->>'startsAt','время уточняется') || '–' ||
      coalesce(new.data->>'endsAt','') || ', ' || coalesce(new.data->>'room','аудитория не указана');
    for recipient_id in select user_id from public.group_members where group_id = new.group_id and user_id is distinct from actor loop
      insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
      values(new.group_id,recipient_id,actor,'schedule_changed',notice_title,notice_body,
        jsonb_build_object('lessonId',new.record_id,'weekday',new.data->>'weekday','weekNumber',new.data->>'weekNumber'));
    end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists group_record_notifications on public.group_records;
create trigger group_record_notifications after insert or update or delete on public.group_records
for each row execute function public.notify_group_record_changes();
revoke all on function public.notify_group_record_changes() from public,anon,authenticated;