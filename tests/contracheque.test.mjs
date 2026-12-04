import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linhasDeTexto, textoDe, detectarTipo } from '../js/import/texto.js';
import { lerContracheque, analisar, classificar, planoContracheque, rendaAntesDepois, DESC_SALARIO } from '../js/import/contracheque.js';

const txt = readFileSync(new URL('./fixtures/contracheque-tjro-ficticio.txt', import.meta.url), 'utf8');
const linhas = linhasDeTexto(txt);
const cc = lerContracheque(linhas);

test('contracheque: detecta, lê totais e confere', () => {
  assert.equal(detectarTipo(textoDe(linhas)), 'contracheque');
  assert.deepEqual(cc.erros, []);
  assert.equal(cc.competencia, '2026-11');
  assert.deepEqual(cc.totais, { bruto: 17395, descontos: 7191, liquido: 10204 });
  assert.deepEqual(cc.margem, { base: 10140, disponivel: 1642, emprestimos: 1300 });
  assert.equal(cc.rubricas.length, 20);
  assert.equal(cc.rubricas.filter((r) => r.lado === 'remuneracao').length, 10);
  assert.ok(cc.conferencia.ok);
});

test('contracheque: coluna decide remuneração/desconto, não o nome', () => {
  const r = (d) => cc.rubricas.find((x) => x.descricao === d);
  assert.equal(r('AUXILIO SAÚDE INDENIZADO').lado, 'remuneracao');
  assert.equal(r('DEV. AUXILIO TRANSPORTE').lado, 'desconto');
  assert.equal(r('IRRF').pct, 27.5);
  // Mover o valor da coluna de descontos para a de remunerações muda o lado.
  const mexido = txt.replace(/(SINDICATO MENSAL.*1\.0) {40}/, '$1');
  const s = lerContracheque(linhasDeTexto(mexido)).rubricas.find((x) => x.descricao === 'SINDICATO MENSAL');
  assert.equal(s.lado, 'remuneracao');
});

test('contracheque: nunca guarda dados pessoais e descarta o que vem depois de Dependentes I.R.', () => {
  const j = JSON.stringify(cc);
  for (const s of ['FULANO', '000.000.000-00', '0000000-0', '00000000000', 'AGENCIA', '00000-0', 'Matrícula', '13.000,00']) assert.ok(!j.includes(s), s);
  const comPag2 = lerContracheque(linhasDeTexto(txt + '\nMEMORIA DE CALCULO\n  EMPRESTIMO X     1 /2       999,99\n'));
  assert.equal(comPag2.rubricas.length, 20);
});

test('contracheque: bloqueia quando os totais não batem', () => {
  const r = lerContracheque(linhasDeTexto(txt.replace('R$ 10.204,00', 'R$ 10.304,00')));
  assert.equal(r.conferencia.ok, false);
  assert.equal(r.conferencia.difLiquido, -100);
  assert.ok(r.erros.length);
});

test('classificar: pontual, consignado, recorrente', () => {
  for (const d of ['DIF. VENCIMENTO', 'DEV. X', 'ATUALIZAÇÃO MONETÁRIA', 'RESTITUIÇÃO IR', 'EXERCÍCIO ANTERIOR', 'GRATIFICAÇÃO NATALINA', '13º SALÁRIO', 'ADIANTAMENTO 13 SALARIO', 'FÉRIAS', 'ADICIONAL 1/3 FÉRIAS', 'ABONO PERMANÊNCIA'])
    assert.equal(classificar(d, { n: 1, m: 1 }), 'pontual', d);
  assert.equal(classificar('EMPRESTIMO - BANCO X', { n: 25, m: 48 }), 'consignado');
  assert.equal(classificar('CONSIGNADO CARTÃO', { n: 1, m: 96 }), 'consignado');
  for (const d of ['VENCIMENTO EFETIVO', 'IRRF', 'UNIMED MENSALIDADE', 'ADICIONAL DE QUALIFICAÇÃO (500 H)']) assert.equal(classificar(d, { n: 1, m: 1 }), 'recorrente', d);
});

test('análise: líquido recorrente, IR estimado, consignados e plano', () => {
  const a = analisar(cc);
  // Pontuais: rem 5 + 900 + 150 = 1055; desc 150 + 1 + 40 = 191. IR = (1055 − 150 de IPERON) × 27,5% = 248,88.
  assert.equal(a.somaRemPont, 1055);
  assert.equal(a.somaDesPont, 191);
  assert.equal(a.irEstimado, 248.88);
  assert.equal(a.liquidoRecorrente, 9588.88);
  assert.deepEqual(a.consignados.map((c) => [c.valor, c.faltam, c.ultimoMes]), [[500, 23, '2028-10'], [800, 21, '2028-08']]);
  assert.deepEqual(a.plano, { mensalidade: 1200, coparticipacao: 100, auxilio: 1000, liquido: 300 });
  assert.deepEqual(a.extras, []);
});

test('plano: salário a partir do mês seguinte; consignados viram descontos_folha (nunca receita/compromisso)', () => {
  const a = analisar(cc);
  const d = { receitas: [{ id: 'r1', descricao: DESC_SALARIO, valor: 9000, recorrente: true, inicio: '2026-01-01', fim: null }], descontos_folha: [] };
  const p = planoContracheque(cc, a, d);
  assert.deepEqual(p[0].encerrar, { id: 'r1', campos: { fim: '2026-11-01' } });
  assert.deepEqual(p[0].criar, { descricao: DESC_SALARIO, valor: 9588.88, recorrente: true, inicio: '2026-12-01', fim: null });
  const consig = p.slice(1);
  assert.ok(consig.every((i) => i.tabela === 'descontos_folha'));
  assert.deepEqual(consig.map((i) => [i.criar.valor_parcela, i.criar.parcela_atual, i.criar.total_parcelas, i.criar.mes_referencia]), [[500, 25, 48, '2026-11-01'], [800, 27, 48, '2026-11-01']]);
  assert.ok(p.every((i) => !('compromisso' in i) && !/consignado/i.test(i.criar?.descricao || '')));
  // Renda de dez/2026 não muda com os descontos (eles só somam depois da última parcela).
  assert.equal(rendaAntesDepois(d.receitas, p, '2026-12', d.descontos_folha).depois, 9588.88);
  assert.equal(rendaAntesDepois(d.receitas, p, '2028-11', d.descontos_folha).depois, 10888.88);
});

test('plano: reimportar atualiza o desconto, contracheque antigo não regride, receita antiga "Fim de consignado" só é sugerida', () => {
  const a = analisar(cc);
  const criados = planoContracheque(cc, a, { receitas: [], descontos_folha: [] }).filter((i) => i.tabela).map((i, k) => ({ id: 'd' + k, ...i.criar }));
  // Mesmo mês já gravado: nada a fazer.
  assert.equal(planoContracheque(cc, a, { receitas: [], descontos_folha: criados }).filter((i) => i.tabela).length, 0);
  // Gravado com mês anterior: atualiza parcela_atual e mes_referencia.
  const antigos = criados.map((x) => ({ ...x, parcela_atual: x.parcela_atual - 1, mes_referencia: '2026-10-01' }));
  const up = planoContracheque(cc, a, { receitas: [], descontos_folha: antigos }).filter((i) => i.tabela);
  assert.deepEqual(up.map((i) => i.atualizar), [{ id: 'd0', campos: { parcela_atual: 25, mes_referencia: '2026-11-01' } }, { id: 'd1', campos: { parcela_atual: 27, mes_referencia: '2026-11-01' } }]);
  // Gravado com mês posterior: não volta.
  const novos = criados.map((x) => ({ ...x, parcela_atual: x.parcela_atual + 1, mes_referencia: '2026-12-01' }));
  assert.equal(planoContracheque(cc, a, { receitas: [], descontos_folha: novos }).filter((i) => i.tabela).length, 0);
  // Receitas antigas: item de remoção DESMARCADO.
  const velha = { id: 'v1', descricao: 'Fim de consignado R$ 500,00 (10/2028)', valor: 500, recorrente: true, inicio: '2028-11-01', fim: null };
  const p = planoContracheque(cc, a, { receitas: [velha], descontos_folha: criados });
  const f = p.find((i) => i.id.startsWith('fimAntigo'));
  assert.deepEqual([f.marcado, f.apagar], [false, { id: 'v1' }]);
  // Mantida, a renda de nov/28 soma em dobro; marcada, o "depois" mostra a correção.
  assert.equal(rendaAntesDepois([velha], p, '2028-11', criados).antes, 1800);
  f.marcado = true;
  assert.equal(rendaAntesDepois([velha], p, '2028-11', criados).depois, 10888.88);
  // Sem a 009 (descontos_folha null): nenhum item de desconto e nada apagado.
  assert.ok(planoContracheque(cc, a, { receitas: [velha], descontos_folha: null }).every((i) => !i.tabela && !i.apagar));
});

test('13º e férias viram receita pontual com IR estimado', () => {
  const extra = txt.replace('  UNIMED MENSALIDADE', '  GRATIFICAÇÃO NATALINA                                                            1 /1                                         1.000,00\n\n  UNIMED MENSALIDADE')
    .replace(/(IRRF .*)2\.900,00/, '$13.175,00') // o IR do 13º (275) entra no IRRF do mês
    .replace('R$ 17.395,00', 'R$ 18.395,00').replace('R$ 7.191,00', 'R$ 7.466,00').replace('R$ 10.204,00', 'R$ 10.929,00');
  const c = lerContracheque(linhasDeTexto(extra));
  assert.deepEqual(c.erros, []);
  const a = analisar(c);
  assert.deepEqual(a.extras.map((e) => [e.descricao, e.liquidoEstimado, e.mes]), [['GRATIFICAÇÃO NATALINA', 725, '2026-11']]);
  assert.equal(a.liquidoRecorrente, 9588.88); // o 13º sai do recorrente com o IR dele
});

// ---------------- Folhas extras (DEA): fim dos dados no bloco de totais ----------------
const dea = (n) => readFileSync(new URL(`./fixtures/contracheque-dea-${n}-ficticio.txt`, import.meta.url), 'utf8');

test('folha DEA de férias: lê sem "Dependentes I.R." e ignora a memória de cálculo', () => {
  const c = lerContracheque(linhasDeTexto(dea('ferias')));
  assert.deepEqual(c.erros, []);
  assert.equal(c.folha, 'Diferenças de Férias e Abono Pecuniário - DEA');
  assert.equal(c.normal, false);
  assert.equal(c.credito, null);
  assert.deepEqual(c.totais, { bruto: 1100, descontos: 0, liquido: 1100 });
  assert.deepEqual(c.rubricas.map((r) => [r.descricao, r.lado, r.valor]), [['DEA - ABONO PECUNIARIO', 'remuneracao', 1000], ['DEA. - ATUALIZAÇÃO MONETÁRIA - ISENTA IRRF', 'remuneracao', 100]]);
  const j = JSON.stringify(c);
  for (const s of ['BELTRANO', 'CICLANA', '111.111.111-11', '99999-9', '777,77', '9.999,99', 'PLANO SAUDE']) assert.ok(!j.includes(s), s);
  // Sem Data Crédito: receita pontual no mês seguinte à competência (estimado); nunca mexe no salário.
  const a = analisar(c);
  assert.equal(a.creditoEstimado, true);
  const salario = { id: 'r1', descricao: DESC_SALARIO, valor: 9000, recorrente: true, inicio: '2026-01-01', fim: null };
  const p = planoContracheque(c, a, { receitas: [salario] });
  assert.deepEqual(p, [{ id: 'folha', marcado: true, criar: { descricao: 'Diferenças de Férias e Abono Pecuniário - DEA 11/2026', valor: 1100, recorrente: false, mes: '2026-12-01' } }]);
});

test('folha DEA do auxílio-saúde: com Data Crédito, desconto e memória depois dos totais', () => {
  const c = lerContracheque(linhasDeTexto(dea('auxilio')));
  assert.deepEqual(c.erros, []);
  assert.equal(c.folha, 'Auxílio-Saúde - 4º Ciclo - DEA');
  assert.equal(c.credito, '2026-12-15');
  assert.deepEqual(c.totais, { bruto: 3000, descontos: 250, liquido: 2750 });
  assert.equal(c.rubricas.find((r) => /^DEV/.test(r.descricao)).lado, 'desconto');
  for (const s of ['FULANINHO', '222.222.222-22', 'PLANO EXEMPLO']) assert.ok(!JSON.stringify(c).includes(s), s);
  const a = analisar(c);
  assert.equal(a.creditoEstimado, false);
  assert.deepEqual(planoContracheque(c, a, { receitas: [] }).map((i) => [i.id, i.criar.valor, i.criar.mes, i.criar.recorrente]), [['folha', 2750, '2026-12-01', false]]);
});

test('folha DEA: conferência quebrada vira erro', () => {
  const r = lerContracheque(linhasDeTexto(dea('auxilio').replace('R$ 3.000,00', 'R$ 3.100,00')));
  assert.equal(r.conferencia.ok, false);
  assert.ok(r.erros.some((e) => /não batem/.test(e)));
  const semFim = lerContracheque(linhasDeTexto(dea('ferias').replace('Valor Líquido:', 'Outro:')));
  assert.ok(semFim.erros.some((e) => /Valor Líquido/.test(e)));
});
