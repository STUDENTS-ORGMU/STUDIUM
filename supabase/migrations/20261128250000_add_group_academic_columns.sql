alter table public.study_groups
  add column if not exists specialty text,
  add column if not exists course integer;

update public.study_groups
set specialty = coalesce(specialty, nullif(data->>'specialty','')),
    course = coalesce(course, nullif(data->>'course','')::integer)
where data ? 'specialty' or data ? 'course';

alter table public.study_groups
  drop constraint if exists study_groups_course_check;

alter table public.study_groups
  add constraint study_groups_course_check
  check (course is null or course between 1 and 6);
