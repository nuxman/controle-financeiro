-- =====================================================================
-- Controle Financeiro — migração 009 (descontos em folha: empréstimos consignados)
--
-- Rode no SQL Editor DEPOIS da 008. Pode rodar de novo sem erro. Não contém dado pessoal.
-- O salário é cadastrado pelo LÍQUIDO (já sem o consignado): esta tabela NUNCA vira gasto, parcela ou
-- compromisso. O único efeito na projeção é a renda subir valor_parcela no mês seguinte à última parcela.
-- Só o app (usuário logado, via RLS) usa: nenhum acesso para anon nem para o service_role.
-- =====================================================================

create table if not exists public.descontos_folha (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at      timestamptz not null default now(),
  descricao       text not null check (char_length(descricao) between 1 and 60),
  valor_parcela   numeric(12,2) not null check (valor_parcela > 0 and valor_parcela < 1000000),
  parcela_atual   int not null check (parcela_atual between 1 and 480),
  total_parcelas  int not null check (total_parcelas between 1 and 480),
  mes_referencia  date not null check (extract(day from mes_referencia) = 1), -- mês em que a parcela_atual foi descontada
  taxa_mensal     numeric(7,4) check (taxa_mensal is null or (taxa_mensal > 0 and taxa_mensal < 20)), -- em %
  saldo_devedor   numeric(12,2) check (saldo_devedor is null or (saldo_devedor > 0 and saldo_devedor < 100000000)),
  saldo_em        date,                                                         -- data do saldo informado pelo banco
  constraint descontos_folha_atual_ate_total check (parcela_atual <= total_parcelas)
);

alter table public.descontos_folha enable row level security;
alter table public.descontos_folha force row level security;
drop policy if exists dono on public.descontos_folha;
create policy dono on public.descontos_folha for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop trigger if exists trava_dono on public.descontos_folha;
create trigger trava_dono before update on public.descontos_folha for each row execute function public.bloquear_troca_dono();

revoke all on public.descontos_folha from anon, service_role;
grant select, insert, update, delete on public.descontos_folha to authenticated;
