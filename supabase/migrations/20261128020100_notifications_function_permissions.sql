-- Trigger-only SECURITY DEFINER functions must not be callable through PostgREST RPC.
revoke all on function public.notify_group_record_changes() from public, anon, authenticated;
revoke all on function public.notify_new_group_member() from public, anon, authenticated;