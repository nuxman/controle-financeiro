// Mensagens do Bradesco Cartões coladas na aba Lançar → itens para revisar. Funções puras: nada de rede nem DOM.
// A interpretação é a mesma da Edge Function sms (js/sms.js): mesmo hash, mesma data, mesmo registro.
import { separarMensagens, lerMensagem, registroDaCompra, dentroDaFaixa } from '../sms.js';

// Item: { texto, tipo: 'a_vista'|'parcelada'|'aviso'|'desconhecida', status: 'ok'|'ja_registrada'|'repetida'|'fora_da_faixa'|null,
//         marcado, compra, tabela, linha }. Só itens 'ok' podem ser marcados.
export async function planoMensagens(texto, d, agora = new Date()) {
  const gravados = new Set([...(d.lancamentos || []), ...(d.parcelas || [])].map((x) => x.sms_hash).filter(Boolean));
  const vistos = new Set();
  const itens = [];
  for (const msg of separarMensagens(texto)) {
    const c = lerMensagem(msg);
    if (c.tipo !== 'compra') { itens.push({ texto: msg.slice(0, 200), tipo: c.tipo === 'aviso' ? 'aviso' : 'desconhecida', status: null, marcado: false }); continue; }
    const r = await registroDaCompra(c);
    const h = r.linha.sms_hash;
    const status = gravados.has(h) ? 'ja_registrada' : vistos.has(h) ? 'repetida' : !dentroDaFaixa(r.data, agora) ? 'fora_da_faixa' : 'ok';
    vistos.add(h);
    itens.push({ texto: msg.slice(0, 200), tipo: c.parcelas > 1 ? 'parcelada' : 'a_vista', status, marcado: status === 'ok', compra: c, ...r });
  }
  return itens;
}
