-- Alinea el límite de cuotas con la especificación funcional: entre 2 y 36.

begin;

alter table public.credits
  drop constraint if exists credits_installment_count_check;

alter table public.credits
  add constraint credits_installment_count_check check (installment_count between 2 and 36);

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
  if p_count is null or p_count not between 2 and 36 then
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

commit;
