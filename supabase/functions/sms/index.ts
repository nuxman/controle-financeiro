// Edge Function das compras do cartão por SMS/RCS. Publicar com: supabase functions deploy sms --no-verify-jwt
// (o MacroDroid não tem JWT: a porta de entrada é o token do celular, conferido pelo hash em sms_dispositivos).
// Toda a lógica está em sms.js (testada com node --test).
import { criarHandler } from './sms.js';
import { chaveDoSupabase, restSupabase } from '../_shared/supabase.js';

Deno.serve(criarHandler({
  // Injetadas pelo próprio Supabase (não defina à mão): SUPABASE_URL e SUPABASE_SECRET_KEYS ou SUPABASE_SERVICE_ROLE_KEY.
  rest: restSupabase(Deno.env.get('SUPABASE_URL') ?? '',
    chaveDoSupabase(Deno.env.get('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))),
  agora: () => new Date(),
}));
