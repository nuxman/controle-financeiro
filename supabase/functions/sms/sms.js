// Compras do cartão Bradesco por SMS/RCS. O MacroDroid (no celular do titular) faz POST com o texto da notificação
// e o token do aparelho; aqui o texto vira um lançamento de crédito (ou uma linha em parcelas) do dono do token.
// JavaScript puro: roda no Deno (Edge Function, via index.ts) e no Node (tests/sms.test.mjs).
import { categorizar } from '../_shared/calc.js';
import { doUsuario, motivoSeguro } from '../_shared/supabase.js';

export const FUSO_BANCO = 'America/Sao_Paulo';   // hora que vem na mensagem
export const FUSO_USUARIO = 'America/Porto_Velho'; // data gravada no lançamento
export const LIMITE_HORA = 60;
export const MAX_CORPO = 4096;
const DIAS_FUTURO = 1, DIAS_PASSADO = 90;
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes em base64url, sem "=" (gerado no app)
const MAX_CENTAVOS = 100000000;     // lancamentos.valor < 1.000.000

// ---------------- Texto da mensagem ----------------
const INICIO = String.raw`COMPRA APROVADA NO CARTAO FINAL (\d{4}) EM (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})`;
const VALOR = String.raw`R\$ ?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})`;
// À vista: "... 20:57. VALOR DE R$ 59,90 LOJA  CIDADE."
const A_VISTA = new RegExp(String.raw`${INICIO}\.? VALOR DE ${VALOR} (.+?)\.?$`);
// Parcelada: "... 16:40 NO VALOR DE R$ 219,99 EM 2 X LOJA  CIDADE." (sem ponto após a hora; valor = TOTAL da compra)
const PARCELADA = new RegExp(String.raw`${INICIO} NO VALOR DE ${VALOR} EM (\d{1,2}) ?X (.+?)\.?$`);
const MAX_PARCELAS = 48; // parcelas.quantidade between 1 and 48

export const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '')
  .toUpperCase().replace(/[\r\n\t]+/g, ' ').trim();

// { tipo: 'compra', cartaoFinal, data: 'AAAA-MM-DD', hora: 'HH:MM' (Brasília), centavos (total), parcelas, estabelecimento }
// | { tipo: 'aviso' } | { tipo: 'desconhecido' }
export function lerMensagem(texto) {
  const t = normalizar(texto);
  const av = A_VISTA.exec(t), pa = av ? null : PARCELADA.exec(t);
  if (!av && !pa) return /ACIMA DO LIMITE/.test(t) ? { tipo: 'aviso' } : { tipo: 'desconhecido' };
  const [, cartaoFinal, dd, mm, aaaa, hh, mi, inteiro, cent, ...fim] = av || pa;
  const [n, resto] = pa ? [Number(fim[0]), fim[1]] : [1, fim[0]];
  // Parcelada fora de 2..48, ou "EM n X" no formato da à vista: não é um formato conhecido.
  if (pa ? n < 2 || n > MAX_PARCELAS : /^EM \d+ ?X /.test(resto)) return { tipo: 'desconhecido' };
  const d = new Date(Date.UTC(+aaaa, +mm - 1, +dd));
  if (d.getUTCMonth() !== +mm - 1 || d.getUTCDate() !== +dd || +hh > 23 || +mi > 59) return { tipo: 'desconhecido' };
  const centavos = Number(inteiro.replace(/\./g, '')) * 100 + Number(cent);
  // Math.round(centavos / n) >= 1: a parcela gravada tem de ser > 0 (regra de parcelas.valor_parcela).
  if (!(centavos > 0 && centavos < MAX_CENTAVOS && Math.round(centavos / n) >= 1)) return { tipo: 'desconhecido' };
  // Estabelecimento e cidade vêm separados por 2+ espaços; o nome também pode ter 2+ espaços dentro.
  // O separador é a ÚLTIMA sequência de 2+ espaços (.* guloso). Sem ela, tudo é estabelecimento.
  const corpo = resto.trim();
  const sep = /^(.*\S)\s{2,}\S.*$/.exec(corpo);
  const estabelecimento = (sep ? sep[1] : corpo).replace(/\s+/g, ' ').trim();
  if (!estabelecimento) return { tipo: 'desconhecido' };
  return { tipo: 'compra', cartaoFinal, data: `${aaaa}-${mm}-${dd}`, hora: `${hh}:${mi}`, centavos, parcelas: n, estabelecimento };
}

// ---------------- Fuso ----------------
// Diferença (ms) entre a hora local do fuso e o UTC no instante t. Pelo Intl, não por offset fixo
// (continua certo se o horário de verão voltar).
function offsetMs(fuso, t) {
  const nome = new Intl.DateTimeFormat('en-US', { timeZone: fuso, timeZoneName: 'longOffset' })
    .formatToParts(t).find((p) => p.type === 'timeZoneName').value; // "GMT-03:00" (ou "GMT")
  const m = /([+-])(\d{2}):(\d{2})/.exec(nome);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) * 60000 : 0;
}
export const dataNoFuso = (fuso, t) => new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);

// "30/11/2026 20:57" em Brasília → data em Porto Velho ("2026-11-30"; 00:30 de Brasília é o dia anterior aqui).
export function dataDoUsuario(data, hora) {
  const local = Date.parse(`${data}T${hora}:00Z`);
  return dataNoFuso(FUSO_USUARIO, new Date(local - offsetMs(FUSO_BANCO, new Date(local))));
}

const diasEntre = (de, ate) => Math.round((Date.parse(ate) - Date.parse(de)) / 86400000);

// ---------------- Utilidades ----------------
const enc = new TextEncoder();
export async function sha256Hex(txt) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(txt));
  return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
}
const titulo = (s) => s.toLowerCase().replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());

// Identidade da mensagem: o MacroDroid pode disparar mais de uma vez para a mesma notificação.
// Duas compras idênticas (mesmo cartão, valor e estabelecimento) no MESMO minuto geram o mesmo sms_hash:
// a segunda é tratada como repetida e não grava (a mensagem não traz segundos nem id para diferenciar).
// Parcelada inclui o n ("|2x"); à vista fica sem sufixo, igual aos hashes já gravados pela 1.8.0.
export const hashDaCompra = (c) => sha256Hex(`${c.cartaoFinal}|${c.data}T${c.hora}|${c.centavos}|${c.estabelecimento}${c.parcelas > 1 ? `|${c.parcelas}x` : ''}`);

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

      // ponytail: ler e regravar o contador não é atômico (duas requisições simultâneas podem contar uma a menos).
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
      const data = dataDoUsuario(c.data, c.hora);
      const dias = diasEntre(dataNoFuso(FUSO_USUARIO, agora), data);
      if (dias > DIAS_FUTURO || dias < -DIAS_PASSADO) { log('formato_desconhecido', { motivo: 'data_fora_da_faixa' }); return vazio(200); }

      const descricao = titulo(c.estabelecimento).slice(0, 80);
      // user_id: sempre o do dispositivo (doUsuario sobrescreve). Do corpo só se lê "texto".
      const comum = { descricao, categoria: categorizar(descricao), origem: 'sms', cartao_final: c.cartaoFinal, sms_hash: await hashDaCompra(c) };
      try {
        if (c.parcelas > 1) {
          // Igual ao bot do WhatsApp: valor_parcela arredondado a 2 casas, então valor_parcela × n pode diferir
          // do total em alguns centavos (ex.: 100,00 em 3x = 3 × 33,33 = 99,99). O banco guarda só a parcela.
          await u.inserir('parcelas', {
            ...comum, cartao: 'crédito', valor_parcela: Math.round(c.centavos / c.parcelas) / 100,
            quantidade: c.parcelas, primeiro_mes: data.slice(0, 7) + '-01', // mês da compra em Porto Velho
          });
        } else {
          await u.inserir('lancamentos', { ...comum, data, valor: c.centavos / 100, meio: 'credito' });
        }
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
