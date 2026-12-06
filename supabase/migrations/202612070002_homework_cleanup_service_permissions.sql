-- Allow the service-role Edge Function to find and purge expired homework records.
grant select, delete on table public.group_records to service_role;
