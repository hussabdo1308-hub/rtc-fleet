-- شغّل السكريبت ده مرة واحدة في Supabase SQL Editor (بعد schema.sql و schema2.sql)
create table if not exists app_records (
  col text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (col, id)
);

alter table app_records enable row level security;

grant usage on schema public to service_role;
grant all on app_records to service_role;
