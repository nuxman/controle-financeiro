import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../js/calc.js';

const base = () => ({
  contas: [{ tipo: 'corrente', saldo: 1000 }, { tipo: 'reserva', saldo: 12000 }],
  receitas: [{ valor: 15000, recorrente: true }, { valor: 5000, recorrente: false, mes: '2026-12-01' }],
  compromissos: [{ valor: 2000, recorrente: true }, { valor: 18000, recorrente: false, mes: '2026-12-01' }],
  parcelas: [{ valor_parcela: 500, primeiro_mes: '2026-12-01', quantidade: 3 }],
  lancamentos: [{ data: '2026-12-02', valor: 100 }, { data: '2026-12-10', valor: 50 }, { data: '2026-11-30', valor: 999 }],
  config: { meta_poupanca: 1000, gasto_variavel_previsto: 4000 },
});

test('meses', () => {
  assert.equal(c.addMeses('2026-11', 2), '2027-01');
  assert.equal(c.addMeses('2027-01', -1), '2026-12');
  assert.equal(c.difMeses('2026-11', '2027-02'), 3);
  assert.equal(c.diasNoMes('2027-02'), 28);
  assert.equal(c.diasNoMes('2028-02'), 29);
});

test('parcela só nos meses certos', () => {
  const p = { valor_parcela: 100, primeiro_mes: '2026-12-01', quantidade: 3 };
  assert.deepEqual(['2026-11', '2026-12', '2027-01', '2027-02', '2027-03'].map((m) => c.parcelaNoMes(p, m)), [0, 100, 100, 100, 0]);
});

test('recorrente com início e fim', () => {
  const r = { valor: 10, recorrente: true, inicio: '2027-01-01', fim: '2027-03-01' };
  assert.equal(c.ativoNoMes(r, '2026-12'), false);
  assert.equal(c.ativoNoMes(r, '2027-03'), true);
  assert.equal(c.ativoNoMes(r, '2027-04'), false);
});

test('resumo do mês e limite diário', () => {
  const r = c.resumoMes(base(), '2026-12-10');
  // dez: 20000 - 20000 - 500 - 1000 - 150 = -1650
  assert.equal(r.renda, 20000);
  assert.equal(r.gastos, 150);
  assert.equal(r.saldoFimMes, -1650);
  assert.equal(r.disponivel, -1650);
  assert.equal(r.limiteDia, 0);
  assert.equal(r.diasRestantes, 22);
});

test('limite diário positivo desconta gasto de hoje', () => {
  const d = base(); d.compromissos = [];
  const r = c.resumoMes(d, '2026-12-10'); // dez livre = 20000-500-1000-150 = 18350; meses seguintes positivos
  assert.equal(r.disponivel, 18350);
  assert.equal(r.limiteDia, Math.round((18350 + 50) / 22 * 100) / 100);
  assert.equal(r.restanteHoje, Math.round((r.limiteDia - 50) * 100) / 100);
});

test('sobra de hoje fica reservada para buraco futuro', () => {
  const d = base();
  d.compromissos = [{ valor: 25000, recorrente: false, mes: '2027-01-01' }];
  d.config = { meta_poupanca: 0, gasto_variavel_previsto: 0, saldo_inicial: 3000, mes_inicio: '2026-12-01' };
  d.lancamentos = [];
  const r = c.resumoMes(d, '2026-12-10');
  // dez: 3000 + 20000 - 500 = 22500 ; jan: 22500 + 15000 - 500 - 25000 = 12000
  assert.equal(r.saldoFimMes, 22500);
  assert.equal(r.disponivel, 12000);
  assert.equal(r.reservarPara, '2027-01');
});

test('antes do mês de início usa o 1º dia do início', () => {
  const d = base(); d.config = { ...d.config, mes_inicio: '2026-12-01', saldo_inicial: 1000 };
  const r = c.resumoMes(d, '2026-11-26');
  assert.equal(r.mes, '2026-12');
  assert.equal(r.diasRestantes, 31);
});

test('projeção acumula e usa previsto nos meses futuros', () => {
  const p = c.projecao(base(), '2026-12-10', 3);
  assert.equal(p[1].mes, '2027-01');
  assert.equal(p[1].livre, 15000 - 2000 - 500 - 1000 - 4000);
  assert.equal(p[1].acumulado, Math.round((p[0].livre + p[1].livre) * 100) / 100);
  assert.equal(p[2].parcelas, 500);
});

test('simulação de compra parcelada', () => {
  const s = c.simular(base(), { valor: 3000, parcelas: 3, primeiroMes: '2027-01' }, '2026-12-10');
  assert.equal(s.valorParcela, 1000);
  const jan = s.linhas.find((l) => l.mes === '2027-01');
  assert.equal(jan.parcelaCompra, 1000);
  assert.equal(jan.acumDepois, Math.round((jan.acumAntes - 1000) * 100) / 100);
  const ult = s.linhas[s.linhas.length - 1];
  assert.equal(ult.acumDepois, Math.round((ult.acumAntes - 3000) * 100) / 100);
  assert.ok(s.jaNegativos.length >= 1); // dez já negativo antes da compra
  assert.ok(s.mesesParaJuntar >= 1);
});

test('indicadores', () => {
  const i = c.indicadores(base(), '2027-01-05');
  const byId = Object.fromEntries(i.lista.map((x) => [x.id, x]));
  // Média de fev, mar e abr/27: a parcela (dez a fev) só aparece em fev → 500/3.
  assert.deepEqual(i.meses, ['2027-02', '2027-03', '2027-04']);
  assert.equal(byId.reserva.valor, 12000 / (2000 + 166.67 + 4000));
  assert.equal(byId.reserva.status, 'ruim'); // 1,9 mês < 3
  assert.equal(byId.parcelas.valor, 166.67 / 15000);
  assert.equal(byId.poupanca.valor, (15000 - 2000 - 166.67 - 4000) / 15000);
  assert.ok(['ok', 'atencao', 'ruim'].includes(i.geral));
});

test('parse rápido', () => {
  assert.deepEqual(c.parseRapido('45,90 mercado pix'), { valor: 45.9, descricao: 'mercado', categoria: 'Mercado', meio: 'pix', parcelas: 1 });
  const t = c.parseRapido('600 tênis loja em 3x');
  assert.equal(t.parcelas, 3); assert.equal(t.meio, 'credito'); assert.equal(t.categoria, 'Compras');
  assert.equal(c.parseRapido('120 uber cartão').meio, 'credito');
  assert.equal(c.parseRapido('80 mercadolivre').categoria, 'Compras');
  assert.ok(c.parseRapido('mercado').erro);
  assert.ok(c.parseRapido('45').erro);
  assert.ok(c.parseRapido('0 nada').erro);
  assert.equal(c.parseRapido('30 <img src=x onerror=alert(1)>').descricao.includes('<img'), true); // texto é guardado como texto; a UI nunca usa innerHTML
});

test('moeda estrangeira: saldo = quantidade × cotação; API validada', () => {
  assert.equal(c.saldoEmReais(0.01234567, 500000), 6172.84);
  assert.equal(c.saldoEmReais(100, 5.4321), 543.21);
  assert.deepEqual(c.cotacoesDaApi({ USDBRL: { bid: '5.43' }, BTCBRL: { bid: '512345.6' } }), { USD: 5.43, BTC: 512345.6 });
  assert.deepEqual(c.cotacoesDaApi({ USDBRL: { bid: 'x' }, BTCBRL: { bid: '-1' } }), {});
  assert.deepEqual(c.cotacoesDaApi(null), {});
});

test('categorizar: lanchonete é restaurante/lanche', () => {
  assert.equal(c.categorizar('LANCHONETE EXEMPLO'), 'Restaurantes e lanches');
  assert.equal(c.categorizar('lanche'), 'Restaurantes e lanches');
});

// ---------- 1.10.0 ----------
test('saldo esperado: saldo informado − saídas com esta conta depois da data do saldo', () => {
  const conta = { id: 'k1', saldo: 1000, atualizado_em: '2026-12-01' };
  const lanc = [
    { conta_id: 'k1', data: '2026-12-01', valor: 50 },  // no dia do saldo: já estava no saldo informado
    { conta_id: 'k1', data: '2026-12-02', valor: 100 },
    { conta_id: 'k1', data: '2026-12-03', valor: 25.5 },
    { conta_id: 'k2', data: '2026-12-03', valor: 999 }, // outra conta
    { conta_id: null, data: '2026-12-03', valor: 999 },
  ];
  assert.deepEqual(c.saldoEsperado(conta, lanc), { saidas: 125.5, esperado: 874.5, desde: '2026-12-01' });
});

test('compromissos por pessoa: subtotal, recorrente com fim, pontual do mês à parte, outro mês fora', () => {
  const comps = [
    { id: 1, pessoa: 'Ana', valor: 100, recorrente: true },
    { id: 2, pessoa: 'Ana', valor: 50.5, recorrente: true, inicio: '2026-01-01', fim: '2027-05-01' },
    { id: 3, pessoa: 'Bruno', valor: 200, recorrente: true },
    { id: 4, valor: 30, recorrente: true },
    { id: 5, pessoa: 'Bruno', valor: 80, recorrente: true, fim: '2026-11-01' },   // terminou
    { id: 6, pessoa: 'Ana', valor: 70, recorrente: true, inicio: '2027-01-01' }, // ainda não começou
    { id: 7, valor: 900, recorrente: false, mes: '2026-12-01' },                 // pontual deste mês
    { id: 8, pessoa: 'Ana', valor: 400, recorrente: false, mes: '2027-01-01' },  // pontual de outro mês
  ];
  const t = c.totaisCompromissos(comps, '2026-12');
  assert.deepEqual(t.grupos.map((g) => [g.pessoa, g.subtotal, g.itens.map((x) => x.id)]), [['Ana', 150.5, [1, 2]], ['Bruno', 200, [3]], [c.SEM_PESSOA, 30, [4]]]);
  assert.equal(t.recorrente, 380.5);
  assert.deepEqual(t.pontuais, { itens: [comps[6]], total: 900 });
  assert.deepEqual(t.outros.map((x) => x.id), [5, 6, 8]);
  assert.equal(c.totaisCompromissos(comps, '2027-06').grupos[0].subtotal, 170); // Ana em jun/27: 100 + 70 (o que ia até mai/27 saiu)
});

test('progresso da parcela: futura, no mês, última, sem total, terminada', () => {
  // 6x, gravada com 5 faltando a partir de nov (a 2ª em nov).
  const p = { valor_parcela: 416.66, primeiro_mes: '2026-11-01', quantidade: 5, total_parcelas: 6 };
  assert.deepEqual(c.progressoParcela(p, '2026-12'), { numero: 3, total: 6, proximoMes: '2026-12', faltam: 4, restante: 1666.64, ultimoMes: '2027-03', ultima: false });
  assert.deepEqual(c.progressoParcela(p, '2026-10'), { numero: 2, total: 6, proximoMes: '2026-11', faltam: 5, restante: 2083.3, ultimoMes: '2027-03', ultima: false }); // futura
  assert.equal(c.progressoParcela(p, '2027-03').numero, 6);
  assert.equal(c.progressoParcela(p, '2027-03').ultima, true);
  assert.equal(c.progressoParcela(p, '2027-04'), null); // terminou
  const sem = c.progressoParcela({ ...p, total_parcelas: null }, '2026-12');
  assert.equal(sem.numero, null);
  assert.equal(sem.total, null);
  assert.equal(sem.faltam, 4);
});

test('totais das parcelas: próximo mês, restante, terminam em 3 meses e alívio por mês', () => {
  const ps = [
    { cartao: 'Cartão 0000', pessoa: 'Ana', valor_parcela: 100, primeiro_mes: '2026-12-01', quantidade: 1 },  // última em dez
    { cartao: 'Cartão 0000', pessoa: 'Bruno', valor_parcela: 50, primeiro_mes: '2026-11-01', quantidade: 3 }, // última em jan
    { cartao: 'Nubank', pessoa: 'Ana', valor_parcela: 200, primeiro_mes: '2027-01-01', quantidade: 10 },       // começa em jan
    { cartao: 'Nubank', valor_parcela: 999, primeiro_mes: '2026-01-01', quantidade: 2 },                       // já terminou
  ];
  const t = c.totaisParcelas(ps, '2026-12');
  assert.deepEqual(t.geral, { proximoMes: 250, restante: 2200, terminam: 2 });
  assert.deepEqual(t.porCartao['Cartão 0000'], { proximoMes: 50, restante: 200, terminam: 2 });
  assert.deepEqual(t.porCartao.Nubank, { proximoMes: 200, restante: 2000, terminam: 0 });
  assert.deepEqual(t.porPessoa.Ana, { proximoMes: 200, restante: 2100, terminam: 1 });
  assert.equal(t.porPessoa[c.SEM_PESSOA], undefined); // a terminada sem pessoa não entra
  assert.deepEqual(t.alivio, [{ mes: '2027-01', valor: 100 }, { mes: '2027-02', valor: 50 }]);
});

// ---------------- Descontos em folha (dados fictícios) ----------------
const EMP = { id: 'e1', descricao: 'Empréstimo Banco Exemplo', valor_parcela: 450, parcela_atual: 26, total_parcelas: 48, mes_referencia: '2026-12-01' };

test('desconto em folha: progresso no mês, no futuro e terminado', () => {
  assert.deepEqual(c.progressoDesconto(EMP, '2026-12'), { numero: 26, total: 48, faltam: 23, restante: 10350, ultimoMes: '2028-10', sobeEm: '2028-11' });
  assert.deepEqual(c.progressoDesconto(EMP, '2027-06'), { numero: 32, total: 48, faltam: 17, restante: 7650, ultimoMes: '2028-10', sobeEm: '2028-11' });
  assert.equal(c.progressoDesconto(EMP, '2028-10').faltam, 1);
  assert.equal(c.progressoDesconto(EMP, '2028-11'), null);
});

test('desconto em folha: a renda sobe só no mês seguinte à última parcela; gastos, fixos e parcelas não mudam', () => {
  assert.equal(c.aumentoDescontos([EMP], '2028-10'), 0);
  assert.equal(c.aumentoDescontos([EMP], '2028-11'), 450);
  assert.equal(c.aumentoDescontos(null, '2028-11'), 0);
  const base = { contas: [], receitas: [{ descricao: 'Salário', valor: 5000, recorrente: true }], compromissos: [{ descricao: 'Luz', valor: 200, recorrente: true }],
    parcelas: [{ valor_parcela: 100, primeiro_mes: '2028-09-01', quantidade: 6 }], lancamentos: [], config: { gasto_variavel_previsto: 1000, mes_inicio: '2028-09-01' } };
  const sem = c.projecao(base, '2028-09-10', 4), com = c.projecao({ ...base, descontos_folha: [EMP] }, '2028-09-10', 4);
  assert.deepEqual(com.map((l) => l.renda), [5000, 5000, 5450, 5450]);
  for (const k of ['fixos', 'parcelas', 'variavel', 'meta']) assert.deepEqual(com.map((l) => l[k]), sem.map((l) => l[k]), k);
  assert.equal(Math.round((com[3].acumulado - sem[3].acumulado) * 100) / 100, 900);
});

test('tabela Price: parcela, saldo, prazo e taxa descoberta pelo saldo', () => {
  assert.equal(Math.round(c.parcelaPrice(10000, 0.01, 12) * 100) / 100, 888.49);
  assert.ok(Math.abs(c.saldoPrice(888.4878867834161, 0.01, 12) - 10000) < 1e-6);
  assert.equal(c.prazoPrice(10000, 888.49, 0.01), 12);
  assert.equal(c.prazoPrice(10000, 50, 0.01), null); // parcela não cobre os juros
  assert.ok(Math.abs(c.taxaPrice(c.saldoPrice(500, 0.015, 20), 500, 20) - 0.015) < 1e-9);
  assert.equal(c.taxaPrice(10000, 500, 20), null); // saldo = soma das parcelas: sem juros positivos
});

test('simulador: reduzir prazo, reduzir parcela, quitação, X maior que o saldo, sem taxa nem saldo', () => {
  const op = { extra: 2000, taxa: 2, cdb: 1 };
  const p = c.simularAmortizacao(EMP, { ...op, modo: 'prazo' }, '2026-12');
  assert.deepEqual([p.n, p.saldoHoje, p.quitar.economia], [22, 7946.12, 1953.88]);
  assert.deepEqual([p.novoN, p.evitadas, p.novoTotal, p.terminaEm, p.sobeEm, p.economia], [16, 6, 42, '2028-04', '2028-05', 700]);
  assert.equal(p.economia, Math.round((6 * 450 - 2000) * 100) / 100);
  assert.deepEqual(p.comparacao, { taxa: 0.01, meses: 22, rendimento: 489.43, juros: 700, diferenca: 210.57 });
  const q = c.simularAmortizacao(EMP, { ...op, modo: 'parcela' }, '2026-12');
  assert.deepEqual([q.novaParcela, q.aumentoJa, q.aumentoJaEm, q.terminaEm, q.sobeEm, q.economia], [336.74, 113.26, '2027-01', '2028-10', '2028-11', 491.72]);
  const t = c.simularAmortizacao(EMP, { extra: 20000, taxa: 2 }, '2026-12');
  assert.deepEqual([t.modo, t.sobra, t.economia, t.sobeEm], ['quitar', 12053.88, 1953.88, '2027-01']);
  assert.match(c.simularAmortizacao(EMP, { extra: 2000 }, '2026-12').erro, /taxa mensal ou o saldo/);
  // Taxa descoberta pelo saldo (informado em dez/26, já sem a parcela de dez): mesma resposta da taxa de 2%.
  const s = c.simularAmortizacao(EMP, { extra: 2000, modo: 'prazo', saldo: 7946.12, saldoEm: '2026-12-15' }, '2026-12');
  assert.equal(s.origemTaxa, 'calculada');
  assert.ok(Math.abs(s.taxa - 0.02) < 1e-5);
  assert.equal(s.novoN, 16);
  assert.match(c.simularAmortizacao(EMP, { extra: 2000, taxa: 2 }, '2028-11').erro, /terminou/);
});

// ---------- 1.12.0: pessoa foco ("O controle é de:") ----------
test('pessoa foco: só conta item sem pessoa ou do foco; sem foco, tudo igual', () => {
  const d = base();
  d.receitas.push({ valor: 3000, recorrente: true, pessoa: 'Bia' });
  d.compromissos.push({ valor: 700, recorrente: true, pessoa: ' bia ' }, { valor: 300, recorrente: true, pessoa: 'Ana' });
  d.parcelas.push({ valor_parcela: 200, primeiro_mes: '2026-12-01', quantidade: 2, pessoa: 'Bia' });
  d.lancamentos.push({ data: '2026-12-10', valor: 80, pessoa: 'Bia' }, { data: '2026-12-10', valor: 20, pessoa: 'ana' });
  const hoje = '2026-12-10';
  const semFoco = c.resumoMes(d, hoje);
  assert.equal(semFoco.renda, 23000);
  assert.equal(semFoco.gastos, 250);
  const foco = { ...d, config: { ...d.config, pessoa_foco: 'Ana' } };
  const r = c.resumoMes(foco, hoje);
  // Igual à base, mais só os itens da Ana (caixa e espaços não importam).
  const soAna = { ...base(), compromissos: [...base().compromissos, { valor: 300, recorrente: true }], lancamentos: [...base().lancamentos, { data: '2026-12-10', valor: 20 }] };
  assert.deepEqual(r, c.resumoMes(soAna, hoje));
  assert.equal(r.gastosHoje, 70);  // 50 + 20 da Ana; os 80 da Bia ficam fora do "pode gastar hoje"
  assert.deepEqual(c.projecao(foco, hoje), c.projecao(soAna, hoje));
  assert.deepEqual(c.indicadores(foco, hoje), c.indicadores(soAna, hoje));
  // Fora do controle no mês: contas fixas + parcelas da Bia (lançamentos e receitas não entram no aviso).
  // " bia " e "Bia" são a mesma pessoa: uma linha só, com o nome como apareceu primeiro.
  assert.deepEqual(c.foraDoFoco(foco, '2026-12'), [{ pessoa: 'bia', valor: 900 }]);
  assert.deepEqual(c.foraDoFoco(foco, '2027-02'), [{ pessoa: 'bia', valor: 700 }]); // parcela da Bia já terminou
  assert.deepEqual(c.foraDoFoco(d, '2026-12'), []);
  assert.equal(c.noFoco(d), d); // sem foco: os mesmos dados, sem cópia
});
