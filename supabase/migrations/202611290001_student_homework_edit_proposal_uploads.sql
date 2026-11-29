-- Allow students to upload files only into their own homework-edit proposal folders.
-- Path: <group_id>/homework-proposals/<auth.uid()>/<task_id>/<file>
drop policy if exists "students upload homework edit proposal files" on storage.objects;
create policy "students upload homework edit proposal files"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'group-materials'
  and public.is_group_member((storage.foldername(name))[1])
  and (storage.foldername(name))[2] = 'homework-proposals'
  and (storage.foldername(name))[3] = (select auth.uid())::text
  and nullif((storage.foldername(name))[4], '') is not null
);
