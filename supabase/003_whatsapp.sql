-- =====================================================================
-- Controle Financeiro — migração 003 (lançamentos pelo WhatsApp)
--
-- Rode no SQL Editor DEPOIS do schema.sql e do 002_evolucao.sql. Pode rodar de novo sem erro.
-- Não contém dado pessoal: o seu telefone é cadastrado à parte (veja o README).
-- =====================================================================

-- ---------- Quem pode falar com o bot ----------
-- Só a Edge Function (service role) lê esta tabela: sem policy para authenticated, e anon sem permissão.
-- Vínculo por telefone (E.164) e/ou pelo user_id da Meta (BSUID, ex.: BR.123...). O bot preenche o user_id_meta
-- sozinho na 1ª mensagem que casar pelo telefone: assim continua funcionando se a Meta deixar de mandar o número.
create table if not exists public.whatsapp_vinculos (
  id            bigint generated always as identity primary key,
  telefone_e164 text,
  user_id_meta  text,
  user_id       uuid not null references auth.users(id) on delete cascade,
  created_at    timestamptz not null default now()
);

-- Tabela criada pela versão anterior (telefone como chave primária): passa para a forma acima sem perder linhas.
alter table public.whatsapp_vinculos add column if not exists user_id_meta text;
alter table public.whatsapp_vinculos add column if not exists id bigint generated always as identity;
do $$
begin
  if exists (select 1 from pg_constraint where conrelid = 'public.whatsapp_vinculos'::regclass
             and contype = 'p' and pg_get_constraintdef(oid) like '%telefone_e164%') then
    alter table public.whatsapp_vinculos drop constraint whatsapp_vinculos_pkey;
    alter table public.whatsapp_vinculos add constraint whatsapp_vinculos_pkey primary key (id);
  end if;
end $$;
alter table public.whatsapp_vinculos alter column telefone_e164 drop not null;
alter table public.whatsapp_vinculos drop constraint if exists whatsapp_vinculos_telefone_e164_check;
alter table public.whatsapp_vinculos add constraint whatsapp_vinculos_telefone_e164_check
  check (telefone_e164 is null or telefone_e164 ~ '^\+[1-9][0-9]{7,14}$');
alter table public.whatsapp_vinculos drop constraint if exists whatsapp_vinculos_user_id_meta_check;
alter table public.whatsapp_vinculos add constraint whatsapp_vinculos_user_id_meta_check
  check (user_id_meta is null or user_id_meta ~ '^[A-Z]{2}\.[A-Za-z0-9]{1,128}$');
alter table public.whatsapp_vinculos drop constraint if exists whatsapp_vinculos_algum_id;
alter table public.whatsapp_vinculos add constraint whatsapp_vinculos_algum_id
  check (telefone_e164 is not null or user_id_meta is not null);
create unique index if not exists whatsapp_vinculos_telefone_unico on public.whatsapp_vinculos (telefone_e164);
create unique index if not exists whatsapp_vinculos_user_id_meta_unico on public.whatsapp_vinculos (user_id_meta);

-- ---------- Mensagens já recebidas (a Meta reenvia: o wamid repetido é ignorado) ----------
-- Guarda só o id da mensagem e a hora, nunca o texto nem o telefone. Também serve para o limite por hora.
create table if not exists public.whatsapp_mensagens (
  id         bigint generated always as identity primary key,
  wamid      text not null unique check (char_length(wamid) between 1 and 200),
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_mensagens_user_hora on public.whatsapp_mensagens (user_id, created_at);

do $$
declare t text;
begin
  foreach t in array array['whatsapp_vinculos','whatsapp_mensagens'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('drop policy if exists dono on public.%I', t);   -- de propósito: nenhuma policy
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke all on public.%I from authenticated', t);
    execute format('drop trigger if exists trava_dono on public.%I', t);
    execute format('create trigger trava_dono before update on public.%I for each row execute function public.bloquear_troca_dono()', t);
  end loop;
end $$;

-- ---------- De onde veio cada lançamento ----------
-- origem: app | whatsapp | importacao. wamid: id da mensagem do WhatsApp que criou a linha (para o "desfazer").
do $$
declare t text;
begin
  foreach t in array array['lancamentos','parcelas'] loop
    execute format('alter table public.%I add column if not exists origem text not null default ''app''', t);
    execute format('alter table public.%I add column if not exists wamid text', t);
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_origem_check');
    execute format('alter table public.%I add constraint %I check (origem in (''app'', ''whatsapp'', ''importacao''))', t, t || '_origem_check');
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_wamid_check');
    execute format('alter table public.%I add constraint %I check (wamid is null or (origem = ''whatsapp'' and char_length(wamid) <= 200))', t, t || '_wamid_check');
    execute format('create unique index if not exists %I on public.%I (wamid) where wamid is not null', t || '_wamid_unico', t);
    execute format('create index if not exists %I on public.%I (user_id, origem, created_at)', t || '_user_origem', t);
    -- Linhas que vieram de importação de PDF (o app não manda a origem: o gatilho abaixo preenche).
    execute format('update public.%I set origem = ''importacao'' where importacao_id is not null and origem = ''app''', t);
  end loop;
end $$;

create or replace function public.origem_importacao() returns trigger
language plpgsql as $$
begin
  if new.importacao_id is not null and new.origem = 'app' then new.origem := 'importacao'; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['lancamentos','parcelas'] loop
    execute format('drop trigger if exists origem_importacao on public.%I', t);
    execute format('create trigger origem_importacao before insert on public.%I for each row execute function public.origem_importacao()', t);
  end loop;
end $$;

-- ---------- Total gasto por mês (para o bot não ler lançamento por lançamento) ----------
-- security invoker: roda com o papel de quem chama. O bot chama com a chave secreta e passa SEMPRE o user_id do vínculo.
-- Só o service_role pode executar (anon e authenticated não), e a consulta filtra por p_user.
create or replace function public.gastos_por_mes(p_user uuid, p_desde date)
returns table (mes date, total numeric)
language sql stable security invoker set search_path = ''
as $$
  select date_trunc('month', l.data)::date as mes, sum(l.valor) as total
  from public.lancamentos l
  where l.user_id = p_user and l.data >= p_desde
  group by 1
  order by 1
$$;
revoke all on function public.gastos_por_mes(uuid, date) from public, anon, authenticated;
grant execute on function public.gastos_por_mes(uuid, date) to service_role;
