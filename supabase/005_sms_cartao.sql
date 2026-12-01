-- =====================================================================
-- Controle Financeiro — migração 005 (compras do cartão por SMS/RCS, enviadas pelo celular)
--
-- Rode no SQL Editor DEPOIS do schema.sql, 002, 003 e 004. Pode rodar de novo sem erro.
-- Não contém dado pessoal: o token do celular é gerado no app e só o hash (SHA-256) é gravado.
-- =====================================================================

-- ---------- Lançamentos: final do cartão e hash da mensagem (para não gravar duas vezes) ----------
alter table public.lancamentos add column if not exists cartao_final text;
alter table public.lancamentos add column if not exists sms_hash text;
alter table public.lancamentos drop constraint if exists lancamentos_cartao_final_check;
alter table public.lancamentos add constraint lancamentos_cartao_final_check
  check (cartao_final is null or cartao_final ~ '^\d{4}$');
alter table public.lancamentos drop constraint if exists lancamentos_origem_check;
alter table public.lancamentos add constraint lancamentos_origem_check
  check (origem in ('app', 'whatsapp', 'importacao', 'sms'));
alter table public.lancamentos drop constraint if exists lancamentos_sms_hash_check;
alter table public.lancamentos add constraint lancamentos_sms_hash_check
  check (sms_hash is null or (origem = 'sms' and sms_hash ~ '^[0-9a-f]{64}$'));
create unique index if not exists lancamentos_sms_hash_unico on public.lancamentos (user_id, sms_hash) where sms_hash is not null;

-- ---------- Celulares autorizados a mandar as mensagens do cartão ----------
-- O token em claro nunca é gravado (nem aparece de novo): só o SHA-256 em hex.
-- janela_inicio / usos_janela: limite de requisições por hora, sem tabela extra (a Edge Function atualiza).
create table if not exists public.sms_dispositivos (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nome          text not null check (char_length(nome) between 1 and 40),
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at    timestamptz not null default now(),
  ultimo_uso    timestamptz,
  revogado_em   timestamptz,
  janela_inicio timestamptz,
  usos_janela   int not null default 0 check (usos_janela >= 0)
);

alter table public.sms_dispositivos enable row level security;
alter table public.sms_dispositivos force row level security;
drop policy if exists dono on public.sms_dispositivos;
create policy dono on public.sms_dispositivos for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop trigger if exists trava_dono on public.sms_dispositivos;
create trigger trava_dono before update on public.sms_dispositivos for each row execute function public.bloquear_troca_dono();

-- Permissões por coluna. Sem delete: revogar é marcar revogado_em (fica o histórico de uso).
revoke all on public.sms_dispositivos from anon, authenticated, service_role;
-- Dono (app, via RLS): vê os seus, cadastra (nome + hash) e só pode revogar.
grant select on public.sms_dispositivos to authenticated;
grant insert (nome, token_hash) on public.sms_dispositivos to authenticated;
grant update (revogado_em) on public.sms_dispositivos to authenticated;
-- Edge Function sms (chave secreta): acha o celular pelo hash e atualiza o uso/limite. Nada além.
grant usage on schema public to service_role;
grant select on public.sms_dispositivos to service_role;
grant update (ultimo_uso, janela_inicio, usos_janela) on public.sms_dispositivos to service_role;
grant select, insert on public.lancamentos to service_role; -- já vem da 004; repetido para a 005 valer sozinha
