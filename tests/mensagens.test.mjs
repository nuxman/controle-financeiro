// Colar mensagens do Bradesco Cartões (aba Lançar). Dados FICTÍCIOS: cartão 0000, lojas inventadas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { separarMensagens, hashDaCompra, lerMensagem } from '../js/sms.js';
import { planoMensagens } from '../js/import/mensagens.js';
import { gravarMensagens } from '../js/import/gravar.js';

const AGORA = new Date('2026-12-01T15:00:00Z');
const A_VISTA = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 30/11/2026 20:57. VALOR DE R$ 59,90 LANCHONETE EXEMPLO    PORTO VELHO.';
const PARCELADA = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 29/11/2026 16:40 NO VALOR DE R$ 219,99 EM 2 X LOJA EXEMPLO COMER       PORTO VELHO.';
const AVISO = 'BRADESCO: Em 01/12, seu cartao final 0000 teve uma compra aprovada acima do limite disponivel. Este servico emergencial e isento de tarifa.';
const VELHA = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 01/06/2026 10:00. VALOR DE R$ 5,00 PADARIA FICTICIA  CIDADE.';
// Como sai do app Mensagens: data/hora do app entre as mensagens, a mesma compra duas vezes e uma mensagem estranha.
const COLAGEM = `Ontem 20:58\n${A_VISTA}\n20:58\n${PARCELADA}\nHoje 08:00\n${AVISO}\n${A_VISTA}\nBRADESCO: sua fatura fechou.\n${VELHA}\n`;

test('a cópia supabase/functions/_shared/sms.js é idêntica a js/sms.js (rode npm run copiar-calc)', () => {
  const ler = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(ler('../supabase/functions/_shared/sms.js'), ler('../js/sms.js'));
});

test('separa várias mensagens e descarta a data/hora do app no meio', () => {
  const m = separarMensagens(COLAGEM);
  assert.equal(m.length, 6);
  assert.equal(m[0], A_VISTA);
  assert.equal(m[1], PARCELADA);
  assert.match(m[2], /ACIMA DO LIMITE/i);
  assert.ok(!m.some((x) => /Ontem|Hoje|\n/.test(x))); // nada do app Mensagens sobra dentro de uma compra
});

test('plano: à vista, parcelada, aviso, desconhecida, repetida e fora da faixa', async () => {
  const p = await planoMensagens(COLAGEM, { lancamentos: [], parcelas: [] }, AGORA);
  assert.deepEqual(p.map((i) => [i.tipo, i.status]), [
    ['a_vista', 'ok'], ['parcelada', 'ok'], ['aviso', null], ['a_vista', 'repetida'], ['desconhecida', null], ['a_vista', 'fora_da_faixa']]);
  assert.deepEqual(p.map((i) => i.marcado), [true, true, false, false, false, false]);
  const [av, pa] = p;
  assert.equal(av.tabela, 'lancamentos');
  assert.deepEqual({ ...av.linha, sms_hash: undefined }, { descricao: 'Lanchonete Exemplo', categoria: 'Restaurantes e lanches', origem: 'sms', cartao_final: '0000', sms_hash: undefined, data: '2026-11-30', valor: 59.9, meio: 'credito' });
  assert.equal(av.linha.sms_hash, await hashDaCompra(lerMensagem(A_VISTA))); // o mesmo hash da função sms
  assert.equal(pa.tabela, 'parcelas');
  assert.equal(pa.linha.quantidade, 2);
  assert.equal(pa.linha.total_parcelas, 2);
  assert.equal(pa.linha.valor_parcela, 110);
  assert.equal(pa.linha.primeiro_mes, '2026-11-01');
});

test('plano: já registrada (o sms_hash já existe para o usuário) não vem marcada', async () => {
  const [av, pa] = await planoMensagens(`${A_VISTA}\n${PARCELADA}`, { lancamentos: [], parcelas: [] }, AGORA);
  const d = { lancamentos: [{ id: 'l1', sms_hash: av.linha.sms_hash }], parcelas: [{ id: 'p1', sms_hash: pa.linha.sms_hash }] };
  const p = await planoMensagens(`${A_VISTA}\n${PARCELADA}`, d, AGORA);
  assert.deepEqual(p.map((i) => [i.status, i.marcado]), [['ja_registrada', false], ['ja_registrada', false]]);
});

test('gravar: à vista em lancamentos, parcelada em parcelas; 23505 = já registrada, sem erro', async () => {
  const t = { lancamentos: [], parcelas: [] };
  const hashes = new Set();
  const db = { inserir: async (tab, l) => { if (hashes.has(l.sms_hash)) throw Object.assign(new Error('duplicate key'), { code: '23505' }); hashes.add(l.sms_hash); t[tab].push(l); return [l]; } };
  const itens = await planoMensagens(COLAGEM, { lancamentos: [], parcelas: [] }, AGORA);
  assert.deepEqual(await gravarMensagens(db, itens), { gravadas: 2, jaRegistradas: 0 });
  assert.equal(t.lancamentos.length, 1);
  assert.equal(t.parcelas.length, 1);
  // Revisão velha (a função sms gravou no meio tempo): o índice único barra e não vira erro.
  assert.deepEqual(await gravarMensagens(db, itens), { gravadas: 0, jaRegistradas: 2 });
  // Outro erro do banco aparece.
  const ruim = { inserir: async () => { throw Object.assign(new Error('permission denied'), { code: '42501' }); } };
  await assert.rejects(gravarMensagens(ruim, itens), /permission denied/);
});
