-- شغّل السكريبت ده مرة واحدة في Supabase: SQL Editor > New query > Run

create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  full_name text,
  role text not null check (role in ('admin','manager','accountant','staff')),
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  kind text not null default 'transfer',
  customer text,
  booking_date date,
  amount numeric(12,2) default 0,
  notes text,
  created_at timestamptz not null default now()
);

-- قفل الجداول: السيرفر بس (بالـservice key) يقدر يقرأ ويكتب
alter table app_users enable row level security;
alter table bookings enable row level security;
