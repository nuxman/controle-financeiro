-- =====================================================================
-- Controle Financeiro — migração 010 (pessoa padrão por cartão)
--
-- Rode no SQL Editor DEPOIS da 009. Pode rodar de novo sem erro. Não contém dado pessoal.
-- A pessoa do cartão é só o PADRÃO de um item novo: o gatilho roda apenas em INSERT e só preenche pessoa
-- quando ela vem nula. Editar o item (ou a fatura casar com ele, que é UPDATE) nunca troca a pessoa.
-- =====================================================================

-- ---------- Pessoa também no lançamento ----------
alter table public.lancamentos add column if not exists pessoa text;
alter table public.lancamentos drop constraint if exists lancamentos_pessoa_check;
alter table public.lancamentos add constraint lancamentos_pessoa_check
  check (pessoa is null or char_length(pessoa) between 1 and 30);

-- ---------- Pessoa nas receitas e pessoa foco ("O controle é de:") ----------
-- Com config.pessoa_foco, o app só conta item sem pessoa ou da pessoa foco (projeção, disponível, indicadores).
alter table public.receitas add column if not exists pessoa text;
alter table public.receitas drop constraint if exists receitas_pessoa_check;
alter table public.receitas add constraint receitas_pessoa_check
  check (pessoa is null or char_length(pessoa) between 1 and 30);

alter table public.config add column if not exists pessoa_foco text;
alter table public.config drop constraint if exists config_pessoa_foco_check;
alter table public.config add constraint config_pessoa_foco_check
  check (pessoa_foco is null or char_length(pessoa_foco) between 1 and 30);

-- ---------- Final do cartão → pessoa ----------
create table if not exists public.cartoes_pessoa (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at    timestamptz not null default now(),
  cartao_final  text not null check (cartao_final ~ '^\d{4}$'),
  pessoa        text not null check (char_length(pessoa) between 1 and 30)
);
create unique index if not exists cartoes_pessoa_unico on public.cartoes_pessoa (user_id, cartao_final);

alter table public.cartoes_pessoa enable row level security;
alter table public.cartoes_pessoa force row level security;
drop policy if exists dono on public.cartoes_pessoa;
create policy dono on public.cartoes_pessoa for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop trigger if exists trava_dono on public.cartoes_pessoa;
create trigger trava_dono before update on public.cartoes_pessoa for each row execute function public.bloquear_troca_dono();

-- ---------- Padrão na criação ----------
-- Final: cartao_final (SMS/mensagens/fatura) ou os 4 últimos dígitos de parcelas.cartao ("Bradesco final 1111").
-- to_jsonb(new): lancamentos não tem a coluna cartao; assim a mesma função serve às duas tabelas.
create or replace function public.pessoa_do_cartao() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare fim text;
begin
  if new.pessoa is null then
    fim := coalesce(new.cartao_final, substring(to_jsonb(new) ->> 'cartao' from '(\d{4})\D*$'));
    if fim is not null then
      select cp.pessoa into new.pessoa from public.cartoes_pessoa cp where cp.user_id = new.user_id and cp.cartao_final = fim;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists pessoa_do_cartao on public.lancamentos;
create trigger pessoa_do_cartao before insert on public.lancamentos for each row execute function public.pessoa_do_cartao();
drop trigger if exists pessoa_do_cartao on public.parcelas;
create trigger pessoa_do_cartao before insert on public.parcelas for each row execute function public.pessoa_do_cartao();

-- ---------- Permissões (lembrar do 42501) ----------
-- service_role: as funções sms e whatsapp inserem lançamentos e parcelas com a chave service_role. O gatilho é
-- security invoker (roda como quem insere), então o service_role precisa de SELECT em cartoes_pessoa; sem ele, 42501.
-- Ele tem BYPASSRLS: o filtro user_id = new.user_id do gatilho é o que limita a busca ao dono da linha.
revoke all on public.cartoes_pessoa from anon, service_role;
grant select, insert, update, delete on public.cartoes_pessoa to authenticated;
grant select on public.cartoes_pessoa to service_role;
grant select, insert, update, delete on public.lancamentos, public.receitas, public.config to authenticated;
