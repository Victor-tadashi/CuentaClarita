import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const baseline = readFileSync('/vercel/share/v0-project/supabase/migrations/20260908010000_initial_schema.sql', 'utf8')
const migration = readFileSync('/vercel/share/v0-project/supabase/migrations/20261219000000_credits_schedule.sql', 'utf8')

const db = new PGlite()
const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'

let passed = 0
const failures = []
function check(name, condition, detail = '') {
  if (condition) passed += 1
  else failures.push(`${name}${detail ? ` :: ${detail}` : ''}`)
}
async function expectFail(name, fn, pattern) {
  try {
    await fn()
    check(name, false, 'no lanzó error')
  } catch (error) {
    const message = String(error?.message ?? error)
    check(name, message.toLowerCase().includes(pattern.toLowerCase()), `mensaje: ${message}`)
  }
}
async function scalar(sql, params = []) {
  const result = await db.query(sql, params)
  return result.rows[0] ? Object.values(result.rows[0])[0] : undefined
}
async function rows(sql, params = []) {
  const result = await db.query(sql, params)
  return result.rows
}
async function resetRole() {
  await db.exec('reset role')
}
async function setIdentity(uid = '') {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid])
}
async function asAuth(uid) {
  await resetRole()
  await setIdentity(uid)
  await db.exec('set role authenticated')
}
async function asAnon() {
  await resetRole()
  await setIdentity('')
  await db.exec('set role anon')
}
async function asSuper() {
  await resetRole()
  await setIdentity('')
}

function buildCredit({ id, name, total, count, startYear, startMonth, notes = null, mutate }) {
  const base = Math.floor(total / count)
  const remainder = total % count
  const installments = Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(startYear, startMonth - 1 + index, 1))
    return {
      id: randomUUID(),
      number: index + 1,
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      amount: base + (index < remainder ? 1 : 0),
    }
  })
  const credit = {
    id,
    name,
    total_amount: total,
    installment_count: count,
    first_payment_year: startYear,
    first_payment_month: startMonth,
    notes,
  }
  if (mutate) mutate(credit, installments)
  return { credit, installments }
}
async function createCredit(uid, payload, createMissingMonths = false) {
  await asAuth(uid)
  const result = await scalar(
    'select public.create_credit_with_installments($1::jsonb, $2::jsonb, $3)',
    [JSON.stringify(payload.credit), JSON.stringify(payload.installments), createMissingMonths],
  )
  await asSuper()
  return result
}
async function updateCredit(uid, creditId, expectedVersion, payload, createMissingMonths = false) {
  await asAuth(uid)
  const result = await scalar(
    'select public.update_credit_with_installments($1, $2, $3::jsonb, $4::jsonb, $5)',
    [creditId, expectedVersion, JSON.stringify(payload.credit), JSON.stringify(payload.installments), createMissingMonths],
  )
  await asSuper()
  return result
}

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  grant usage on schema public to anon, authenticated, service_role;
`)

await db.exec(baseline)
await db.exec(`
  grant all on all tables in schema public to anon, authenticated, service_role;
  grant all on all sequences in schema public to anon, authenticated, service_role;
  grant execute on all functions in schema public to anon, authenticated, service_role;
`)

await db.exec(`
  insert into auth.users (id) values ('${USER_A}'), ('${USER_B}');
  insert into public.months (id, user_id, year, month, salary, status, created_at, updated_at) values
    ('month-a-sep', '${USER_A}', 2026, 9, 900000, 'finished', '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z'),
    ('month-a-oct', '${USER_A}', 2026, 10, 1000000, 'active', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
    ('month-b-nov', '${USER_B}', 2026, 11, 500000, 'active', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z');
  insert into public.debts (id, month_id, user_id, name, amount, due_date, notes, created_at, updated_at) values
    ('debt-a1', 'month-a-sep', '${USER_A}', 'Arriendo sep', 400000, null, null, '2026-09-02T00:00:00Z', '2026-09-02T00:00:00Z'),
    ('debt-a2', 'month-a-sep', '${USER_A}', 'Luz sep', 30000, null, null, '2026-09-03T00:00:00Z', '2026-09-03T00:00:00Z'),
    ('debt-a3', 'month-a-oct', '${USER_A}', 'Arriendo oct', 400000, null, 'casa', '2026-10-02T00:00:00Z', '2026-10-02T00:00:00Z'),
    ('debt-a4', 'month-a-oct', '${USER_A}', 'Internet', 25000, null, null, '2026-10-03T00:00:00Z', '2026-10-03T00:00:00Z'),
    ('debt-a5', 'month-a-oct', '${USER_A}', 'Super', 60000, null, null, '2026-10-04T00:00:00Z', '2026-10-04T00:00:00Z'),
    ('debt-b1', 'month-b-nov', '${USER_B}', 'Arriendo b', 300000, null, null, '2026-11-02T00:00:00Z', '2026-11-02T00:00:00Z');
`)

const legacySnapshot = async () => JSON.stringify(await rows(`
  select
    (select json_agg(json_build_object('id', id, 'user_id', user_id, 'year', year, 'month', month, 'salary', salary::text, 'status', status, 'created_at', created_at, 'updated_at', updated_at) order by id) from public.months) as months,
    (select json_agg(json_build_object('id', id, 'month_id', month_id, 'user_id', user_id, 'name', name, 'amount', amount::text, 'due_date', due_date, 'notes', notes, 'created_at', created_at, 'updated_at', updated_at) order by id) from public.debts) as debts
`))
const before = await legacySnapshot()

await db.exec(migration)
const after = await legacySnapshot()
check('Migración conserva exactamente meses y deudas existentes', before === after)
check('Meses existentes quedan con sueldo configurado', (await scalar('select count(*) from public.months where salary_configured is not true')) === 0)
check('Conteo inicial de meses', (await scalar('select count(*) from public.months')) === 3)
check('Conteo inicial de deudas', (await scalar('select count(*) from public.debts')) === 6)

// Permisos y RLS
await asAuth(USER_A)
await expectFail('Cliente no puede insertar créditos directo', () => db.query("insert into public.credits (id, user_id, name, total_amount, installment_count, first_payment_year, first_payment_month) values ('x1234567', $1, 'X', 100, 2, 2026, 11)", [USER_A]), 'permission denied')
await expectFail('Cliente no puede insertar cuotas directo', () => db.query("insert into public.credit_installments (id, credit_id, user_id, installment_number, year, month, amount) values ('i1234567', 'x1234567', $1, 1, 2026, 11, 100)", [USER_A]), 'permission denied')
await expectFail('Cliente no puede insertar eventos de pago directo', () => db.query("insert into public.credit_payment_events (id, user_id, credit_id, installment_id, event_type, amount) values ('e1234567', $1, 'x1234567', 'i1234567', 'payment', 100)", [USER_A]), 'permission denied')
await asAnon()
await expectFail('Anon no puede leer créditos', () => db.query('select * from public.credits'), 'permission denied')
await expectFail('Anon no puede ejecutar RPC de créditos', () => db.query("select public.create_credit_with_installments('{}'::jsonb, '[]'::jsonb, false)"), 'permission denied')
await asSuper()

// Crédito 1: meses faltantes
const credit1 = buildCredit({ id: 'credit-a-0001', name: 'Notebook', total: 100000, count: 3, startYear: 2026, startMonth: 11, notes: 'Compra' })
await expectFail('Crear crédito con meses faltantes sin confirmación', async () => {
  await asAuth(USER_A)
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(credit1.credit), JSON.stringify(credit1.installments)])
}, 'missing_months')
await asSuper()
check('Fallo por meses faltantes no deja crédito', (await scalar('select count(*) from public.credits')) === 0)
check('Fallo por meses faltantes no crea meses', (await scalar('select count(*) from public.months')) === 3)
check('Fallo por meses faltantes no crea deudas', (await scalar('select count(*) from public.debts')) === 6)

const result1 = await createCredit(USER_A, credit1, true)
check('Crear crédito confirma 3 meses creados', result1?.created_months?.length === 3, JSON.stringify(result1))
check('Crédito 1 creado en versión 1', result1?.version === 1)
check('Se crearon los 3 meses faltantes', (await scalar('select count(*) from public.months')) === 6)
check('Meses automáticos sin sueldo configurado', (await scalar("select count(*) from public.months where ((year = 2026 and month in (11,12)) or (year = 2027 and month = 1)) and salary_configured = false and salary = 0")) === 3)
check('Meses automáticos no finalizados', (await scalar("select count(*) from public.months where user_id = $1 and ((year = 2026 and month in (11,12)) or (year = 2027 and month = 1)) and status = 'active'", [USER_A])) === 3)
check('Crédito 1 generó 3 deudas', (await scalar('select count(*) from public.debts')) === 9)
check('Crédito 1 tiene 3 cuotas', (await scalar("select count(*) from public.credit_installments where credit_id = 'credit-a-0001'")) === 3)
check('Cuotas del crédito 1 suman el total', Number(await scalar("select sum(amount) from public.credit_installments where credit_id = 'credit-a-0001'")) === 100000)
const inst1Rows = await rows("select ci.id, ci.installment_number, ci.year, ci.month, ci.amount::int, ci.month_id, ci.status, d.name as debt_name from public.credit_installments ci left join public.debts d on d.installment_id = ci.id where ci.credit_id = 'credit-a-0001' order by ci.installment_number")
check('Cuotas vinculadas a su mes', inst1Rows.every((row) => row.month_id !== null && row.debt_name !== null), JSON.stringify(inst1Rows))
check('Distribución 33334/33333/33333', JSON.stringify(inst1Rows.map((row) => row.amount)) === '[33334,33333,33333]', JSON.stringify(inst1Rows))
check('Nombre de deuda generado', inst1Rows[0]?.debt_name === 'Notebook · Cuota 1/3', inst1Rows[0]?.debt_name)
const autoDebtCount = await scalar("select count(*) from public.debts where month_id in (select id from public.months where user_id = $1 and ((year = 2026 and month in (11,12)) or (year = 2027 and month = 1)))", [USER_A])
check('Los meses automáticos no copiaron deudas', Number(autoDebtCount) === 3, `deudas: ${autoDebtCount}, detalle: ${JSON.stringify(await rows("select m.year, m.month, d.name from public.debts d join public.months m on m.id = d.month_id where m.user_id = $1 and ((m.year = 2026 and m.month in (11,12)) or (m.year = 2027 and m.month = 1))", [USER_A]))}`)
check('Mes activo previo (oct) sigue activo', (await scalar("select status from public.months where id = 'month-a-oct'")) === 'active')

const retry1 = await createCredit(USER_A, credit1, true)
check('Reintento de creación es idempotente', retry1?.already_existed === true && retry1?.created_months?.length === 0, JSON.stringify(retry1))
check('Reintento no duplica cuotas', (await scalar("select count(*) from public.credit_installments where credit_id = 'credit-a-0001'")) === 3)
check('Reintento no duplica deudas', (await scalar('select count(*) from public.debts')) === 9)

// Aislamiento entre usuarios
await asAuth(USER_B)
check('Usuario B no ve créditos de A', (await scalar('select count(*) from public.credits')) === 0)
check('Usuario B no ve cuotas de A', (await scalar('select count(*) from public.credit_installments')) === 0)
check('Usuario B no ve eventos de A', (await scalar('select count(*) from public.credit_payment_events')) === 0)
await expectFail('Usuario B no puede pagar cuota de A', () => db.query("select public.register_credit_payment($1, 'evt-b-0001')", [inst1Rows[0].id]), 'installment_not_found')
await expectFail('Usuario B no puede editar crédito de A', () => db.query("select public.update_credit_with_installments('credit-a-0001', 1, $1::jsonb, $2::jsonb, false)", [JSON.stringify(credit1.credit), JSON.stringify(credit1.installments)]), 'credit_not_found')
await expectFail('Usuario B no puede eliminar crédito de A', () => db.query("select public.delete_credit('credit-a-0001', 1)"), 'credit_not_found')
await asSuper()

// Pagos
await asAuth(USER_A)
const pay1 = await scalar("select public.register_credit_payment($1, 'evt-pay-0001')", [inst1Rows[0].id])
check('Pago marca cuota pagada', pay1?.status === 'paid' && pay1?.idempotent === false && !!pay1?.paid_at, JSON.stringify(pay1))
check('Pago registra un evento', (await scalar("select count(*) from public.credit_payment_events where credit_id = 'credit-a-0001'")) === 1)
const payRetry = await scalar("select public.register_credit_payment($1, 'evt-pay-0001')", [inst1Rows[0].id])
check('Reintento del mismo pago es idempotente', payRetry?.idempotent === true && payRetry?.status === 'paid', JSON.stringify(payRetry))
check('Reintento no duplica evento', (await scalar("select count(*) from public.credit_payment_events where credit_id = 'credit-a-0001'")) === 1)
await expectFail('Pagar cuota ya pagada con otro evento falla', () => db.query("select public.register_credit_payment($1, 'evt-pay-0002')", [inst1Rows[0].id]), 'already_paid')
const rev1 = await scalar("select public.reverse_credit_payment($1, 'evt-rev-0001')", [inst1Rows[0].id])
check('Reverso devuelve cuota a pendiente', rev1?.status === 'pending' && rev1?.paid_at === null && rev1?.idempotent === false, JSON.stringify(rev1))
const revRetry = await scalar("select public.reverse_credit_payment($1, 'evt-rev-0001')", [inst1Rows[0].id])
check('Reintento de reverso es idempotente', revRetry?.idempotent === true)
check('Historial conserva 2 eventos', (await scalar("select count(*) from public.credit_payment_events where credit_id = 'credit-a-0001'")) === 2)
await expectFail('Revertir cuota pendiente falla', () => db.query("select public.reverse_credit_payment($1, 'evt-rev-0002')", [inst1Rows[0].id]), 'not_paid')
await asSuper()

// Con historial no se edita ni elimina
await asAuth(USER_A)
const updatedCredit1 = buildCredit({ id: 'credit-a-0001', name: 'Notebook editada', total: 120000, count: 3, startYear: 2026, startMonth: 11 })
await expectFail('No se edita crédito con historial de pagos', () => db.query('select public.update_credit_with_installments($1, 1, $2::jsonb, $3::jsonb, false)', ['credit-a-0001', JSON.stringify(updatedCredit1.credit), JSON.stringify(updatedCredit1.installments)]), 'credit_has_payments')
await expectFail('No se elimina crédito con historial de pagos', () => db.query("select public.delete_credit('credit-a-0001', 1)"), 'credit_has_payments')
await asSuper()

// Crédito 2 sobre meses existentes, edición sin historial y conflicto de versión
const credit2 = buildCredit({ id: 'credit-a-0002', name: 'Celular', total: 50000, count: 2, startYear: 2026, startMonth: 10 })
const result2 = await createCredit(USER_A, credit2, false)
check('Crédito 2 creado sin crear meses', result2?.version === 1 && result2?.created_months?.length === 0, JSON.stringify(result2))
const inst2Oct = await scalar("select month_id from public.credit_installments where credit_id = 'credit-a-0002' and installment_number = 1")
check('Cuota de octubre vinculada al mes existente', inst2Oct === 'month-a-oct')
const inst2OldIds = (await rows("select id from public.credit_installments where credit_id = 'credit-a-0002'")).map((r) => r.id)
check('Deudas tras crédito 2', (await scalar('select count(*) from public.debts')) === 11)

const credit2v2 = buildCredit({ id: 'credit-a-0002', name: 'Celular', total: 80000, count: 4, startYear: 2026, startMonth: 10 })
const result2v2 = await updateCredit(USER_A, 'credit-a-0002', 1, credit2v2, false)
check('Edición sin pagos sube versión a 2', result2v2?.version === 2, JSON.stringify(result2v2))
check('Edición reemplaza cuotas', (await scalar("select count(*) from public.credit_installments where credit_id = 'credit-a-0002'")) === 4)
check('Edición elimina cuotas antiguas', (await scalar('select count(*) from public.credit_installments where id = any($1::text[])', [inst2OldIds])) === 0)
check('Edición mantiene deudas coherentes', (await scalar('select count(*) from public.debts')) === 13)
check('Crédito 2 v2 suma total', Number(await scalar("select sum(amount) from public.credit_installments where credit_id = 'credit-a-0002'")) === 80000)
await expectFail('Versión desactualizada se rechaza', async () => {
  await asAuth(USER_A)
  await db.query('select public.update_credit_with_installments($1, 1, $2::jsonb, $3::jsonb, false)', ['credit-a-0002', JSON.stringify(credit2v2.credit), JSON.stringify(credit2v2.installments)])
}, 'version_conflict')
await asSuper()

// Validaciones de payload
const badSum = buildCredit({ id: 'credit-bad-0001', name: 'Malo', total: 100000, count: 3, startYear: 2026, startMonth: 11, mutate: (_c, items) => { items[0].amount += 1 } })
await expectFail('Rechaza suma de cuotas distinta al total', async () => {
  await asAuth(USER_A)
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badSum.credit), JSON.stringify(badSum.installments)])
}, 'installment_sum_mismatch')
const badMonth = buildCredit({ id: 'credit-bad-0002', name: 'Malo', total: 90000, count: 3, startYear: 2026, startMonth: 11, mutate: (_c, items) => { items[2].month = 3 } })
await expectFail('Rechaza cronograma no consecutivo', async () => {
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badMonth.credit), JSON.stringify(badMonth.installments)])
}, 'invalid_installments')
const badCount = buildCredit({ id: 'credit-bad-0003', name: 'Malo', total: 100000, count: 1, startYear: 2026, startMonth: 11 })
await expectFail('Rechaza cantidad de cuotas fuera de rango', async () => {
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badCount.credit), JSON.stringify(badCount.installments)])
}, 'invalid_installment_count')
const badName = buildCredit({ id: 'credit-bad-0004', name: '   ', total: 100000, count: 2, startYear: 2026, startMonth: 11 })
await expectFail('Rechaza nombre vacío', async () => {
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badName.credit), JSON.stringify(badName.installments)])
}, 'invalid_name')
const badTotal = buildCredit({ id: 'credit-bad-0005', name: 'Malo', total: -100, count: 2, startYear: 2026, startMonth: 11 })
await expectFail('Rechaza total negativo', async () => {
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badTotal.credit), JSON.stringify(badTotal.installments)])
}, 'invalid_total')
const badDecimals = buildCredit({ id: 'credit-bad-0006', name: 'Malo', total: 100.5, count: 2, startYear: 2026, startMonth: 11 })
await expectFail('Rechaza montos con decimales', async () => {
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(badDecimals.credit), JSON.stringify(badDecimals.installments)])
}, 'invalid_total')
await asSuper()
check('Payloads inválidos no crean créditos', (await scalar("select count(*) from public.credits where id like 'credit-bad-%'")) === 0)

// Crédito 3 y 4: creación confirmada con meses faltantes
const credit3 = buildCredit({ id: 'credit-a-0003', name: 'Bicicleta', total: 60000, count: 3, startYear: 2027, startMonth: 2 })
await expectFail('Crédito futuro sin meses falla sin confirmación', async () => {
  await asAuth(USER_A)
  await db.query('select public.create_credit_with_installments($1::jsonb, $2::jsonb, false)', [JSON.stringify(credit3.credit), JSON.stringify(credit3.installments)])
}, 'missing_months')
await asSuper()
const autoMonthsCredit3 = await createCredit(USER_A, credit3, true)
check('Crédito 3 confirmado crea 3 meses', autoMonthsCredit3?.created_months?.length === 3, JSON.stringify(autoMonthsCredit3))
check('Meses automáticos de crédito 3 sin sueldo', (await scalar("select count(*) from public.months where (year = 2027 and month in (2,3,4)) and salary_configured = false and salary = 0")) === 3)

const credit4 = buildCredit({ id: 'credit-a-0004', name: 'Sofá', total: 40000, count: 2, startYear: 2027, startMonth: 5 })
const autoCredit4 = await createCredit(USER_A, credit4, true)
check('Crédito 4 confirmado crea mayo y junio', autoCredit4?.created_months?.length === 2, JSON.stringify(autoCredit4))

// Borrar un mes con cuotas debe fallar
await asAuth(USER_A)
const febMonthId = await scalar("select id from public.months where user_id = $1 and year = 2027 and month = 2", [USER_A])
await expectFail('RPC antigua no elimina mes con cuotas', () => db.query('select public.delete_month_with_debts($1)', [febMonthId]), 'month_has_credit_installments')
await asSuper()

// Mes nuevo por RPC antigua no debe finalizar meses automáticos sin sueldo
const febDebtCountBefore = Number(await scalar("select count(*) from public.debts where month_id = $1", [febMonthId]))
await asAuth(USER_A)
await db.query("select public.create_month_with_debts('month-a-jul', 2027, 7, 850000, '[]'::jsonb)")
await asSuper()
const julMonth = await rows("select id, status, salary_configured, salary::int from public.months where id = 'month-a-jul'")
check('RPC antigua crea mes julio 2027', julMonth.length === 1 && julMonth[0].status === 'active' && julMonth[0].salary_configured === true, JSON.stringify(julMonth))
check('Julio no tiene deudas copiadas', (await scalar("select count(*) from public.debts where month_id = 'month-a-jul'")) === 0)
const unconfiguredActive = Number(await scalar("select count(*) from public.months where user_id = $1 and salary_configured = false and status = 'active'", [USER_A]))
check('Meses automáticos sin sueldo no se finalizan con RPC antigua', unconfiguredActive === 8, `activos sin sueldo: ${unconfiguredActive}`)
check('Mes con sueldo anterior (oct) sí se finaliza', (await scalar("select status from public.months where id = 'month-a-oct'")) === 'finished')
check('Febrero conserva solo su deuda de cuota', Number(await scalar("select count(*) from public.debts where month_id = $1", [febMonthId])) === febDebtCountBefore)

// Configurar sueldo en un mes automático lo marca configurado
const marMonthId = await scalar("select id from public.months where user_id = $1 and year = 2027 and month = 3", [USER_A])
await asAuth(USER_A)
await db.query('update public.months set salary = 700000, updated_at = now() where id = $1', [marMonthId])
await asSuper()
check('Actualizar sueldo activa salary_configured', (await scalar('select salary_configured from public.months where id = $1', [marMonthId])) === true)

// Eliminar mes sin cuotas sigue funcionando (septiembre)
await asAuth(USER_A)
await db.query("select public.delete_month_with_debts('month-a-sep')")
await asSuper()
check('RPC antigua elimina mes sin cuotas', (await scalar("select count(*) from public.months where id = 'month-a-sep'")) === 0)
check('Elimina deudas del mes sin cuotas', (await scalar("select count(*) from public.debts where month_id = 'month-a-sep'")) === 0)

// Usuario B no puede eliminar mes de A mediante RPC antigua
await asAuth(USER_B)
await db.query('select public.delete_month_with_debts($1)', [febMonthId])
await asSuper()
check('Usuario B no elimina mes de A', (await scalar("select count(*) from public.months where id = $1", [febMonthId])) === 1)

// Deudas de cuota protegidas frente al cliente antiguo
const installment3FebId = await scalar("select id from public.credit_installments where credit_id = 'credit-a-0003' and installment_number = 1")
const linkedDebt = (await rows("select id, month_id, user_id, name, amount::int, due_date, notes, created_at, updated_at from public.debts where installment_id = $1", [installment3FebId]))[0]
await asAuth(USER_A)
await expectFail('Cliente no puede cambiar monto de cuota', () => db.query('update public.debts set amount = 1 where id = $1', [linkedDebt.id]), 'installment_debt_locked')
await expectFail('Cliente no puede cambiar mes de cuota', () => db.query("update public.debts set month_id = 'month-a-oct' where id = $1", [linkedDebt.id]), 'installment_debt_locked')
await expectFail('Cliente no puede renombrar deuda de cuota', () => db.query("update public.debts set name = 'Otra' where id = $1", [linkedDebt.id]), 'installment_debt_locked')
await expectFail('Cliente no puede desvincular deuda de cuota', () => db.query('update public.debts set installment_id = null where id = $1', [linkedDebt.id]), 'installment_debt_locked')
await expectFail('Cliente no puede eliminar deuda de cuota', () => db.query('delete from public.debts where id = $1', [linkedDebt.id]), 'installment_debt_locked')
await expectFail('Cliente no puede insertar deuda vinculada a cuota', () => db.query("insert into public.debts (id, month_id, user_id, name, amount, installment_id) values ('debt-evil-1', 'month-a-oct', $1, 'Evil', 100, $2)", [USER_A, installment3FebId]), 'installment_debt_locked')
// Upsert estilo cliente antiguo (sin installment_id) debe ser permitido
const upsertResult = await db.query(`
  insert into public.debts (id, month_id, user_id, name, amount, due_date, notes, created_at, updated_at)
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  on conflict (id) do update set
    month_id = excluded.month_id, user_id = excluded.user_id, name = excluded.name,
    amount = excluded.amount, due_date = excluded.due_date, notes = excluded.notes,
    created_at = excluded.created_at, updated_at = excluded.updated_at
`, [linkedDebt.id, linkedDebt.month_id, linkedDebt.user_id, linkedDebt.name, linkedDebt.amount, linkedDebt.due_date, linkedDebt.notes, linkedDebt.created_at, linkedDebt.updated_at])
check('Upsert del cliente antiguo con cuota sin cambios se permite', Boolean(upsertResult))
check('Cuota sigue vinculada tras upsert', (await scalar('select installment_id from public.debts where id = $1', [linkedDebt.id])) === installment3FebId)
await db.query("update public.debts set notes = 'nota', due_date = '2027-02-10' where id = $1", [linkedDebt.id])
check('Cliente puede editar notas/fecha de deuda de cuota', (await scalar('select notes from public.debts where id = $1', [linkedDebt.id])) === 'nota')
await asSuper()

// RLS también protege deudas de cuota de otro usuario
await asAuth(USER_B)
await db.query('delete from public.debts where id = $1', [linkedDebt.id])
await asSuper()
check('Usuario B no afecta deuda de A', (await scalar('select count(*) from public.debts where id = $1', [linkedDebt.id])) === 1)

// Eliminar crédito sin pagos (crédito 2 versión 2)
await asAuth(USER_A)
await db.query("select public.delete_credit('credit-a-0002', 2)")
await asSuper()
check('Crédito 2 eliminado', (await scalar("select count(*) from public.credits where id = 'credit-a-0002'")) === 0)
check('Cuotas del crédito 2 eliminadas', (await scalar("select count(*) from public.credit_installments where credit_id = 'credit-a-0002'")) === 0)
check('Deudas del crédito 2 eliminadas', (await scalar("select count(*) from public.debts where installment_id = any($1::text[])", [inst2OldIds])) === 0)
check('Crédito 2 no dejó deudas huérfanas de su nombre', (await scalar("select count(*) from public.debts where name like 'Celular · Cuota%'")) === 0)

// Eliminar crédito 1 con pagos falla; crédito 3 y 4 sin pagos se eliminan
await asAuth(USER_A)
await expectFail('Eliminar crédito con historial falla', () => db.query("select public.delete_credit('credit-a-0001', 1)"), 'credit_has_payments')
await db.query("select public.delete_credit('credit-a-0003', 1)")
await db.query("select public.delete_credit('credit-a-0004', 1)")
await asSuper()
check('Créditos 3 y 4 eliminados', (await scalar("select count(*) from public.credits where id in ('credit-a-0003','credit-a-0004')")) === 0)
check('Cuotas de créditos eliminados no quedan', (await scalar("select count(*) from public.credit_installments where credit_id in ('credit-a-0003','credit-a-0004')")) === 0)
check('Deudas de cuotas eliminadas con sus créditos', (await scalar("select count(*) from public.debts where name like 'Bicicleta · Cuota%' or name like 'Sofá · Cuota%'")) === 0)
check('Meses creados por créditos eliminados se conservan', (await scalar("select count(*) from public.months where user_id = $1 and year = 2027 and month in (2,3,4)", [USER_A])) === 3)

// Integridad final
check('Sin cuotas huérfanas', (await scalar('select count(*) from public.credit_installments ci where not exists (select 1 from public.credits c where c.id = ci.credit_id)')) === 0)
check('Sin deudas vinculadas a cuotas inexistentes', (await scalar('select count(*) from public.debts d where d.installment_id is not null and not exists (select 1 from public.credit_installments ci where ci.id = d.installment_id)')) === 0)
check('Sin deudas de cuota en mes de otro usuario', (await scalar('select count(*) from public.debts d join public.months m on m.id = d.month_id where d.user_id <> m.user_id')) === 0)
check('Sin cuotas vinculadas a mes de otro usuario', (await scalar('select count(*) from public.credit_installments ci join public.months m on m.id = ci.month_id where ci.user_id <> m.user_id')) === 0)
check('Sin cuotas pendientes con paid_at', (await scalar("select count(*) from public.credit_installments where (status = 'paid') <> (paid_at is not null)")) === 0)

const summary = {
  passed,
  failed: failures.length,
  failures,
  final: {
    months: await scalar('select count(*) from public.months'),
    debts: await scalar('select count(*) from public.debts'),
    credits: await scalar('select count(*) from public.credits'),
    installments: await scalar('select count(*) from public.credit_installments'),
    events: await scalar('select count(*) from public.credit_payment_events'),
  },
}
console.log(JSON.stringify(summary, null, 2))
if (failures.length) process.exitCode = 1
await db.close()
