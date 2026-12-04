import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodificar, ehExtratoBradesco, lerExtratoBradesco, classificarLinha, planoExtrato, registrosExtrato, totaisPorClasse, chaveExtrato, RE_CHAVE, contaBradesco } from '../js/import/extrato.js';
import { gravarExtrato } from '../js/import/gravar.js';

// Fixtures fictícias guardadas em UTF-8 (o .gitignore barra *.csv); aqui viram o formato real: Latin-1 e quebras só CR.
const fx = (n) => readFileSync(new URL('./fixtures/' + n, import.meta.url), 'utf8');
const comoBradesco = (txt) => Uint8Array.from(txt.replace(/\n/g, '\r'), (ch) => { const c = ch.charCodeAt(0); assert.ok(c < 256); return c; });
const bytesNov = comoBradesco(fx('extrato-bradesco-ficticio.txt'));
const nov = decodificar(bytesNov);
const dez = decodificar(comoBradesco(fx('extrato-bradesco-dezembro-ficticio.txt')));
const TITULAR = 'Beltrano Titular Exemplo';
const dados = (extra = {}) => ({ config: { mes_inicio: '2026-11-01', nome_pix: TITULAR }, lancamentos: [], compromissos: [], ...extra });

test('decodifica Latin-1 com CR puro (Histórico, Crédito) e detecta o Bradesco', () => {
  assert.ok(bytesNov.includes(0xf3) && !bytesNov.includes(0x0a)); // "ó" de Histórico em 1 byte, sem LF
  assert.ok(!nov.includes('\r'));
  assert.match(nov, /Data;Histórico;Docto\.;Crédito \(R\$\);Débito \(R\$\);Saldo/);
  assert.ok(ehExtratoBradesco(nov));
  // UTF-8 (arquivo salvo de novo por uma planilha) também funciona.
  assert.equal(decodificar(new TextEncoder().encode('Histórico\r\nx')), 'Histórico\nx');
});

test('arquivo que não é do Bradesco', () => {
  for (const t of ['Data,Descrição,Valor\n01/11/2026,Mercado,-10,00', 'Extrato de: Ag: 0000 | Conta: 1\nsem cabeçalho', '%PDF-1.7']) {
    const r = lerExtratoBradesco(t);
    assert.deepEqual(r.linhas, []);
    assert.match(r.erros[0], /não é um extrato CSV do Bradesco/);
  }
});

test('lê período e "Últimos Lançamentos"; ignora SALDO ANTERIOR, Total, rodapé e Saldos Invest Fácil', () => {
  const ex = lerExtratoBradesco(nov);
  assert.deepEqual(ex.erros, []);
  assert.deepEqual(ex.periodo, { de: '2026-11-01', ate: '2026-11-30' });
  assert.equal(ex.linhas.length, 16);
  assert.equal(ex.linhas.filter((l) => l.secao === 'ultimos').length, 4);
  assert.ok(!ex.linhas.some((l) => /SALDO|TOTAL|Invest F/i.test(l.historico)));
  assert.ok(!ex.linhas.some((l) => l.valor === 14155.37));
  // Complemento na linha seguinte pertence ao lançamento anterior; sem complemento, fica vazio.
  assert.equal(ex.linhas.find((l) => l.docto === '0035253').complemento, 'Hort Exemplo');
  assert.equal(ex.linhas.find((l) => l.docto === '3990308').complemento, '');
  // Valor com milhar, débito negativo; data dd/mm/aa → 20aa.
  const fatura = ex.linhas.find((l) => l.docto === '1374995');
  assert.equal(fatura.valor, -18480.71);
  assert.equal(fatura.data, '2026-12-04');
  assert.equal(ex.linhas.find((l) => l.docto === '2501294').valor, 15365.05);
});

test('as cinco classes; só gasto vem marcado', () => {
  const p = planoExtrato(lerExtratoBradesco(nov), dados());
  const classe = (doc) => p.linhas.find((l) => l.docto === doc).classe;
  assert.equal(classe('3990308'), 'pagamento_fatura');      // Gasto c Credito
  assert.equal(classe('1374995'), 'pagamento_fatura');      // Provisao Gasto Cart Cred
  assert.equal(classe('0721544'), 'pagamento_fatura');      // Pix para nu Pagamentos
  assert.equal(classe('0000078'), 'pagamento_fatura');      // Pagto Cobranca Bradescard
  assert.equal(classe('0000079'), 'gasto');                 // boleto de outro
  assert.equal(classe('2501294'), 'transferencia_propria'); // Trans Sal p/c/c
  assert.equal(classe('0739343'), 'receita');
  assert.equal(classe('0833333'), 'receita');               // Devolução Pix
  assert.equal(classe('4088871'), 'rendimento');
  assert.equal(classe('1056280'), 'gasto');                 // Pix Qrcode para a escola
  assert.deepEqual(p.linhas.filter((l) => l.marcado).map((l) => l.docto), ['0035253', '0000079', '1056280', '0040000']);
  assert.deepEqual(totaisPorClasse(p.linhas), { gasto: 2182.11, pagamento_fatura: 35670.77, transferencia_propria: 16165.05, receita: 5411.83, rendimento: 0.01 });
});

test('transferência própria só com o nome configurado', () => {
  const ex = lerExtratoBradesco(nov);
  const enviado = ex.linhas.find((l) => l.docto === '0811111');
  const recebido = ex.linhas.find((l) => l.docto === '0822222');
  assert.equal(classificarLinha(enviado, TITULAR), 'transferencia_propria');
  assert.equal(classificarLinha(recebido, 'beltrano titular exemplo'), 'transferencia_propria');
  assert.equal(classificarLinha(enviado, ''), 'gasto');
  assert.equal(classificarLinha(recebido, ''), 'receita');
  assert.equal(classificarLinha(enviado, 'Belt'), 'gasto'); // nome curto não casa por prefixo
  const p = planoExtrato(ex, dados({ config: { mes_inicio: '2026-11-01', nome_pix: null } }));
  assert.equal(p.linhas.find((l) => l.docto === '0811111').marcado, true);
});

test('gasto vira lançamento: descrição limpa, meio, categoria e chave', () => {
  const r = registrosExtrato(planoExtrato(lerExtratoBradesco(nov), dados()));
  assert.deepEqual(r.lancamentos.find((l) => l.extrato_chave.includes('1056280')),
    { data: '2026-11-09', valor: 1060, descricao: 'Pix Escola Exemplo', categoria: 'Educação', meio: 'pix', extrato_chave: '2026-11-09|1056280|-1060.00' });
  const boleto = r.lancamentos.find((l) => l.extrato_chave.includes('0000079'));
  assert.deepEqual([boleto.meio, boleto.descricao, boleto.valor], ['debito', 'Energia Exemplo S/a', 1054.11]);
  assert.ok(r.lancamentos.every((l) => RE_CHAVE.test(l.extrato_chave) && l.valor > 0));
});

test('linhas antes do mes_inicio aparecem, mas não são gravadas', () => {
  const p = planoExtrato(lerExtratoBradesco(nov), dados());
  const antiga = p.linhas.find((l) => l.docto === '0035100');
  assert.equal(antiga.status, 'antes');
  assert.equal(antiga.marcado, false);
  antiga.marcado = true; // mesmo marcada à força, não vai
  assert.ok(!registrosExtrato(p).lancamentos.some((l) => l.extrato_chave.includes('0035100')));
});

test('duplicidade entre duas exportações ("Últimos Lançamentos" de novembro e o período de dezembro)', async () => {
  const exNov = lerExtratoBradesco(nov), exDez = lerExtratoBradesco(dez);
  const db = dbFalso();
  await gravarExtrato(db, exNov, registrosExtrato(planoExtrato(exNov, dados())), 'a'.repeat(64));
  assert.equal(db.t.lancamentos.length, 4);
  // Dezembro com os dados atualizados: a compra de 04/12 aparece como "já importado" e desmarcada.
  const p = planoExtrato(exDez, dados({ lancamentos: db.t.lancamentos }));
  const mercado = p.linhas.find((l) => l.docto === '0040000');
  assert.equal(mercado.status, 'ja_importado');
  assert.equal(mercado.marcado, false);
  assert.equal(p.linhas.find((l) => l.docto === '0040001').marcado, true);
  // Revisão VELHA (sem os lançamentos de novembro): a chave é conferida no servidor e não duplica.
  await gravarExtrato(db, exDez, registrosExtrato(planoExtrato(exDez, dados())), 'b'.repeat(64));
  assert.equal(db.t.lancamentos.filter((l) => l.extrato_chave === chaveExtrato(mercado)).length, 1);
  assert.equal(db.t.lancamentos.length, 5);
  // Mesmo arquivo de novo: barrado pelo hash.
  await assert.rejects(gravarExtrato(db, exDez, registrosExtrato(planoExtrato(exDez, dados())), 'b'.repeat(64)), /já foi importado/);
});

test('gasto parecido já lançado à mão vem desmarcado', () => {
  const p = planoExtrato(lerExtratoBradesco(nov), dados({ lancamentos: [{ id: 'x', data: '2026-11-08', valor: 1060, descricao: 'escola' }] }));
  const escola = p.linhas.find((l) => l.docto === '1056280');
  assert.equal(escola.duplicata.id, 'x');
  assert.equal(escola.marcado, false);
});

test('transformar em compromisso mensal: a partir do mês seguinte, em vez de lançar', () => {
  const p = planoExtrato(lerExtratoBradesco(nov), dados());
  p.linhas.find((l) => l.docto === '1056280').compromisso = true;
  const r = registrosExtrato(p);
  assert.ok(!r.lancamentos.some((l) => l.extrato_chave.includes('1056280')));
  assert.deepEqual(r.compromissos, [{ descricao: 'Pix Escola Exemplo', categoria: 'Educação', valor: 1060, recorrente: true, inicio: '2026-12-01', fim: null }]);
  // Já existe um compromisso recorrente igual: não cria outro.
  assert.deepEqual(registrosExtrato(p, [{ descricao: 'PIX ESCOLA EXEMPLO', recorrente: true, fim: null }]).compromissos, []);
});

function dbFalso() {
  const t = { importacoes: [], lancamentos: [], compromissos: [] };
  let n = 0;
  return {
    t,
    listar: async (tab) => t[tab].map((x) => ({ ...x })),
    inserir: async (tab, l) => {
      const ls = [].concat(l).map((x) => ({ id: 'id' + ++n, ...x }));
      // Índice único parcial (user_id, extrato_chave) da 007.
      if (tab === 'lancamentos' && ls.some((x) => x.extrato_chave && t.lancamentos.some((y) => y.extrato_chave === x.extrato_chave))) throw new Error('duplicate key');
      t[tab].push(...ls); return ls;
    },
    apagar: async (tab, id) => { t[tab] = t[tab].filter((x) => x.id !== id); },
  };
}

// ---------- 1.10.0: conta de onde saiu o dinheiro ----------
const CONTA = 'cccccccc-0000-0000-0000-000000000001', CONTA_OUTRO = 'cccccccc-0000-0000-0000-000000000002';

test('extrato: conta_id em todos os gastos; pré-seleção pela conta-corrente "Bradesco"', () => {
  const contas = [{ id: 'x', tipo: 'reserva', nome: 'Bradesco poupança' }, { id: CONTA, tipo: 'corrente', nome: 'Conta bradesco' }];
  assert.equal(contaBradesco(contas), CONTA);
  assert.equal(contaBradesco([{ id: 'y', tipo: 'corrente', nome: 'Nubank' }]), null);
  const r = registrosExtrato(planoExtrato(lerExtratoBradesco(nov), dados()), [], CONTA);
  assert.ok(r.lancamentos.length && r.lancamentos.every((l) => l.conta_id === CONTA));
  assert.ok(registrosExtrato(planoExtrato(lerExtratoBradesco(nov), dados())).lancamentos.every((l) => !('conta_id' in l)));
});

test('extrato: conta de outro usuário é recusada pelo banco e a importação é desfeita', async () => {
  // Banco falso no papel do gatilho conta_do_dono (008): conta_id tem de ser de uma conta do mesmo usuário (Ana).
  const t = { importacoes: [], lancamentos: [], compromissos: [], contas: [{ id: CONTA, user_id: 'ana' }, { id: CONTA_OUTRO, user_id: 'bruno' }] };
  let n = 0;
  const db = {
    listar: async (tab) => t[tab].map((x) => ({ ...x })),
    inserir: async (tab, l) => {
      const ls = [].concat(l).map((x) => ({ id: 'id' + ++n, user_id: 'ana', ...x }));
      if (ls.some((x) => x.conta_id && !t.contas.some((k) => k.id === x.conta_id && k.user_id === x.user_id))) throw new Error('conta_id não pertence ao usuário');
      t[tab].push(...ls); return ls;
    },
    apagar: async (tab, id) => { t[tab] = t[tab].filter((x) => x.id !== id); },
  };
  const ex = lerExtratoBradesco(nov);
  await assert.rejects(gravarExtrato(db, ex, registrosExtrato(planoExtrato(ex, dados()), [], CONTA_OUTRO), 'c'.repeat(64)), /não pertence/);
  assert.equal(t.importacoes.length + t.lancamentos.length, 0);
  await gravarExtrato(db, ex, registrosExtrato(planoExtrato(ex, dados()), [], CONTA), 'c'.repeat(64));
  assert.ok(t.lancamentos.length > 0 && t.lancamentos.every((l) => l.conta_id === CONTA));
});
