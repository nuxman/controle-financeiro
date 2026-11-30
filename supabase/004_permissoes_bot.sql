-- =====================================================================
-- Permissões mínimas para o bot do WhatsApp (Edge Function, chave secreta = papel service_role).
-- Neste projeto o Supabase NÃO concede acesso automático às tabelas novas, então o bot recebia
-- "permission denied" (erro 42501). Pode rodar mais de uma vez.
--
-- O service_role ignora o RLS; por isso o bot filtra SEMPRE pelo user_id do vínculo (ver doUsuario
-- em supabase/functions/whatsapp/bot.js). Aqui ele recebe só o que usa, nada além.
-- =====================================================================
grant usage on schema public to service_role;

-- Só leitura (para o resumo "hoje"/"semana" e o disponível do dia)
grant select on public.contas, public.receitas, public.compromissos, public.config to service_role;

-- Lançar e desfazer
grant select, insert, delete on public.lancamentos, public.parcelas to service_role;

-- Vínculo do número (lê; grava o user_id da Meta na 1ª mensagem)
grant select, update on public.whatsapp_vinculos to service_role;

-- Mensagens recebidas (idempotência e limite por hora)
grant select, insert on public.whatsapp_mensagens to service_role;

-- Colunas geradas por sequência (identity)
grant usage, select on all sequences in schema public to service_role;

-- Total por mês
grant execute on function public.gastos_por_mes(uuid, date) to service_role;
