create policy "students insert own task comments"
on public.group_records
for insert
to authenticated
with check (
  is_group_member(group_id)
  and collection_name = 'taskComments'
  and owner_user_id = (select auth.uid())
  and data ->> 'userId' = (select auth.uid())::text
  and nullif(btrim(data ->> 'taskId'), '') is not null
  and nullif(btrim(data ->> 'text'), '') is not null
  and char_length(data ->> 'text') <= 1000
);

create policy "students delete own task comments"
on public.group_records
for delete
to authenticated
using (
  is_group_member(group_id)
  and collection_name = 'taskComments'
  and owner_user_id = (select auth.uid())
  and data ->> 'userId' = (select auth.uid())::text
);
