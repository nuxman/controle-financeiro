// Cálculos puros do Controle Financeiro. Sem acesso a rede nem ao DOM: testável com `node --test`.
// Meses são strings 'AAAA-MM'. Datas do banco são 'AAAA-MM-DD'.

export const CATEGORIAS = [
  'Mercado', 'Combustível e transporte', 'Restaurantes e lanches', 'Saúde e farmácia',
  'Casa e contas', 'Assinaturas', 'Educação', 'Pets', 'Compras', 'Lazer', 'Academia e estética',
  'Viagem', 'Família', 'Outros',
];

const PALAVRAS = [
  ['Compras', /mercado\s?livre|shein|amazon|magalu|shopee/i],
  ['Mercado', /mercad|supermerc|feira|hortifruti|padaria|açougue|acougue|assai|atacad/i],
  ['Combustível e transporte', /combust|gasolina|posto|uber|99|taxi|táxi|estaciona|park|onibus|ônibus|pedágio|pedagio/i],
  ['Restaurantes e lanches', /restaur|lanch|almoço|almoco|jantar|pizza|burger|hamb|ifood|delivery|café|cafe|bar\b|pub|churras|sorvete|açaí|acai/i],
  ['Saúde e farmácia', /farm|drog|remédio|remedio|médic|medic|consulta|dentist|exame|hospital|ótica|otica/i],
  ['Casa e contas', /luz|energia|água|agua|internet|aluguel|condom|gás|gas\b|telefone|celular|claro|vivo|tim\b|lavanderia/i],
  ['Assinaturas', /netflix|spotify|disney|globoplay|youtube|prime|hbo|max\b|apple|icloud|chatgpt|claude|xbox|assinatura/i],
  ['Educação', /escola|colégio|colegio|curso|livro|faculdade|mensalidade/i],
  ['Pets', /pet|ração|racao|veterin/i],
  ['Academia e estética', /academia|estética|estetica|salão|salao|barbear|cabelo|spa\b/i],
  ['Lazer', /cinema|show|ingresso|passeio|jogo|lazer|multiplex/i],
  ['Viagem', /hotel|passagem|viagem|aéreo|aereo|decolar|airbnb/i],
  ['Compras', /roupa|loja|shopping|presente|mercadolivre|mercado livre|shein|amazon|eletr/i],
];

export function categorizar(texto) {
  for (const [cat, re] of PALAVRAS) if (re.test(texto)) return cat;
  return 'Outros';
}

// ---------------- Datas e meses ----------------
export const mesDe = (data) => String(data).slice(0, 7);
export const hojeISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function addMeses(mes, n) {
  let [a, m] = mes.split('-').map(Number);
  const t = a * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}
export function difMeses(de, ate) {
  const [a1, m1] = de.split('-').map(Number);
  const [a2, m2] = ate.split('-').map(Number);
  return (a2 - a1) * 12 + (m2 - m1);
}
export function diasNoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).getUTCDate();
}

// ---------------- Somas por mês ----------------
const num = (v) => Number(v) || 0;
const soma = (lista, f) => lista.reduce((s, x) => s + f(x), 0);
const r2 = (v) => Math.round(v * 100) / 100;

export function ativoNoMes(item, mes) {
  if (item.recorrente) {
    if (item.inicio && mes < mesDe(item.inicio)) return false;
    if (item.fim && mes > mesDe(item.fim)) return false;
    return true;
  }
  return !!item.mes && mesDe(item.mes) === mes;
}

export const receitasMes = (receitas, mes) => r2(soma(receitas.filter((r) => ativoNoMes(r, mes)), (r) => num(r.valor)));
export const compromissosMes = (comps, mes) => r2(soma(comps.filter((c) => ativoNoMes(c, mes)), (c) => num(c.valor)));

export function parcelaNoMes(p, mes) {
  const i = difMeses(mesDe(p.primeiro_mes), mes);
  return i >= 0 && i < num(p.quantidade) ? num(p.valor_parcela) : 0;
}
export const parcelasMes = (parcelas, mes) => r2(soma(parcelas, (p) => parcelaNoMes(p, mes)));
export const gastosMes = (lancs, mes) => r2(soma(lancs.filter((l) => mesDe(l.data) === mes), (l) => num(l.valor)));

// ---------------- Pessoa foco ("O controle é de:") ----------------
// Com config.pessoa_foco, só conta item sem pessoa ou da pessoa foco (sem diferença de caixa e espaços).
// Vale para receitas, compromissos, parcelas e lançamentos. Sem pessoa_foco, nada muda.
const chavePessoa = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
export const pessoaFoco = (d) => chavePessoa(d.config?.pessoa_foco) || null;
export const ehDoFoco = (d, x) => { const f = pessoaFoco(d); return !f || !chavePessoa(x.pessoa) || chavePessoa(x.pessoa) === f; };
export function noFoco(d) {
  if (!pessoaFoco(d)) return d;
  const ok = (x) => ehDoFoco(d, x);
  return { ...d, receitas: d.receitas.filter(ok), compromissos: d.compromissos.filter(ok), parcelas: d.parcelas.filter(ok), lancamentos: d.lancamentos.filter(ok) };
}
// O que fica fora do controle no mês M, por pessoa: contas fixas e pontuais do mês mais as parcelas do mês.
export function foraDoFoco(d, mes) {
  if (!pessoaFoco(d)) return [];
  const por = new Map(); // chave sem caixa/espaços → { pessoa (como apareceu primeiro), valor }
  const add = (x, v) => {
    if (!v || ehDoFoco(d, x)) return;
    const k = chavePessoa(x.pessoa);
    const g = por.get(k) || por.set(k, { pessoa: String(x.pessoa).replace(/\s+/g, ' ').trim(), valor: 0 }).get(k);
    g.valor = r2(g.valor + v);
  };
  for (const x of d.compromissos) add(x, ativoNoMes(x, mes) ? num(x.valor) : 0);
  for (const p of d.parcelas) add(p, parcelaNoMes(p, mes));
  return [...por.values()].sort((a, b) => a.pessoa.localeCompare(b.pessoa, 'pt-BR'));
}

// ---------------- Projeção com saldo acumulado ----------------
// O app começa num mês (config.mes_inicio) com um saldo inicial em conta (config.saldo_inicial).
// A partir dele, cada mês soma: receitas − compromissos − parcelas − poupança − gastos.
//   * meses passados e o atual: gastos reais lançados;
//   * meses futuros: gasto variável previsto.
// O "acumulado" é o dinheiro previsto em conta ao fim de cada mês. Se um mês futuro ficar
// negativo, a sobra de hoje precisa ser guardada para cobri-lo: por isso o disponível do mês
// atual é o MENOR acumulado daqui para frente.
// extras: parcelas hipotéticas (simulação), no mesmo formato da tabela parcelas.
// Antes do mês de início, o app se comporta como se fosse o 1º dia do mês de início.
export function hojeEfetivo(d, hoje = hojeISO()) {
  const inicio = d.config?.mes_inicio ? mesDe(d.config.mes_inicio) : null;
  return inicio && inicio > mesDe(hoje) ? inicio + '-01' : hoje;
}

export function projecao(d, hoje = hojeISO(), mesesFuturos = 12, extras = []) {
  d = noFoco(d);
  hoje = hojeEfetivo(d, hoje);
  const atual = mesDe(hoje);
  const inicio = d.config?.mes_inicio ? mesDe(d.config.mes_inicio) : atual;
  const primeiro = inicio < atual ? inicio : atual;
  const meta = num(d.config?.meta_poupanca);
  const previsto = num(d.config?.gasto_variavel_previsto);
  const todas = d.parcelas.concat(extras);
  const total = difMeses(primeiro, atual) + mesesFuturos;
  let acumulado = inicio <= atual ? num(d.config?.saldo_inicial) : 0;
  const linhas = [];
  for (let i = 0; i < total; i++) {
    const mes = addMeses(primeiro, i);
    const renda = r2(receitasMes(d.receitas, mes) + aumentoDescontos(d.descontos_folha, mes));
    const fixos = compromissosMes(d.compromissos, mes);
    const parc = parcelasMes(todas, mes);
    const variavel = mes <= atual ? gastosMes(d.lancamentos, mes) : previsto;
    const livre = r2(renda - fixos - parc - meta - variavel);
    acumulado = r2(acumulado + livre);
    linhas.push({ mes, passado: mes < atual, renda, fixos, parcelas: parc, meta, variavel, livre, acumulado, parcelasRenda: renda > 0 ? parc / renda : null });
  }
  return linhas;
}

// ---------------- Resumo do mês corrente ----------------
// d = {contas, receitas, compromissos, parcelas, lancamentos, config}
export function resumoMes(d, hoje = hojeISO()) {
  d = noFoco(d);
  hoje = hojeEfetivo(d, hoje);
  const mes = mesDe(hoje);
  const proj = projecao(d, hoje, 12);
  const daqui = proj.filter((p) => p.mes >= mes);
  const atual = daqui[0];
  const pior = daqui.reduce((m, p) => (p.acumulado < m.acumulado ? p : m), atual);
  // Dinheiro que pode ser usado neste mês sem faltar em nenhum mês seguinte.
  const disponivel = r2(Math.min(atual.acumulado, pior.acumulado));
  const reservarPara = pior.mes !== mes && pior.acumulado < atual.acumulado ? pior.mes : null;
  const dia = Number(hoje.slice(8, 10));
  const diasRestantes = diasNoMes(mes) - dia + 1;
  const gastosHoje = r2(soma(d.lancamentos.filter((l) => l.data === hoje), (l) => num(l.valor)));
  // Limite de hoje: o disponível no começo do dia, dividido pelos dias que faltam.
  const limiteDia = r2(Math.max(0, disponivel + gastosHoje) / diasRestantes);
  return {
    mes, renda: atual.renda, fixos: atual.fixos, parcelas: atual.parcelas, meta: atual.meta, gastos: atual.variavel,
    saldoFimMes: atual.acumulado, disponivel, reservarPara, piorMes: pior.mes, piorAcumulado: pior.acumulado,
    diasRestantes, limiteDia, gastosHoje, restanteHoje: r2(limiteDia - gastosHoje),
  };
}

// ---------------- Simulador "e se eu comprar?" ----------------
export function simular(d, compra, hoje = hojeISO()) {
  hoje = hojeEfetivo(d, hoje);
  const valor = num(compra.valor);
  const n = Math.max(1, Math.min(48, Math.trunc(num(compra.parcelas) || 1)));
  const atual = mesDe(hoje);
  const primeiroMes = compra.primeiroMes && compra.primeiroMes >= atual ? compra.primeiroMes : atual;
  const valorParcela = r2(valor / n);
  const futuros = Math.max(12, difMeses(atual, primeiroMes) + n + 1);
  const base = projecao(d, hoje, futuros).filter((p) => p.mes >= atual);
  const com = projecao(d, hoje, futuros, [{ valor_parcela: valorParcela, primeiro_mes: primeiroMes + '-01', quantidade: n }]).filter((p) => p.mes >= atual);
  const linhas = base.map((b, i) => ({ mes: b.mes, acumAntes: b.acumulado, acumDepois: com[i].acumulado, parcelaCompra: com[i].parcelas - b.parcelas, parcelasRendaDepois: com[i].parcelasRenda }));
  const viramNegativos = linhas.filter((l) => l.acumAntes >= 0 && l.acumDepois < 0);
  const jaNegativos = linhas.filter((l) => l.acumAntes < 0);
  const piorParcRenda = Math.max(0, ...com.map((c) => c.parcelasRenda ?? 0));
  const minAntes = Math.min(...linhas.map((l) => l.acumAntes));
  const minDepois = Math.min(...linhas.map((l) => l.acumDepois));
  // Alternativa: juntar à vista com a sobra média prevista dos próximos 6 meses (sem a compra).
  const prox = base.slice(1, 7).map((b) => b.livre);
  const sobraMedia = prox.length ? soma(prox, (x) => x) / prox.length : 0;
  const mesesParaJuntar = sobraMedia > 0 ? Math.ceil(valor / sobraMedia) : null;
  return { valor, n, valorParcela, primeiroMes, linhas, viramNegativos, jaNegativos, piorParcRenda, minAntes: r2(minAntes), minDepois: r2(minDepois), sobraMedia: r2(sobraMedia), mesesParaJuntar };
}

// ---------------- Indicadores de saúde financeira ----------------
// Referências de mercado, não regras. 'ok' | 'atencao' | 'ruim' | 'sem_dados'
export function indicadores(d, hoje = hojeISO()) {
  d = noFoco(d);
  hoje = hojeEfetivo(d, hoje);
  const mes = mesDe(hoje);
  // Indicadores estruturais: média dos PRÓXIMOS 3 meses (mes+1 a mes+3), só receitas e contas recorrentes,
  // parcelas e o gasto variável previsto (13º, bônus, faturas antigas e o gasto já feito no mês distorceriam).
  const MESES_MEDIA = [1, 2, 3].map((k) => addMeses(mes, k));
  const media = (f) => r2(soma(MESES_MEDIA, f) / MESES_MEDIA.length);
  const renda = media((m) => receitasMes(d.receitas.filter((r) => r.recorrente), m) + aumentoDescontos(d.descontos_folha, m));
  const fixos = media((m) => compromissosMes(d.compromissos.filter((x) => x.recorrente), m));
  const parc = media((m) => parcelasMes(d.parcelas, m));
  const previsto = num(d.config?.gasto_variavel_previsto);
  const variavel = previsto;
  const reservas = soma(d.contas.filter((c) => c.tipo !== 'corrente'), (c) => num(c.saldo));
  const custoMensal = fixos + parc + previsto;
  const faixa = (v, ok, atencao, maiorMelhor) => {
    if (v == null || !isFinite(v)) return 'sem_dados';
    if (maiorMelhor) return v >= ok ? 'ok' : v >= atencao ? 'atencao' : 'ruim';
    return v <= ok ? 'ok' : v <= atencao ? 'atencao' : 'ruim';
  };
  const comprometimento = renda > 0 ? (fixos + parc) / renda : null;
  const parcelasRenda = renda > 0 ? parc / renda : null;
  const taxaPoupanca = renda > 0 ? (renda - fixos - parc - variavel) / renda : null;
  const reservaMeses = custoMensal > 0 ? reservas / custoMensal : null;
  const lista = [
    { id: 'comprometimento', nome: 'Contas fixas + parcelas ÷ renda', valor: comprometimento, tipo: 'pct', ref: 'até 50%', status: faixa(comprometimento, 0.5, 0.7, false) },
    { id: 'parcelas', nome: 'Parcelas ÷ renda', valor: parcelasRenda, tipo: 'pct', ref: 'até 20%', status: faixa(parcelasRenda, 0.2, 0.3, false) },
    { id: 'poupanca', nome: 'Taxa de poupança prevista', valor: taxaPoupanca, tipo: 'pct', ref: '10% ou mais', status: faixa(taxaPoupanca, 0.1, 0, true) },
    { id: 'reserva', nome: 'Reserva de emergência', valor: reservaMeses, tipo: 'meses', ref: '3 a 6 meses', status: faixa(reservaMeses, 6, 3, true) },
  ];
  const ordem = { ruim: 3, atencao: 2, ok: 1, sem_dados: 0 };
  const geral = lista.reduce((pior, i) => (ordem[i.status] > ordem[pior] ? i.status : pior), 'sem_dados');
  return { geral, lista, meses: MESES_MEDIA };
}

// ---------------- Lançamento rápido: "45,90 mercado pix" / "300 tênis crédito 3x" ----------------
export function parseRapido(texto) {
  const t = String(texto || '').trim().slice(0, 120);
  const m = t.match(/^(?:r\$\s*)?(\d{1,6}(?:[.,]\d{1,2})?)\s+(.+)$/i);
  if (!m) return { erro: 'Escreva o valor e depois a descrição. Ex.: 45 mercado' };
  const valor = Number(m[1].replace(',', '.'));
  if (!(valor > 0 && valor < 1000000)) return { erro: 'Valor inválido.' };
  let resto = m[2];
  let meio = 'debito';
  const meios = [['credito', /\b(cr[eé]dito|cart[aã]o)\b/i], ['pix', /\bpix\b/i], ['dinheiro', /\b(dinheiro|esp[eé]cie)\b/i], ['debito', /\bd[eé]bito\b/i]];
  for (const [nome, re] of meios) if (re.test(resto)) { meio = nome; resto = resto.replace(re, ''); break; }
  let parcelas = 1;
  const p = resto.match(/\b(?:em\s+)?(\d{1,2})\s*x\b/i);
  if (p) { parcelas = Math.min(48, Math.max(1, Number(p[1]))); resto = resto.replace(p[0], ''); }
  if (parcelas > 1) meio = 'credito';
  const descricao = resto.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!descricao) return { erro: 'Falta a descrição. Ex.: 45 mercado' };
  return { valor, descricao, categoria: categorizar(descricao), meio, parcelas };
}

export const brl = (v) => (v == null || !isFinite(v)) ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const pct = (v) => (v == null || !isFinite(v)) ? '—' : (v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 }) + '%';
export function nomeMes(mes) {
  const n = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const [a, m] = mes.split('-');
  return `${n[Number(m) - 1]}/${a.slice(2)}`;
}

// ---------------- Contas em outra moeda ----------------
// Saldo em R$ = quantidade × cotação. Só a quantidade é guardada (nada de chave, seed ou endereço).
export const MOEDAS = ['BRL', 'USD', 'BTC'];
export const soma2 = (vals) => r2(soma(vals, num));
export const saldoEmReais = (quantidade, cotacao) => r2(num(quantidade) * num(cotacao));
// Resposta da AwesomeAPI (/json/last/USD-BRL,BTC-BRL) → { USD: 5.1, BTC: 500000 }. Ignora o que não for número válido.
export function cotacoesDaApi(json) {
  const out = {};
  for (const m of ['USD', 'BTC']) {
    const v = Number(json?.[m + 'BRL']?.bid);
    if (v > 0 && v < 100000000) out[m] = v;
  }
  return out;
}

// ---------------- Conta: saldo esperado ----------------
// Saldo informado (na data atualizado_em) − saídas lançadas com conta_id desta conta DEPOIS dessa data.
// Só informativo (não muda o disponível): o que não foi lançado com a conta não aparece aqui.
export function saldoEsperado(conta, lancamentos) {
  const desde = String(conta.atualizado_em || '').slice(0, 10);
  const saidas = r2(soma(lancamentos.filter((l) => l.conta_id === conta.id && String(l.data) > desde), (l) => num(l.valor)));
  return { saidas, esperado: r2(num(conta.saldo) - saidas), desde };
}

// ---------------- Compromissos por pessoa ----------------
// Para o mês M: recorrentes que valem em M (inicio ≤ M ≤ fim) agrupados por pessoa (sem pessoa = 'Sem pessoa'),
// cada grupo com subtotal; pontuais de M à parte; o resto (pontuais de outros meses, recorrentes fora do período) em `outros`.
export const SEM_PESSOA = 'Sem pessoa';
export function totaisCompromissos(comps, mes) {
  const porPessoa = new Map();
  const pontuais = [], outros = [];
  for (const x of comps) {
    if (!ativoNoMes(x, mes)) { outros.push(x); continue; }
    if (!x.recorrente) { pontuais.push(x); continue; }
    const p = (x.pessoa || '').trim() || SEM_PESSOA;
    if (!porPessoa.has(p)) porPessoa.set(p, []);
    porPessoa.get(p).push(x);
  }
  const grupos = [...porPessoa].map(([pessoa, itens]) => ({ pessoa, itens, subtotal: r2(soma(itens, (x) => num(x.valor))) }))
    .sort((a, b) => (a.pessoa === SEM_PESSOA) - (b.pessoa === SEM_PESSOA) || a.pessoa.localeCompare(b.pessoa, 'pt-BR'));
  return { grupos, recorrente: r2(soma(grupos, (g) => g.subtotal)), pontuais: { itens: pontuais, total: r2(soma(pontuais, (x) => num(x.valor))) }, outros };
}

// ---------------- Parcelas: progresso e totais ----------------
// primeiro_mes = mês da próxima parcela quando a linha foi gravada; quantidade = quantas faltavam; total_parcelas = da compra.
// Para o mês M: null se já terminou; senão o número da próxima parcela (a de M, ou a de primeiro_mes se ainda não começou),
// quantas faltam a partir dela, o valor restante, o mês da última e se a próxima é a última.
export function progressoParcela(p, mes) {
  const inicio = mesDe(p.primeiro_mes), qtd = num(p.quantidade);
  const ultimoMes = addMeses(inicio, qtd - 1);
  if (mes > ultimoMes) return null;
  const pulo = Math.max(0, difMeses(inicio, mes));
  const faltam = qtd - pulo;
  const total = num(p.total_parcelas) || null;
  return {
    numero: total ? total - qtd + 1 + pulo : null, total, proximoMes: pulo ? mes : inicio, faltam,
    restante: r2(num(p.valor_parcela) * faltam), ultimoMes, ultima: faltam === 1,
  };
}

// Totais por cartão, por pessoa e geral: parcelas do mês seguinte a M, quanto ainda falta pagar (de M em diante)
// e quantas terminam nos próximos 3 meses (M, M+1, M+2), com o alívio: no mês seguinte à última, deixa de sair o valor.
export function totaisParcelas(parcelas, mes) {
  const prox = addMeses(mes, 1), limite = addMeses(mes, 2);
  const novo = () => ({ proximoMes: 0, restante: 0, terminam: 0 });
  const geral = novo(), porCartao = {}, porPessoa = {}, alivio = {};
  for (const p of parcelas) {
    const g = progressoParcela(p, mes);
    if (!g) continue;
    const alvos = [geral, porCartao[p.cartao || 'Sem cartão'] ||= novo(), porPessoa[(p.pessoa || '').trim() || SEM_PESSOA] ||= novo()];
    for (const t of alvos) {
      t.proximoMes = r2(t.proximoMes + parcelaNoMes(p, prox));
      t.restante = r2(t.restante + g.restante);
      if (g.ultimoMes <= limite) t.terminam++;
    }
    if (g.ultimoMes <= limite) { const m = addMeses(g.ultimoMes, 1); alivio[m] = r2((alivio[m] || 0) + num(p.valor_parcela)); }
  }
  return { geral, porCartao, porPessoa, alivio: Object.entries(alivio).sort().map(([m, valor]) => ({ mes: m, valor })) };
}

// ---------------- Descontos em folha (consignados) ----------------
// O salário é cadastrado pelo LÍQUIDO (já sem o consignado): o desconto NUNCA é gasto, parcela ou compromisso.
// O único efeito na projeção é a renda subir valor_parcela a partir do mês seguinte à última parcela.
// mes_referencia = mês em que parcela_atual foi descontada. Para o mês M: número da parcela de M, quantas faltam
// contando a de M, o valor que falta, o mês da última e o mês em que o salário sobe. null se já terminou.
export function progressoDesconto(x, mes) {
  const ref = mesDe(x.mes_referencia), atual = num(x.parcela_atual), total = num(x.total_parcelas);
  const ultimoMes = addMeses(ref, total - atual);
  if (mes > ultimoMes) return null;
  const numero = atual + difMeses(ref, mes);
  const faltam = total - numero + 1;
  return { numero, total, faltam, restante: r2(num(x.valor_parcela) * faltam), ultimoMes, sobeEm: addMeses(ultimoMes, 1) };
}
export const fimDesconto = (x) => addMeses(mesDe(x.mes_referencia), num(x.total_parcelas) - num(x.parcela_atual));
export const aumentoDescontos = (descontos, mes) => r2(soma((descontos || []).filter((x) => mes > fimDesconto(x)), (x) => num(x.valor_parcela)));

// ---------------- Tabela Price ----------------
// i = taxa mensal em fração (0,01 = 1% a.m.).
export const parcelaPrice = (pv, i, n) => (i ? (pv * i) / (1 - (1 + i) ** -n) : pv / n);
export const saldoPrice = (p, i, n) => (i ? (p * (1 - (1 + i) ** -n)) / i : p * n);
// Parcelas (inteiras, a última pode ser menor na vida real) para pagar pv com parcela p. null se p não cobre os juros.
export function prazoPrice(pv, p, i) {
  if (pv <= 0) return 0;
  if (!i) return Math.ceil(pv / p - 1e-9);
  if (pv * i >= p) return null;
  return Math.ceil(-Math.log(1 - (pv * i) / p) / Math.log(1 + i) - 1e-9);
}
// Taxa que leva n parcelas de p ao saldo pv (bisseção: saldoPrice cai quando a taxa sobe). null se não há juros
// positivos (pv ≥ p·n) ou se a taxa passaria de 20% a.m.
export function taxaPrice(pv, p, n) {
  if (!(pv > 0 && p > 0 && n >= 1) || pv >= p * n) return null;
  let lo = 0, hi = 0.2;
  if (saldoPrice(p, hi, n) > pv) return null;
  for (let k = 0; k < 100; k++) { const m = (lo + hi) / 2; if (saldoPrice(p, m, n) > pv) lo = m; else hi = m; }
  return (lo + hi) / 2;
}

// Simulador de pagamento extra X num desconto em folha, no mês `mes`. Só calcula, nunca grava.
// "Agora" = depois do desconto de `mes`: restam n = faltam − 1 parcelas e o saldo para quitar é o valor presente delas.
// op = { extra, modo: 'prazo' | 'parcela', taxa (% a.m.), saldo, saldoEm (AAAA-MM-DD; o saldo já sem a parcela daquele mês), cdb (% a.m.) }
export function simularAmortizacao(x, op, mes) {
  const g = progressoDesconto(x, mes);
  if (!g) return { erro: 'Este desconto já terminou.' };
  const valor = num(x.valor_parcela), n = g.faltam - 1;
  if (n < 1) return { erro: 'Só falta a parcela deste mês: não há o que amortizar.' };
  let i, origemTaxa;
  if (num(op.taxa) > 0) { i = num(op.taxa) / 100; origemTaxa = 'informada'; }
  else if (num(op.saldo) > 0) {
    const mesSaldo = op.saldoEm ? mesDe(op.saldoEm) : mes;
    const nSaldo = num(x.total_parcelas) - (num(x.parcela_atual) + difMeses(mesDe(x.mes_referencia), mesSaldo));
    i = nSaldo >= 1 ? taxaPrice(num(op.saldo), valor, nSaldo) : null;
    if (i == null) return { erro: 'Não consegui descobrir a taxa com esse saldo: confira o saldo, a data e as parcelas.' };
    origemTaxa = 'calculada';
  } else return { erro: 'Para simular, informe a taxa mensal ou o saldo devedor (com a data), como aparecem no banco.' };

  const saldoHoje = r2(saldoPrice(valor, i, n));
  const quitar = { valor: saldoHoje, economia: r2(n * valor - saldoHoje) };
  const extra = r2(num(op.extra));
  const base = { taxa: i, origemTaxa, n, saldoHoje, quitar, extra, ultimoMesOriginal: g.ultimoMes };
  if (!(extra > 0)) return { ...base, erro: 'Informe o valor extra.' };
  let r;
  if (extra >= saldoHoje) r = { modo: 'quitar', quita: true, sobra: r2(extra - saldoHoje), economia: quitar.economia, terminaEm: mes, sobeEm: addMeses(mes, 1), aumento: valor };
  else if (op.modo === 'parcela') {
    const novaParcela = r2(parcelaPrice(saldoHoje - extra, i, n));
    r = { modo: 'parcela', novaParcela, aumentoJa: r2(valor - novaParcela), aumentoJaEm: addMeses(mes, 1), terminaEm: g.ultimoMes, sobeEm: g.sobeEm, economia: r2(n * (valor - novaParcela) - extra) };
  } else {
    const novoN = prazoPrice(saldoHoje - extra, valor, i);
    const evitadas = n - novoN, terminaEm = addMeses(mes, novoN);
    r = { modo: 'prazo', novoN, evitadas, novoTotal: num(x.total_parcelas) - evitadas, terminaEm, sobeEm: addMeses(terminaEm, 1), economia: r2(evitadas * valor - extra) };
  }
  // Informativo: quanto X renderia no mesmo período (n meses) à taxa informada. O app não recomenda nada.
  const c = num(op.cdb) / 100;
  const comparacao = c > 0 ? (() => { const rendimento = r2(extra * ((1 + c) ** n - 1)); return { taxa: c, meses: n, rendimento, juros: r.economia, diferenca: r2(r.economia - rendimento) }; })() : null;
  return { ...base, ...r, comparacao };
}
