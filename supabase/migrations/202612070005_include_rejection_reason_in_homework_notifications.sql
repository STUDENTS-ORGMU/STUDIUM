create or replace function public.notify_group_record_changes()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  actor uuid := auth.uid();
  suggestion_owner uuid;
  old_status text;
  new_status text;
  rejection_reason text;
begin
  if tg_op = 'UPDATE' and new.collection_name = 'taskSuggestions' then
    old_status := old.data->>'status';
    new_status := new.data->>'status';
    if old_status = 'pending' and new_status in ('approved','rejected') then
      suggestion_owner := coalesce(nullif(new.data->>'submittedBy','')::uuid,new.owner_user_id);
      rejection_reason := nullif(btrim(new.data->>'rejectionReason'),'');
      if suggestion_owner is not null then
        insert into public.notifications(group_id,user_id,actor_id,type,title,body,metadata)
        values (
          new.group_id,
          suggestion_owner,
          actor,
          case when new_status = 'approved' then 'homework_approved' else 'homework_rejected' end,
          case when new_status = 'approved' then 'Предложение ДЗ принято' else 'Предложение ДЗ отклонено' end,
          case
            when new_status = 'rejected' and rejection_reason is not null
              then coalesce(nullif(new.data->>'title',''),nullif(new.data->>'subject',''),'Твоё предложение домашнего задания') || E'\n\nПричина отказа: ' || rejection_reason
            else coalesce(nullif(new.data->>'title',''),nullif(new.data->>'subject',''),'Твоё предложение домашнего задания')
          end,
          jsonb_build_object(
            'suggestionId',new.record_id,
            'publishedTaskId',new.data->>'publishedTaskId',
            'rejectionReason',rejection_reason
          )
        );
      end if;
    end if;
  end if;
  return new;
end;
$function$;

update public.notifications n
set body = coalesce(nullif(s.data->>'title',''),nullif(s.data->>'subject',''),'Твоё предложение домашнего задания')
  || E'\n\nПричина отказа: ' || nullif(btrim(s.data->>'rejectionReason'),''),
    metadata = coalesce(n.metadata,'{}'::jsonb) || jsonb_build_object('rejectionReason',nullif(btrim(s.data->>'rejectionReason'),''))
from public.group_records s
where n.type='homework_rejected'
  and s.collection_name='taskSuggestions'
  and s.group_id=n.group_id
  and s.record_id=n.metadata->>'suggestionId'
  and nullif(btrim(s.data->>'rejectionReason'),'') is not null;
