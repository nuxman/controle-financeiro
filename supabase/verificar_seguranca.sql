-- Rode no SQL Editor depois do schema.sql, do 002_evolucao.sql e (se usar o WhatsApp) do 003_whatsapp.sql.
select c.relname as tabela,
       c.relrowsecurity as rls,
       c.relforcerowsecurity as rls_forcado,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
       has_table_privilege('anon', c.oid, 'select') as anon_pode_ler,
       exists (select 1 from pg_trigger g where g.tgrelid = c.oid and g.tgname = 'trava_dono') as trava_dono
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
order by 1;
-- Esperado em TODAS as linhas: rls = true, rls_forcado = true, policies = 1 (0 nas whatsapp_*, veja abaixo), anon_pode_ler = false, trava_dono = true.
-- Tabelas esperadas: compromissos, config, contas, importacoes, lancamentos, limites, parcelas, receitas (+ whatsapp_mensagens e whatsapp_vinculos depois do 003, sms_dispositivos depois do 005, descontos_folha depois do 009).

-- A migração 002 foi aplicada? (deve listar 4 linhas)
select table_name, column_name from information_schema.columns
where table_schema = 'public' and column_name = 'importacao_id' order by 1;

-- Contas em moeda estrangeira (002): as 4 colunas e as regras devem existir.
select
  (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'contas'
     and column_name in ('moeda', 'quantidade', 'cotacao', 'cotacao_em')) as colunas_moeda_esperado_4,
  (select count(*) from pg_constraint where conrelid = 'public.contas'::regclass
     and conname in ('contas_moeda_check', 'contas_quantidade_check', 'contas_cotacao_check', 'contas_estrangeira_check')) as regras_moeda_esperado_4;

-- WhatsApp (003): as duas tabelas aparecem na 1ª consulta com policies = 0 (de propósito: só a Edge Function,
-- com a service role, acessa). Elas devem ter rls = true, rls_forcado = true e NENHUM acesso de anon ou authenticated:
select c.relname as tabela, c.relrowsecurity as rls, c.relforcerowsecurity as rls_forcado,
       (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies_esperado_0,
       has_table_privilege('anon', c.oid, 'select,insert,update,delete') as anon_esperado_false,
       has_table_privilege('authenticated', c.oid, 'select,insert,update,delete') as authenticated_esperado_false
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('whatsapp_vinculos', 'whatsapp_mensagens');

-- whatsapp_vinculos (003): telefone e user_id_meta opcionais (pelo menos um), cada um único. Esperado:
-- telefone_e164 e user_id_meta com nullable = YES, e as 2 últimas colunas = true.
select column_name, is_nullable as nullable from information_schema.columns
where table_schema = 'public' and table_name = 'whatsapp_vinculos' and column_name in ('telefone_e164', 'user_id_meta') order by 1;
select
  (select count(*) = 2 from pg_indexes where schemaname = 'public' and tablename = 'whatsapp_vinculos'
     and indexname in ('whatsapp_vinculos_telefone_unico', 'whatsapp_vinculos_user_id_meta_unico') and indexdef like 'CREATE UNIQUE%') as unicos_esperado_true,
  (select count(*) = 3 from pg_constraint where conrelid = 'public.whatsapp_vinculos'::regclass
     and conname in ('whatsapp_vinculos_algum_id', 'whatsapp_vinculos_telefone_e164_check', 'whatsapp_vinculos_user_id_meta_check')) as regras_esperado_true;

-- Colunas origem e wamid em lancamentos e parcelas (deve listar 4 linhas).
select table_name, column_name from information_schema.columns
where table_schema = 'public' and table_name in ('lancamentos', 'parcelas') and column_name in ('origem', 'wamid') order by 1, 2;

-- gastos_por_mes (003): só service_role executa; security invoker (prosecdef = false).
select p.prosecdef as security_definer_esperado_false,
       has_function_privilege('anon', p.oid, 'execute') as anon_esperado_false,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated_esperado_false,
       has_function_privilege('service_role', p.oid, 'execute') as service_role_esperado_true
from pg_proc p where p.oid = 'public.gastos_por_mes(uuid, date)'::regprocedure;

-- Permissões do bot (rode depois do 004_permissoes_bot.sql). Esperado: todas as colunas "true".
select
  has_table_privilege('service_role', 'public.whatsapp_vinculos', 'select')  as vinculos_ler,
  has_table_privilege('service_role', 'public.whatsapp_vinculos', 'update')  as vinculos_gravar_meta,
  has_table_privilege('service_role', 'public.whatsapp_mensagens', 'insert') as mensagens_gravar,
  has_table_privilege('service_role', 'public.lancamentos', 'insert')        as lancamentos_gravar,
  has_table_privilege('service_role', 'public.lancamentos', 'delete')        as lancamentos_desfazer,
  has_table_privilege('service_role', 'public.parcelas', 'insert')           as parcelas_gravar,
  has_table_privilege('service_role', 'public.config', 'select')             as config_ler;

-- SMS do cartão (rode depois do 005_sms_cartao.sql). Esperado: todas as colunas "true".
-- sms_dispositivos também aparece na 1ª consulta, com policies = 1 e trava_dono = true.
select
  (select count(*) = 2 from information_schema.columns where table_schema = 'public' and table_name = 'lancamentos'
     and column_name in ('cartao_final', 'sms_hash'))                                                   as colunas_lancamentos,
  (select count(*) = 1 from pg_indexes where schemaname = 'public' and tablename = 'lancamentos'
     and indexname = 'lancamentos_sms_hash_unico' and indexdef like 'CREATE UNIQUE%' and indexdef like '%WHERE%') as hash_unico_parcial,
  (select pg_get_constraintdef(oid) like '%sms%' from pg_constraint
     where conrelid = 'public.lancamentos'::regclass and conname = 'lancamentos_origem_check')          as origem_aceita_sms,
  (select count(*) = 2 from pg_constraint where conrelid = 'public.lancamentos'::regclass
     and conname in ('lancamentos_cartao_final_check', 'lancamentos_sms_hash_check'))                    as regras_lancamentos,
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.sms_dispositivos'::regclass) as dispositivos_rls_forcado,
  not has_table_privilege('anon', 'public.sms_dispositivos', 'select,insert,update,delete')              as anon_sem_acesso,
  not has_table_privilege('authenticated', 'public.sms_dispositivos', 'delete')                          as dono_nao_apaga,
  not has_column_privilege('authenticated', 'public.sms_dispositivos', 'token_hash', 'update')           as dono_nao_troca_hash,
  not has_column_privilege('authenticated', 'public.sms_dispositivos', 'usos_janela', 'update')          as dono_nao_zera_limite,
  has_column_privilege('authenticated', 'public.sms_dispositivos', 'revogado_em', 'update')              as dono_revoga,
  has_table_privilege('service_role', 'public.sms_dispositivos', 'select')                               as funcao_le_dispositivo,
  has_column_privilege('service_role', 'public.sms_dispositivos', 'usos_janela', 'update')               as funcao_conta_uso,
  not has_column_privilege('service_role', 'public.sms_dispositivos', 'revogado_em', 'update')           as funcao_nao_desrevoga,
  not has_table_privilege('service_role', 'public.sms_dispositivos', 'insert,delete')                    as funcao_nao_cria_nem_apaga,
  has_table_privilege('service_role', 'public.lancamentos', 'insert')                                    as funcao_grava_lancamento;

-- SMS parcelado (rode depois do 006_sms_parcelas.sql). Esperado: todas as colunas "true".
select
  (select count(*) = 2 from information_schema.columns where table_schema = 'public' and table_name = 'parcelas'
     and column_name in ('cartao_final', 'sms_hash'))                                                   as colunas_parcelas,
  (select count(*) = 1 from pg_indexes where schemaname = 'public' and tablename = 'parcelas'
     and indexname = 'parcelas_sms_hash_unico' and indexdef like 'CREATE UNIQUE%' and indexdef like '%WHERE%') as hash_unico_parcial,
  (select pg_get_constraintdef(oid) like '%sms%' from pg_constraint
     where conrelid = 'public.parcelas'::regclass and conname = 'parcelas_origem_check')                as origem_aceita_sms,
  (select count(*) = 2 from pg_constraint where conrelid = 'public.parcelas'::regclass
     and conname in ('parcelas_cartao_final_check', 'parcelas_sms_hash_check'))                         as regras_parcelas,
  has_table_privilege('service_role', 'public.parcelas', 'select')                                       as funcao_le_parcela,
  has_table_privilege('service_role', 'public.parcelas', 'insert')                                       as funcao_grava_parcela;

-- Extrato CSV (rode depois do 007_extrato.sql). Esperado: todas as colunas "true".
select
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'config'
     and column_name = 'nome_pix')                                                                      as coluna_nome_pix,
  (select count(*) = 1 from pg_constraint where conrelid = 'public.config'::regclass
     and conname = 'config_nome_pix_check')                                                             as regra_nome_pix,
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'lancamentos'
     and column_name = 'extrato_chave')                                                                 as coluna_extrato_chave,
  (select count(*) = 1 from pg_constraint where conrelid = 'public.lancamentos'::regclass
     and conname = 'lancamentos_extrato_chave_check')                                                   as regra_extrato_chave,
  (select count(*) = 1 from pg_indexes where schemaname = 'public' and tablename = 'lancamentos'
     and indexname = 'lancamentos_extrato_chave_unico' and indexdef like 'CREATE UNIQUE%' and indexdef like '%user_id, extrato_chave%'
     and indexdef like '%WHERE%')                                                                       as chave_unica_parcial,
  (select pg_get_constraintdef(oid) like '%extrato_bradesco%' from pg_constraint
     where conrelid = 'public.importacoes'::regclass and conname = 'importacoes_tipo_check')            as tipo_extrato_aceito,
  not has_table_privilege('anon', 'public.lancamentos', 'select,insert,update,delete')                  as anon_sem_acesso;

-- Conta, pessoa e progresso das parcelas (rode depois do 008_pessoas_parcelas_conta.sql). Esperado: todas as colunas "true".
-- (has_column_privilege com vários privilégios separados por vírgula vale se tiver QUALQUER um: por isso um por vez.)
select
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'lancamentos' and column_name = 'conta_id') as coluna_conta_id,
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'compromissos' and column_name = 'pessoa') as coluna_pessoa_compromissos,
  (select count(*) = 2 from information_schema.columns where table_schema = 'public' and table_name = 'parcelas'
     and column_name in ('pessoa', 'total_parcelas'))                                                    as colunas_parcelas,
  (select count(*) = 1 from pg_constraint where conrelid = 'public.lancamentos'::regclass and contype = 'f'
     and pg_get_constraintdef(oid) like '%(conta_id)%contas%ON DELETE SET NULL%')                        as fk_conta_set_null,
  exists (select 1 from pg_trigger where tgrelid = 'public.lancamentos'::regclass and tgname = 'conta_do_dono') as trigger_conta_do_dono,
  (select not prosecdef from pg_proc where oid = 'public.conta_do_dono()'::regprocedure)                as trigger_security_invoker,
  (select count(*) = 1 from pg_indexes where schemaname = 'public' and tablename = 'lancamentos' and indexname = 'lancamentos_user_conta') as indice_conta,
  (select count(*) = 3 from pg_constraint where conname in ('compromissos_pessoa_check', 'parcelas_pessoa_check', 'parcelas_total_parcelas_check')) as regras_008,
  (has_column_privilege('authenticated', 'public.lancamentos', 'conta_id', 'select') and has_column_privilege('authenticated', 'public.lancamentos', 'conta_id', 'insert') and has_column_privilege('authenticated', 'public.lancamentos', 'conta_id', 'update')) as app_conta_id,
  (has_column_privilege('authenticated', 'public.compromissos', 'pessoa', 'select') and has_column_privilege('authenticated', 'public.compromissos', 'pessoa', 'insert') and has_column_privilege('authenticated', 'public.compromissos', 'pessoa', 'update')) as app_pessoa_compromissos,
  (has_column_privilege('authenticated', 'public.parcelas', 'pessoa', 'select') and has_column_privilege('authenticated', 'public.parcelas', 'pessoa', 'insert') and has_column_privilege('authenticated', 'public.parcelas', 'pessoa', 'update')) as app_pessoa_parcelas,
  (has_column_privilege('authenticated', 'public.parcelas', 'total_parcelas', 'select') and has_column_privilege('authenticated', 'public.parcelas', 'total_parcelas', 'insert') and has_column_privilege('authenticated', 'public.parcelas', 'total_parcelas', 'update')) as app_total_parcelas,
  has_column_privilege('service_role', 'public.parcelas', 'total_parcelas', 'insert')                   as funcao_sms_grava_total,
  not has_table_privilege('anon', 'public.lancamentos', 'select,insert,update,delete')
    and not has_table_privilege('anon', 'public.parcelas', 'select,insert,update,delete')
    and not has_table_privilege('anon', 'public.compromissos', 'select,insert,update,delete')            as anon_sem_acesso;

-- Descontos em folha (rode depois do 009_descontos_folha.sql). Esperado: todas as colunas "true".
-- descontos_folha também aparece na 1ª consulta, com policies = 1 e trava_dono = true.
select
  (select count(*) = 11 from information_schema.columns where table_schema = 'public' and table_name = 'descontos_folha'
     and column_name in ('id', 'user_id', 'created_at', 'descricao', 'valor_parcela', 'parcela_atual', 'total_parcelas',
                         'mes_referencia', 'taxa_mensal', 'saldo_devedor', 'saldo_em'))                  as colunas,
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.descontos_folha'::regclass) as rls_forcado,
  (select count(*) = 1 from pg_policies where schemaname = 'public' and tablename = 'descontos_folha')  as uma_policy,
  exists (select 1 from pg_trigger where tgrelid = 'public.descontos_folha'::regclass and tgname = 'trava_dono') as trava_dono,
  (select count(*) from pg_constraint where conrelid = 'public.descontos_folha'::regclass and contype = 'c' and conname <> 'descontos_folha_atual_ate_total') = 7 as regras_por_coluna,
  exists (select 1 from pg_constraint where conrelid = 'public.descontos_folha'::regclass
     and conname = 'descontos_folha_atual_ate_total')                                                    as atual_ate_total,
  (has_table_privilege('authenticated', 'public.descontos_folha', 'select') and has_table_privilege('authenticated', 'public.descontos_folha', 'insert')
     and has_table_privilege('authenticated', 'public.descontos_folha', 'update') and has_table_privilege('authenticated', 'public.descontos_folha', 'delete')) as app_acesso,
  not has_table_privilege('anon', 'public.descontos_folha', 'select,insert,update,delete')              as anon_sem_acesso,
  not has_table_privilege('service_role', 'public.descontos_folha', 'select,insert,update,delete')      as service_role_sem_acesso;

-- Pessoa padrão por cartão (rode depois do 010_pessoa_cartao.sql). Esperado: todas as colunas "true".
-- cartoes_pessoa também aparece na 1ª consulta, com policies = 1 e trava_dono = true.
select
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'lancamentos' and column_name = 'pessoa') as coluna_pessoa_lancamentos,
  (select count(*) = 3 from pg_constraint where conname in ('lancamentos_pessoa_check', 'receitas_pessoa_check', 'config_pessoa_foco_check')) as regras_pessoa,
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'receitas' and column_name = 'pessoa') as coluna_pessoa_receitas,
  (select count(*) = 1 from information_schema.columns where table_schema = 'public' and table_name = 'config' and column_name = 'pessoa_foco') as coluna_pessoa_foco,
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.cartoes_pessoa'::regclass) as rls_forcado,
  (select count(*) = 1 from pg_policies where schemaname = 'public' and tablename = 'cartoes_pessoa')   as uma_policy,
  exists (select 1 from pg_trigger where tgrelid = 'public.cartoes_pessoa'::regclass and tgname = 'trava_dono') as trava_dono,
  (select count(*) = 2 from pg_trigger where tgname = 'pessoa_do_cartao'
     and tgrelid in ('public.lancamentos'::regclass, 'public.parcelas'::regclass))                       as gatilhos_insert,
  (select not prosecdef from pg_proc where oid = 'public.pessoa_do_cartao()'::regprocedure)            as gatilho_security_invoker,
  (has_table_privilege('authenticated', 'public.cartoes_pessoa', 'select') and has_table_privilege('authenticated', 'public.cartoes_pessoa', 'insert')
     and has_table_privilege('authenticated', 'public.cartoes_pessoa', 'update') and has_table_privilege('authenticated', 'public.cartoes_pessoa', 'delete')) as app_acesso,
  (has_column_privilege('authenticated', 'public.lancamentos', 'pessoa', 'insert') and has_column_privilege('authenticated', 'public.lancamentos', 'pessoa', 'update')) as app_pessoa_lancamentos,
  has_table_privilege('service_role', 'public.cartoes_pessoa', 'select')
    and not has_table_privilege('service_role', 'public.cartoes_pessoa', 'insert,update,delete')        as funcao_sms_so_le,
  not has_table_privilege('anon', 'public.cartoes_pessoa', 'select,insert,update,delete')               as anon_sem_acesso;
