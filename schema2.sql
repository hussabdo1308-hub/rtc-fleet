-- شغّل السكريبت ده في Supabase SQL Editor (مرة واحدة)

create table if not exists car_runs (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  run_time text,
  source text default 'direct',
  rkind text default 'unknown',
  company text,
  customer text,
  from_place text,
  to_place text,
  price numeric(12,2) default 0,
  km numeric(12,2) default 0,
  created_at timestamptz not null default now()
);

create table if not exists car_costs (
  id uuid primary key default gen_random_uuid(),
  cost_date date not null,
  category text not null default 'مصاريف تانية',
  amount numeric(12,2) default 0,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists car_debts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text default 'installment',
  monthly numeric(12,2) default 0,
  count integer default 0,
  total numeric(12,2) default 0,
  due_day integer,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists car_payments (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid references car_debts(id) on delete cascade,
  pay_date date not null,
  amount numeric(12,2) default 0,
  note text,
  created_at timestamptz not null default now()
);

create table if not exists car_config (
  id text primary key,
  expense numeric(12,2) default 0,
  target numeric(12,2) default 60000,
  base_date date
);

alter table car_runs enable row level security;
alter table car_costs enable row level security;
alter table car_debts enable row level security;
alter table car_payments enable row level security;
alter table car_config enable row level security;

grant usage on schema public to service_role;
grant all on public.app_users to service_role;
grant all on public.bookings to service_role;
grant all on public.car_runs to service_role;
grant all on public.car_costs to service_role;
grant all on public.car_debts to service_role;
grant all on public.car_payments to service_role;
grant all on public.car_config to service_role;
