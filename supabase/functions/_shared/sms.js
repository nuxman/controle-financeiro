// Mensagens de compra do Bradesco Cartões (SMS/RCS): interpretar o texto, fuso, faixa de datas, hash e o que gravar.
// Fonte ÚNICA, usada pelo navegador (colar mensagens) e pela Edge Function sms. Funções puras: nada de rede nem DOM.
// Depois de mexer aqui: npm run copiar-calc (copia para supabase/functions/_shared/sms.js; um teste confere).
import { categorizar } from './calc.js';

export const FUSO_BANCO = 'America/Sao_Paulo';   // hora que vem na mensagem
export const FUSO_USUARIO = 'America/Porto_Velho'; // data gravada no lançamento
export const DIAS_FUTURO = 1, DIAS_PASSADO = 90;
const MAX_CENTAVOS = 100000000;     // lancamentos.valor < 1.000.000
const MAX_PARCELAS = 48;            // parcelas.quantidade between 1 and 48

// ---------------- Texto da mensagem ----------------
const INICIO = String.raw`COMPRA APROVADA NO CARTAO FINAL (\d{4}) EM (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})`;
const VALOR = String.raw`R\$ ?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})`;
// À vista: "... 20:57. VALOR DE R$ 59,90 LOJA  CIDADE."
const A_VISTA = new RegExp(String.raw`${INICIO}\.? VALOR DE ${VALOR} (.+?)\.?$`);
// Parcelada: "... 16:40 NO VALOR DE R$ 219,99 EM 2 X LOJA  CIDADE." (sem ponto após a hora; valor = TOTAL da compra)
const PARCELADA = new RegExp(String.raw`${INICIO} NO VALOR DE ${VALOR} EM (\d{1,2}) ?X (.+?)\.?$`);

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

// ---------------- Várias mensagens coladas de uma vez ----------------
// Cada mensagem começa em "BRADESCO CARTOES:" ou "BRADESCO:". O app Mensagens põe data/hora entre elas
// (ex.: "Hoje 20:58"): dentro de cada pedaço, a compra termina na 1ª linha terminada em "." que já forma
// uma compra completa; o que vem depois é descartado. Sem compra, o pedaço fica inteiro (aviso / desconhecida).
const RE_INICIO_MSG = /BRADESCO(?: CART(?:O|Õ)ES)?\s*:/gi;
export function separarMensagens(texto) {
  const t = String(texto ?? '').slice(0, 100000);
  const inicios = [...t.matchAll(RE_INICIO_MSG)].map((m) => m.index);
  return inicios.map((ini, i) => {
    const linhas = t.slice(ini, inicios[i + 1] ?? t.length).split(/\r?\n/);
    for (let k = 1; k <= linhas.length; k++) {
      const parte = linhas.slice(0, k).join('\n').trim();
      if (/\.$/.test(parte) && lerMensagem(parte).tipo === 'compra') return parte;
    }
    return linhas.join('\n').trim();
  }).filter(Boolean);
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
// Data (Porto Velho) aceita: de 90 dias atrás até amanhã.
export function dentroDaFaixa(data, agora) {
  const dias = diasEntre(dataNoFuso(FUSO_USUARIO, agora), data);
  return dias <= DIAS_FUTURO && dias >= -DIAS_PASSADO;
}

// ---------------- Hash e registro ----------------
const enc = new TextEncoder();
export async function sha256Hex(txt) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(txt));
  return Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
}
export const titulo = (s) => s.toLowerCase().replace(/(^|\s)(\S)/g, (_, a, b) => a + b.toUpperCase());

// Identidade da mensagem: o MacroDroid pode disparar mais de uma vez para a mesma notificação.
// Duas compras idênticas (mesmo cartão, valor e estabelecimento) no MESMO minuto geram o mesmo sms_hash:
// a segunda é tratada como repetida e não grava (a mensagem não traz segundos nem id para diferenciar).
// Parcelada inclui o n ("|2x"); à vista fica sem sufixo, igual aos hashes já gravados pela 1.8.0.
export const hashDaCompra = (c) => sha256Hex(`${c.cartaoFinal}|${c.data}T${c.hora}|${c.centavos}|${c.estabelecimento}${c.parcelas > 1 ? `|${c.parcelas}x` : ''}`);

// Compra lida → { tabela, linha } a gravar (sem user_id: quem grava decide o dono).
// Igual ao bot do WhatsApp: valor_parcela arredondado a 2 casas, então valor_parcela × n pode diferir
// do total em alguns centavos (ex.: 100,00 em 3x = 3 × 33,33 = 99,99). O banco guarda só a parcela.
export async function registroDaCompra(c) {
  const data = dataDoUsuario(c.data, c.hora);
  const descricao = titulo(c.estabelecimento).slice(0, 80);
  const comum = { descricao, categoria: categorizar(descricao), origem: 'sms', cartao_final: c.cartaoFinal, sms_hash: await hashDaCompra(c) };
  if (c.parcelas > 1) return { tabela: 'parcelas', data, linha: { ...comum, cartao: 'crédito', valor_parcela: Math.round(c.centavos / c.parcelas) / 100,
    quantidade: c.parcelas, total_parcelas: c.parcelas, primeiro_mes: data.slice(0, 7) + '-01' } }; // mês da compra em Porto Velho
  return { tabela: 'lancamentos', data, linha: { ...comum, data, valor: c.centavos / 100, meio: 'credito' } };
}
