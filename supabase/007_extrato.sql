-- =====================================================================
-- Controle Financeiro — migração 007 (extrato CSV da conta-corrente do Bradesco)
--
-- Rode no SQL Editor DEPOIS da 006. Pode rodar de novo sem erro. Não contém dado pessoal.
-- A importação é feita pelo usuário logado, via RLS: nenhum GRANT novo ao service_role.
-- =====================================================================

-- Nome do titular como aparece nos Pix ("Des: ..." / "Rem: ..."), para reconhecer transferência para si mesmo.
alter table public.config add column if not exists nome_pix text;
alter table public.config drop constraint if exists config_nome_pix_check;
alter table public.config add constraint config_nome_pix_check
  check (nome_pix is null or char_length(nome_pix) between 3 and 60);

-- Chave de cada linha do extrato (data|docto|valor): o mesmo lançamento aparece em exportações diferentes
-- (o período de um mês e os "Últimos Lançamentos" do seguinte). Única por usuário.
alter table public.lancamentos add column if not exists extrato_chave text;
alter table public.lancamentos drop constraint if exists lancamentos_extrato_chave_check;
alter table public.lancamentos add constraint lancamentos_extrato_chave_check
  check (extrato_chave is null or (origem = 'importacao' and char_length(extrato_chave) <= 50
         and extrato_chave ~ '^\d{4}-\d{2}-\d{2}\|[0-9A-Za-z]{0,20}\|-?\d{1,9}\.\d{2}$'));
create unique index if not exists lancamentos_extrato_chave_unico on public.lancamentos (user_id, extrato_chave) where extrato_chave is not null;

-- origem já aceita 'importacao' (003/005) e o gatilho origem_importacao preenche quando há importacao_id.
-- Novo tipo de importação.
alter table public.importacoes drop constraint if exists importacoes_tipo_check;
alter table public.importacoes add constraint importacoes_tipo_check
  check (tipo in ('fatura_bradesco', 'fatura_nubank', 'contracheque', 'extrato_bradesco'));
