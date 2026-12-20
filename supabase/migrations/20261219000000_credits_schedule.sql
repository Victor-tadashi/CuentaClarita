-- CuentaClarita: créditos en cuotas, cuotas programadas y pagos.
-- Migración aditiva y compatible con la versión publicada:
--   * No elimina ni renombra columnas existentes de months/debts.
--   * Las escrituras de créditos se hacen solo mediante RPC atómicas.
--   * Las cuotas vinculadas a un mes se representan como deudas protegidas.

alter table public.months
  add column if not exists salary_configured boolean not null default true;

create table if not exists public.credits (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  total_amount numeric not null,
  installment_count integer not null,
  first_payment_year integer not null,
  first_payment_month integer not null,
  notes text,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credits_name_check check (char_length(btrim(name)) between 1 and 120),
  constraint credits_total_amount_check check (total_amount > 0 and total_amount = trunc(total_amount)),
  constraint credits_installment_count_check check (installment_count between 2 and 48),
  constraint credits_first_payment_year_check check (first_payment_year between 2000 and 2200),
  constraint credits_first_payment_month_check check (first_payment_month between 1 and 12),
  constraint credits_notes_check check (notes is null or char_length(notes) <= 500),
  constraint credits_version_check check (version >= 1)
);

create table if not exists public.credit_installments (
  id text primary key,
  credit_id text not null references public.credits(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  installment_number integer not null,
  year integer not null,
  month integer not null,
  amount numeric not null,
  status text not null default 'pending',
  paid_at timestamptz,
  month_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint credit_installments_number_check check (installment_number >= 1),
  constraint credit_installments_year_check check (year between 2000 and 2200),
  constraint credit_installments_month_check check (month between 1 and 12),
  constraint credit_installments_amount_check check (amount > 0 and amount = trunc(amount)),
  constraint credit_installments_status_check check (status in ('pending', 'paid')),
  constraint credit_installments_paid_at_check check ((status = 'paid') = (paid_at is not null)),
  constraint credit_installments_credit_number_key unique (credit_id, installment_number),
  constraint credit_installments_credit_period_key unique (credit_id, year, month)
);

alter table public.credit_installments
  drop constraint if exists credit_installments_month_id_fkey;

alter table public.credit_installments
  add constraint credit_installments_month_id_fkey
  foreign key (month_id) references public.months(id) on delete restrict;

create table if not exists public.credit_payment_events (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  credit_id text not null references public.credits(id) on delete cascade,
  installment_id text not null references public.credit_installments(id) on delete cascade,
  event_type text not null,
  amount numeric not null,
  created_at timestamptz not null default now(),
  constraint credit_payment_events_type_check check (event_type in ('payment', 'reversal')),
  constraint credit_payment_events_amount_check check (amount > 0)
);

alter table public.debts
  add column if not exists installment_id text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.debts'::regclass
      and conname = 'debts_installment_id_fkey'
  ) then
    alter table public.debts
      add constraint debts_installment_id_fkey
      foreign key (installment_id) references public.credit_installments(id) on delete cascade;
  end if;
end;
$$;

create unique index if not exists months_user_period_key
  on public.months (user_id, year, month);

create unique index if not exists debts_installment_id_key
  on public.debts (installment_id)
  where installment_id is not null;

create index if not exists credits_user_created_idx
  on public.credits (user_id, created_at desc);

create index if not exists credit_installments_credit_idx
  on public.credit_installments (credit_id);

create index if not exists credit_installments_month_idx
  on public.credit_installments (month_id)
  where month_id is not null;

create index if not exists credit_installments_scheduled_idx
  on public.credit_installments (user_id, year, month)
  where month_id is null;

create index if not exists credit_payment_events_credit_idx
  on public.credit_payment_events (credit_id);

create index if not exists credit_payment_events_installment_idx
  on public.credit_payment_events (installment_id);

alter table public.credits enable row level security;
alter table public.credit_installments enable row level security;
alter table public.credit_payment_events enable row level security;

create policy credits_select_own
on public.credits for select
to authenticated
using ((select auth.uid()) = user_id);

create policy credit_installments_select_own
on public.credit_installments for select
to authenticated
using ((select auth.uid()) = user_id);

create policy credit_payment_events_select_own
on public.credit_payment_events for select
to authenticated
using ((select auth.uid()) = user_id);

revoke all on table public.credits from public, anon, authenticated;
revoke all on table public.credit_installments from public, anon, authenticated;
revoke all on table public.credit_payment_events from public, anon, authenticated;

grant select on table public.credits to authenticated;
grant select on table public.credit_installments to authenticated;
grant select on table public.credit_payment_events to authenticated;

grant all on table public.credits to service_role;
grant all on table public.credit_installments to service_role;
grant all on table public.credit_payment_events to service_role;

-- Valida el contenido del crédito y su cronograma antes de escribir.
create or replace function public._validate_credit_payload(
  p_name text,
  p_total numeric,
  p_count integer,
  p_first_year integer,
  p_first_month integer,
  p_notes text,
  p_installments jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_item jsonb;
  v_index integer := 0;
  v_sum numeric := 0;
  v_id text;
  v_ids text[] := '{}';
  v_number integer;
  v_year integer;
  v_month integer;
  v_amount numeric;
  v_expected_year integer;
  v_expected_month integer;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 120 then
    raise exception 'invalid_name';
  end if;
  if p_notes is not null and char_length(p_notes) > 500 then
    raise exception 'invalid_notes';
  end if;
  if p_total is null or p_total <= 0 or p_total > 1000000000000 or p_total <> trunc(p_total) then
    raise exception 'invalid_total';
  end if;
  if p_count is null or p_count not between 2 and 48 then
    raise exception 'invalid_installment_count';
  end if;
  if p_first_year is null or p_first_year not between 2000 and 2200 then
    raise exception 'invalid_first_payment';
  end if;
  if p_first_month is null or p_first_month not between 1 and 12 then
    raise exception 'invalid_first_payment';
  end if;
  if p_installments is null
     or jsonb_typeof(p_installments) <> 'array'
     or jsonb_array_length(p_installments) <> p_count then
    raise exception 'invalid_installments';
  end if;

  for v_item in select value from jsonb_array_elements(p_installments) loop
    v_index := v_index + 1;
    v_id := v_item->>'id';
    if v_id is null or char_length(v_id) not between 8 and 64 or v_id = any(v_ids) then
      raise exception 'invalid_installments';
    end if;
    v_ids := array_append(v_ids, v_id);

    v_number := (v_item->>'number')::integer;
    v_year := (v_item->>'year')::integer;
    v_month := (v_item->>'month')::integer;
    v_amount := (v_item->>'amount')::numeric;
    v_expected_year := p_first_year + ((p_first_month - 1 + v_index - 1) / 12);
    v_expected_month := ((p_first_month - 1 + v_index - 1) % 12) + 1;

    if v_number is distinct from v_index
       or v_year is distinct from v_expected_year
       or v_month is distinct from v_expected_month then
      raise exception 'invalid_installments';
    end if;
    if v_amount is null or v_amount <= 0 or v_amount <> trunc(v_amount) then
      raise exception 'invalid_installments';
    end if;
    v_sum := v_sum + v_amount;
  end loop;

  if v_sum <> p_total then
    raise exception 'installment_sum_mismatch';
  end if;
end;
$$;

-- Inserta el cronograma de cuotas y las deudas de los meses existentes.
create or replace function public._insert_credit_schedule(
  p_uid uuid,
  p_credit_id text,
  p_name text,
  p_count integer,
  p_installments jsonb,
  p_now timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_year integer;
  v_month integer;
  v_amount numeric;
  v_number integer;
  v_month_id text;
  v_item_id text;
begin
  perform set_config('app.credit_tx', 'on', true);

  for v_item in select value from jsonb_array_elements(p_installments) loop
    v_item_id := v_item->>'id';
    v_number := (v_item->>'number')::integer;
    v_year := (v_item->>'year')::integer;
    v_month := (v_item->>'month')::integer;
    v_amount := (v_item->>'amount')::numeric;

    select m.id into v_month_id
    from public.months m
    where m.user_id = p_uid and m.year = v_year and m.month = v_month;

    insert into public.credit_installments (
      id, credit_id, user_id, installment_number, year, month, amount,
      status, paid_at, month_id, created_at, updated_at
    )
    values (
      v_item_id, p_credit_id, p_uid, v_number, v_year, v_month, v_amount,
      'pending', null, v_month_id, p_now, p_now
    );

    if v_month_id is not null then
      insert into public.debts (
        id, month_id, user_id, name, amount, due_date, notes,
        installment_id, created_at, updated_at
      )
      values (
        gen_random_uuid()::text, v_month_id, p_uid,
        p_name || ' · Cuota ' || v_number || '/' || p_count,
        v_amount, null, null, v_item_id, p_now, p_now
      );
    end if;
  end loop;
end;
$$;

-- Crea meses faltantes respetando el mes activo actual: no lo finaliza ni copia deudas.
create or replace function public._create_missing_months_for_schedule(
  p_uid uuid,
  p_installments jsonb,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_month_id text;
  v_created jsonb := '[]'::jsonb;
begin
  for v_row in
    select distinct
      (i->>'year')::integer as year,
      (i->>'month')::integer as month
    from jsonb_array_elements(p_installments) i
    where not exists (
      select 1 from public.months m
      where m.user_id = p_uid
        and m.year = (i->>'year')::integer
        and m.month = (i->>'month')::integer
    )
    order by year, month
  loop
    v_month_id := gen_random_uuid()::text;
    insert into public.months (
      id, user_id, year, month, salary, status, salary_configured, created_at, updated_at
    )
    values (
      v_month_id, p_uid, v_row.year, v_row.month, 0, 'active', false, p_now, p_now
    );
    v_created := v_created || jsonb_build_object('id', v_month_id, 'year', v_row.year, 'month', v_row.month);
  end loop;

  return v_created;
end;
$$;

create or replace function public._month_has_missing_period(
  p_uid uuid,
  p_installments jsonb
)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from jsonb_array_elements(p_installments) i
    where not exists (
      select 1 from public.months m
      where m.user_id = p_uid
        and m.year = (i->>'year')::integer
        and m.month = (i->>'month')::integer
    )
  );
$$;

create or replace function public.create_credit_with_installments(
  p_credit jsonb,
  p_installments jsonb,
  p_create_missing_months boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_credit_id text := p_credit->>'id';
  v_name text := btrim(coalesce(p_credit->>'name', ''));
  v_total numeric := (p_credit->>'total_amount')::numeric;
  v_count integer := (p_credit->>'installment_count')::integer;
  v_first_year integer := (p_credit->>'first_payment_year')::integer;
  v_first_month integer := (p_credit->>'first_payment_month')::integer;
  v_notes text := nullif(btrim(coalesce(p_credit->>'notes', '')), '');
  v_existing public.credits%rowtype;
  v_now timestamptz := now();
  v_created jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if v_credit_id is null or char_length(v_credit_id) not between 8 and 64 then
    raise exception 'invalid_credit_id';
  end if;

  perform public._validate_credit_payload(
    v_name, v_total, v_count, v_first_year, v_first_month, v_notes, p_installments
  );

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  select * into v_existing from public.credits where id = v_credit_id;
  if found then
    if v_existing.user_id <> v_uid then
      raise exception 'forbidden';
    end if;
    return jsonb_build_object(
      'credit_id', v_credit_id,
      'version', v_existing.version,
      'created_months', '[]'::jsonb,
      'already_existed', true
    );
  end if;

  if public._month_has_missing_period(v_uid, p_installments) and not p_create_missing_months then
    raise exception 'missing_months';
  end if;

  if p_create_missing_months then
    v_created := public._create_missing_months_for_schedule(v_uid, p_installments, v_now);
  end if;

  insert into public.credits (
    id, user_id, name, total_amount, installment_count,
    first_payment_year, first_payment_month, notes, version, created_at, updated_at
  )
  values (
    v_credit_id, v_uid, v_name, v_total, v_count,
    v_first_year, v_first_month, v_notes, 1, v_now, v_now
  );

  perform public._insert_credit_schedule(
    v_uid, v_credit_id, v_name, v_count, p_installments, v_now
  );

  return jsonb_build_object(
    'credit_id', v_credit_id,
    'version', 1,
    'created_months', v_created,
    'already_existed', false
  );
end;
$$;

create or replace function public.update_credit_with_installments(
  p_credit_id text,
  p_expected_version integer,
  p_credit jsonb,
  p_installments jsonb,
  p_create_missing_months boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_credit->>'name', ''));
  v_total numeric := (p_credit->>'total_amount')::numeric;
  v_count integer := (p_credit->>'installment_count')::integer;
  v_first_year integer := (p_credit->>'first_payment_year')::integer;
  v_first_month integer := (p_credit->>'first_payment_month')::integer;
  v_notes text := nullif(btrim(coalesce(p_credit->>'notes', '')), '');
  v_credit public.credits%rowtype;
  v_now timestamptz := now();
  v_new_version integer;
  v_created jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_credit_id is null or char_length(p_credit_id) not between 8 and 64 then
    raise exception 'credit_not_found';
  end if;
  if p_credit->>'id' is distinct from p_credit_id then
    raise exception 'invalid_credit_id';
  end if;

  perform public._validate_credit_payload(
    v_name, v_total, v_count, v_first_year, v_first_month, v_notes, p_installments
  );

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  select * into v_credit from public.credits where id = p_credit_id for update;
  if not found or v_credit.user_id <> v_uid then
    raise exception 'credit_not_found';
  end if;
  if v_credit.version <> p_expected_version then
    raise exception 'version_conflict';
  end if;
  if exists (
    select 1 from public.credit_payment_events e
    where e.credit_id = p_credit_id and e.user_id = v_uid
  ) then
    raise exception 'credit_has_payments';
  end if;

  if public._month_has_missing_period(v_uid, p_installments) and not p_create_missing_months then
    raise exception 'missing_months';
  end if;

  if p_create_missing_months then
    v_created := public._create_missing_months_for_schedule(v_uid, p_installments, v_now);
  end if;

  v_new_version := v_credit.version + 1;

  update public.credits
  set name = v_name,
      total_amount = v_total,
      installment_count = v_count,
      first_payment_year = v_first_year,
      first_payment_month = v_first_month,
      notes = v_notes,
      version = v_new_version,
      updated_at = v_now
  where id = p_credit_id and user_id = v_uid;

  perform set_config('app.credit_tx', 'on', true);

  delete from public.credit_installments
  where credit_id = p_credit_id and user_id = v_uid;

  perform public._insert_credit_schedule(
    v_uid, p_credit_id, v_name, v_count, p_installments, v_now
  );

  return jsonb_build_object(
    'credit_id', p_credit_id,
    'version', v_new_version,
    'created_months', v_created
  );
end;
$$;

create or replace function public.delete_credit(
  p_credit_id text,
  p_expected_version integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_credit public.credits%rowtype;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_credit_id is null or char_length(p_credit_id) not between 8 and 64 then
    raise exception 'credit_not_found';
  end if;

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  select * into v_credit from public.credits where id = p_credit_id for update;
  if not found or v_credit.user_id <> v_uid then
    raise exception 'credit_not_found';
  end if;
  if v_credit.version <> p_expected_version then
    raise exception 'version_conflict';
  end if;
  if exists (
    select 1 from public.credit_payment_events e
    where e.credit_id = p_credit_id and e.user_id = v_uid
  ) then
    raise exception 'credit_has_payments';
  end if;

  perform set_config('app.credit_tx', 'on', true);
  delete from public.credits where id = p_credit_id and user_id = v_uid;
end;
$$;

create or replace function public.register_credit_payment(
  p_installment_id text,
  p_event_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_installment public.credit_installments%rowtype;
  v_event public.credit_payment_events%rowtype;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_event_id is null or char_length(p_event_id) not between 8 and 64 then
    raise exception 'invalid_event_id';
  end if;

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  select * into v_installment
  from public.credit_installments
  where id = p_installment_id
  for update;

  if not found or v_installment.user_id <> v_uid then
    raise exception 'installment_not_found';
  end if;

  select * into v_event from public.credit_payment_events where id = p_event_id;
  if found then
    if v_event.user_id = v_uid
       and v_event.installment_id = v_installment.id
       and v_event.event_type = 'payment' then
      return jsonb_build_object(
        'installment_id', v_installment.id,
        'status', v_installment.status,
        'paid_at', v_installment.paid_at,
        'idempotent', true
      );
    end if;
    raise exception 'idempotency_conflict';
  end if;

  if v_installment.status = 'paid' then
    raise exception 'already_paid';
  end if;

  insert into public.credit_payment_events (
    id, user_id, credit_id, installment_id, event_type, amount, created_at
  )
  values (
    p_event_id, v_uid, v_installment.credit_id, v_installment.id,
    'payment', v_installment.amount, v_now
  );

  update public.credit_installments
  set status = 'paid', paid_at = v_now, updated_at = v_now
  where id = v_installment.id
  returning * into v_installment;

  update public.credits
  set updated_at = v_now
  where id = v_installment.credit_id and user_id = v_uid;

  return jsonb_build_object(
    'installment_id', v_installment.id,
    'status', v_installment.status,
    'paid_at', v_installment.paid_at,
    'idempotent', false
  );
end;
$$;

create or replace function public.reverse_credit_payment(
  p_installment_id text,
  p_event_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_installment public.credit_installments%rowtype;
  v_event public.credit_payment_events%rowtype;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_event_id is null or char_length(p_event_id) not between 8 and 64 then
    raise exception 'invalid_event_id';
  end if;

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  select * into v_installment
  from public.credit_installments
  where id = p_installment_id
  for update;

  if not found or v_installment.user_id <> v_uid then
    raise exception 'installment_not_found';
  end if;

  select * into v_event from public.credit_payment_events where id = p_event_id;
  if found then
    if v_event.user_id = v_uid
       and v_event.installment_id = v_installment.id
       and v_event.event_type = 'reversal' then
      return jsonb_build_object(
        'installment_id', v_installment.id,
        'status', v_installment.status,
        'paid_at', v_installment.paid_at,
        'idempotent', true
      );
    end if;
    raise exception 'idempotency_conflict';
  end if;

  if v_installment.status <> 'paid' then
    raise exception 'not_paid';
  end if;

  insert into public.credit_payment_events (
    id, user_id, credit_id, installment_id, event_type, amount, created_at
  )
  values (
    p_event_id, v_uid, v_installment.credit_id, v_installment.id,
    'reversal', v_installment.amount, v_now
  );

  update public.credit_installments
  set status = 'pending', paid_at = null, updated_at = v_now
  where id = v_installment.id
  returning * into v_installment;

  update public.credits
  set updated_at = v_now
  where id = v_installment.credit_id and user_id = v_uid;

  return jsonb_build_object(
    'installment_id', v_installment.id,
    'status', v_installment.status,
    'paid_at', v_installment.paid_at,
    'idempotent', false
  );
end;
$$;

-- Protege las deudas que representan cuotas de crédito frente al cliente anterior.
-- Permite upserts sin cambios (el cliente publicado reenvía todas las deudas) pero
-- bloquea modificar monto/nombre/mes/owner o eliminar una cuota fuera de la RPC.
create or replace function public.guard_installment_debt()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx text := coalesce(current_setting('app.credit_tx', true), '');
begin
  if tg_op = 'INSERT' then
    if new.installment_id is not null and v_tx <> 'on' then
      raise exception 'installment_debt_locked';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.installment_id is not null then
      if v_tx <> 'on' and (
        new.installment_id is distinct from old.installment_id
        or new.month_id is distinct from old.month_id
        or new.user_id is distinct from old.user_id
        or new.amount is distinct from old.amount
        or new.name is distinct from old.name
      ) then
        raise exception 'installment_debt_locked';
      end if;
    elsif new.installment_id is not null and v_tx <> 'on' then
      raise exception 'installment_debt_locked';
    end if;
    return new;
  end if;

  if old.installment_id is not null and v_tx <> 'on' then
    raise exception 'installment_debt_locked';
  end if;
  return old;
end;
$$;

drop trigger if exists debts_guard_installment on public.debts;
create trigger debts_guard_installment
before insert or update or delete on public.debts
for each row execute function public.guard_installment_debt();

-- Al crear un mes, incorpora automáticamente las cuotas programadas de ese periodo.
create or replace function public.link_scheduled_installments_for_month()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('app.credit_tx', 'on', true);

  update public.credit_installments
  set month_id = new.id, updated_at = now()
  where user_id = new.user_id
    and year = new.year
    and month = new.month
    and month_id is null;

  insert into public.debts (
    id, month_id, user_id, name, amount, due_date, notes,
    installment_id, created_at, updated_at
  )
  select
    gen_random_uuid()::text,
    new.id,
    new.user_id,
    c.name || ' · Cuota ' || ci.installment_number || '/' || c.installment_count,
    ci.amount,
    null,
    null,
    ci.id,
    now(),
    now()
  from public.credit_installments ci
  join public.credits c on c.id = ci.credit_id and c.user_id = ci.user_id
  where ci.user_id = new.user_id
    and ci.year = new.year
    and ci.month = new.month
    and ci.month_id = new.id
    and not exists (select 1 from public.debts d where d.installment_id = ci.id);

  return new;
end;
$$;

drop trigger if exists months_link_scheduled_installments on public.months;
create trigger months_link_scheduled_installments
after insert on public.months
for each row execute function public.link_scheduled_installments_for_month();

create or replace function public.mark_salary_configured()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.salary is distinct from old.salary and new.salary > 0 then
    new.salary_configured := true;
  end if;
  return new;
end;
$$;

drop trigger if exists months_mark_salary_configured on public.months;
create trigger months_mark_salary_configured
before update on public.months
for each row execute function public.mark_salary_configured();

-- RPC de meses: mantiene compatibilidad y añade protección/serialización.
create or replace function public.create_month_with_debts(
  p_month_id text,
  p_year integer,
  p_month integer,
  p_salary numeric,
  p_debts jsonb default '[]'::jsonb
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  perform pg_advisory_xact_lock(hashtext('cuentaclarita:finance:' || v_uid::text));

  -- Solo finaliza meses activos anteriores al nuevo periodo que ya tienen sueldo
  -- configurado. Los meses creados automáticamente por un crédito (sin sueldo)
  -- no se marcan como finalizados ni se les copian deudas.
  update public.months
  set status = 'finished',
      updated_at = now()
  where user_id = v_uid
    and status = 'active'
    and salary_configured = true
    and (year * 100 + month) < (p_year * 100 + p_month);

  insert into public.months (
    id, user_id, year, month, salary, status, created_at, updated_at
  )
  values (
    p_month_id, v_uid, p_year, p_month, p_salary,
    'active', now(), now()
  );

  insert into public.debts (
    id, month_id, user_id, name, amount,
    due_date, notes, created_at, updated_at
  )
  select
    debt->>'id',
    p_month_id,
    v_uid,
    debt->>'name',
    (debt->>'amount')::numeric,
    debt->>'due_date',
    debt->>'notes',
    coalesce((debt->>'created_at')::timestamptz, now()),
    coalesce((debt->>'updated_at')::timestamptz, now())
  from jsonb_array_elements(p_debts) as debt;
end;
$$;

create or replace function public.delete_month_with_debts(
  p_month_id text
)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if exists (
    select 1 from public.credit_installments
    where month_id = p_month_id and user_id = v_uid
  ) then
    raise exception 'month_has_credit_installments';
  end if;

  delete from public.debts
  where month_id = p_month_id
    and user_id = v_uid;

  delete from public.months
  where id = p_month_id
    and user_id = v_uid;
end;
$$;

revoke all on function public._validate_credit_payload(text, numeric, integer, integer, integer, text, jsonb) from public, anon, authenticated;
revoke all on function public._insert_credit_schedule(uuid, text, text, integer, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public._create_missing_months_for_schedule(uuid, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function public._month_has_missing_period(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.guard_installment_debt() from public, anon, authenticated;
revoke all on function public.link_scheduled_installments_for_month() from public, anon, authenticated;
revoke all on function public.mark_salary_configured() from public, anon, authenticated;

revoke all on function public.create_credit_with_installments(jsonb, jsonb, boolean) from public, anon;
revoke all on function public.update_credit_with_installments(text, integer, jsonb, jsonb, boolean) from public, anon;
revoke all on function public.delete_credit(text, integer) from public, anon;
revoke all on function public.register_credit_payment(text, text) from public, anon;
revoke all on function public.reverse_credit_payment(text, text) from public, anon;

grant execute on function public.create_credit_with_installments(jsonb, jsonb, boolean) to authenticated;
grant execute on function public.update_credit_with_installments(text, integer, jsonb, jsonb, boolean) to authenticated;
grant execute on function public.delete_credit(text, integer) to authenticated;
grant execute on function public.register_credit_payment(text, text) to authenticated;
grant execute on function public.reverse_credit_payment(text, text) to authenticated;

grant execute on function public._validate_credit_payload(text, numeric, integer, integer, integer, text, jsonb) to service_role;
grant execute on function public._insert_credit_schedule(uuid, text, text, integer, jsonb, timestamptz) to service_role;
grant execute on function public._create_missing_months_for_schedule(uuid, jsonb, timestamptz) to service_role;
grant execute on function public._month_has_missing_period(uuid, jsonb) to service_role;

revoke all on function public.create_month_with_debts(text, integer, integer, numeric, jsonb) from public, anon;
revoke all on function public.delete_month_with_debts(text) from public, anon;

grant execute on function public.create_month_with_debts(text, integer, integer, numeric, jsonb) to authenticated;
grant execute on function public.delete_month_with_debts(text) to authenticated;
