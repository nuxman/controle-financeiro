-- =====================================================================
-- Controle Financeiro — migração 006 (compras parceladas do cartão por SMS/RCS)
--
-- Rode no SQL Editor DEPOIS da 005. Pode rodar de novo sem erro. Não contém dado pessoal.
-- Mesmas regras da 005 em lancamentos, agora em parcelas.
-- =====================================================================
alter table public.parcelas add column if not exists cartao_final text;
alter table public.parcelas add column if not exists sms_hash text;
alter table public.parcelas drop constraint if exists parcelas_cartao_final_check;
alter table public.parcelas add constraint parcelas_cartao_final_check
  check (cartao_final is null or cartao_final ~ '^\d{4}$');
alter table public.parcelas drop constraint if exists parcelas_origem_check;
alter table public.parcelas add constraint parcelas_origem_check
  check (origem in ('app', 'whatsapp', 'importacao', 'sms'));
alter table public.parcelas drop constraint if exists parcelas_sms_hash_check;
alter table public.parcelas add constraint parcelas_sms_hash_check
  check (sms_hash is null or (origem = 'sms' and sms_hash ~ '^[0-9a-f]{64}$'));
create unique index if not exists parcelas_sms_hash_unico on public.parcelas (user_id, sms_hash) where sms_hash is not null;

-- Edge Function sms (chave secreta): grava a parcelada. Já vem da 004; repetido para a 006 valer sozinha.
grant usage on schema public to service_role;
grant select, insert on public.parcelas to service_role;
