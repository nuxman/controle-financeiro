// Compras do cartão Bradesco por SMS/RCS. O MacroDroid (no celular do titular) faz POST com o texto da notificação
// e o token do aparelho; aqui o texto vira um lançamento de crédito (ou uma linha em parcelas) do dono do token.
// JavaScript puro: roda no Deno (Edge Function, via index.ts) e no Node (tests/sms.test.mjs).
// Interpretar o texto, fuso, faixa e hash ficam em js/sms.js (cópia em ../_shared/sms.js, a mesma do navegador).
import { doUsuario, motivoSeguro } from '../_shared/supabase.js';

export { FUSO_BANCO, FUSO_USUARIO, normalizar, lerMensagem, dataNoFuso, dataDoUsuario, sha256Hex, hashDaCompra } from '../_shared/sms.js';
import { lerMensagem, sha256Hex, dentroDaFaixa, registroDaCompra } from '../_shared/sms.js';

export const LIMITE_HORA = 60;
export const MAX_CORPO = 4096;
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes em base64url, sem "=" (gerado no app)
const enc = new TextEncoder();

// ---------------- Handler ----------------
const vazio = (status) => new Response(null, { status });

// deps: { rest, agora: () => Date, log }
export function criarHandler(deps) {
  const log = deps.log || ((evento, extra) => console.log(JSON.stringify({ evento, ...extra })));
  return async (req) => {
    if (req.method !== 'POST') return vazio(405);
    if ((req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') return vazio(400);
    if (Number(req.headers.get('content-length') || 0) > MAX_CORPO) return vazio(413);
    const corpo = await req.text();
    if (enc.encode(corpo).length > MAX_CORPO) return vazio(413);

    const token = /^Bearer (\S+)$/.exec(req.headers.get('authorization') || '')?.[1] || '';
    if (!TOKEN.test(token)) { log('token_invalido'); return vazio(401); }
    try {
      // Única consulta sem user_id: é ela que descobre o dono. Revogado não vale.
      const [disp] = await deps.rest('GET', 'sms_dispositivos',
        `select=id,user_id,janela_inicio,usos_janela&token_hash=eq.${await sha256Hex(token)}&revogado_em=is.null&limit=1`);
      if (!disp?.user_id) { log('token_invalido'); return vazio(401); }
      const u = doUsuario(deps.rest, disp.user_id);
      const agora = deps.agora();

      // Limite conhecido: ler e regravar o contador não é atômico (duas requisições simultâneas podem contar uma a menos).
      // Serve para um celular; se precisar de exatidão, trocar por um update ... returning numa função SQL.
      const nova = !disp.janela_inicio || agora.getTime() - Date.parse(disp.janela_inicio) >= 3600000;
      const usos = nova ? 1 : Number(disp.usos_janela || 0) + 1;
      await u.atualizar('sms_dispositivos', disp.id, {
        ultimo_uso: agora.toISOString(), janela_inicio: nova ? agora.toISOString() : disp.janela_inicio, usos_janela: usos,
      });
      if (usos > LIMITE_HORA) { log('limite_hora'); return vazio(429); }

      let texto;
      try { texto = JSON.parse(corpo)?.texto; } catch { /* abaixo */ }
      if (typeof texto !== 'string') return vazio(400);

      const c = lerMensagem(texto);
      if (c.tipo === 'aviso') { log('aviso_ignorado'); return vazio(200); }
      if (c.tipo !== 'compra') { log('formato_desconhecido'); return vazio(200); }
      const r = await registroDaCompra(c);
      if (!dentroDaFaixa(r.data, agora)) { log('formato_desconhecido', { motivo: 'data_fora_da_faixa' }); return vazio(200); }
      // user_id: sempre o do dispositivo (doUsuario sobrescreve). Do corpo só se lê "texto".
      try {
        await u.inserir(r.tabela, r.linha);
      } catch (e) {
        if (/^rest 409 (lancamentos|parcelas) 23505$/.test(e?.message)) { log('sms_repetido'); return vazio(200); }
        throw e;
      }
      log('sms_gravado');
      return Response.json({ ok: true });
    } catch (e) {
      log('erro_interno', { motivo: motivoSeguro(e) });
      return vazio(500);
    }
  };
}
