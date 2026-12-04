-- =====================================================================
-- Controle Financeiro — migração 008 (conta do lançamento, pessoa e progresso das parcelas)
--
-- Rode no SQL Editor DEPOIS da 007. Pode rodar de novo sem erro. Não contém dado pessoal.
-- Tudo aqui é usado pelo app (usuário logado, via RLS): nenhum GRANT novo ao service_role.
-- Rode ANTES de publicar a função sms da 1.10.0 (ela grava parcelas.total_parcelas).
-- =====================================================================

-- ---------- De qual conta saiu o dinheiro (débito, Pix, dinheiro, extrato) ----------
alter table public.lancamentos add column if not exists conta_id uuid references public.contas(id) on delete set null;
create index if not exists lancamentos_user_conta on public.lancamentos (user_id, conta_id);

-- A FK sozinha aceitaria a conta de OUTRO usuário (FK não passa pelo RLS). O gatilho confere o dono.
create or replace function public.conta_do_dono() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.conta_id is not null and not exists (
    select 1 from public.contas c where c.id = new.conta_id and c.user_id = new.user_id
  ) then
    raise exception 'conta_id não pertence ao usuário' using errcode = '23503';
  end if;
  return new;
end $$;
drop trigger if exists conta_do_dono on public.lancamentos;
create trigger conta_do_dono before insert or update of conta_id, user_id on public.lancamentos
  for each row execute function public.conta_do_dono();

-- ---------- Pessoa (de quem é a conta fixa / a compra parcelada). Texto livre, sem lista no código ----------
alter table public.compromissos add column if not exists pessoa text;
alter table public.compromissos drop constraint if exists compromissos_pessoa_check;
alter table public.compromissos add constraint compromissos_pessoa_check
  check (pessoa is null or char_length(pessoa) between 1 and 30);

alter table public.parcelas add column if not exists pessoa text;
alter table public.parcelas drop constraint if exists parcelas_pessoa_check;
alter table public.parcelas add constraint parcelas_pessoa_check
  check (pessoa is null or char_length(pessoa) between 1 and 30);

-- ---------- Total de parcelas da compra (para "3/6"). quantidade continua sendo quantas faltam ----------
alter table public.parcelas add column if not exists total_parcelas int;
alter table public.parcelas drop constraint if exists parcelas_total_parcelas_check;
alter table public.parcelas add constraint parcelas_total_parcelas_check
  check (total_parcelas is null or (total_parcelas between 1 and 48 and total_parcelas >= quantidade));

-- ---------- Permissões (lembrar do 42501): o app lê, cria e edita as colunas novas ----------
-- Grant por tabela, igual ao schema.sql: cobre as colunas novas. anon continua sem nada.
grant select, insert, update, delete on public.lancamentos, public.parcelas, public.compromissos to authenticated;
revoke all on public.lancamentos, public.parcelas, public.compromissos, public.contas from anon;
