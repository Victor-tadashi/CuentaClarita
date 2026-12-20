-- Corrige la protección de edición/eliminación de créditos:
--   * Antes se bloqueaba si existía cualquier evento de pago, incluso si todas
--     las cuotas se habían desmarcado (evento de reversión).
--   * La UI habilita editar/eliminar cuando no hay cuotas pagadas, así que la
--     RPC debe usar la misma regla: bloquear solo si hay cuotas en estado paid.

begin;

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
    select 1 from public.credit_installments ci
    where ci.credit_id = p_credit_id
      and ci.user_id = v_uid
      and ci.status = 'paid'
  ) then
    raise exception 'credit_has_payments';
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
    select 1 from public.credit_installments ci
    where ci.credit_id = p_credit_id
      and ci.user_id = v_uid
      and ci.status = 'paid'
  ) then
    raise exception 'credit_has_payments';
  end if;

  perform set_config('app.credit_tx', 'on', true);
  delete from public.credits where id = p_credit_id and user_id = v_uid;
end;
$$;

revoke all on function public.update_credit_with_installments(text, integer, jsonb, jsonb, boolean) from public, anon;
revoke all on function public.delete_credit(text, integer) from public, anon;

grant execute on function public.update_credit_with_installments(text, integer, jsonb, jsonb, boolean) to authenticated;
grant execute on function public.delete_credit(text, integer) to authenticated;

commit;
