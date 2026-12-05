import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { criarCliente, validarConfig } from './supa.js';
import * as c from './calc.js';
import { lerPdf, MAX_BYTES } from './import/pdf.js';
import { textoDe, sha256, detectarTipo } from './import/texto.js';
import { lerFaturaBradesco, lerFaturaNubank, planoFatura, gravacoesFatura } from './import/faturas.js';
import { lerContracheque, analisar, planoContracheque, rendaAntesDepois, ehFimConsignadoAntigo } from './import/contracheque.js';
import { decodificar, lerExtratoBradesco, planoExtrato, registrosExtrato, totaisPorClasse, podeMarcar, CLASSES, contaBradesco } from './import/extrato.js';
import { planoMensagens } from './import/mensagens.js';
import * as g from './import/gravar.js';
import { VERSAO, DATA_VERSAO } from './versao.js';


// Impede que a página seja exibida dentro de outro site (clickjacking).
if (window.top !== window.self) { document.body.textContent = ''; throw new Error('frame'); }

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// Cria elementos sempre com textContent: nenhum dado vira HTML (proteção contra XSS).
function h(tag, attrs = {}, ...filhos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') Object.assign(el.style, v); // via CSSOM: permitido pela CSP
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f != null && f !== false) el.append(f instanceof Node ? f : String(f));
  return el;
}

function aviso(msg, tipo = 'ok') {
  const el = $('#aviso');
  el.textContent = msg; el.className = 'aviso ' + tipo; el.hidden = false;
  clearTimeout(aviso.t); aviso.t = setTimeout(() => { el.hidden = true; }, 4000);
}

const erroConfig = validarConfig(SUPABASE_URL, SUPABASE_ANON_KEY);
if (erroConfig) {
  $('#erro-config').textContent = 'Configuração: ' + erroConfig + ' Edite js/config.js.';
  $('#erro-config').hidden = false;
  throw new Error(erroConfig);
}

const db = criarCliente(SUPABASE_URL, SUPABASE_ANON_KEY);
const VAZIO = () => ({ contas: [], receitas: [], compromissos: [], parcelas: [], lancamentos: [], config: null, limites: [], importacoes: [], dispositivos: null });
let dados = VAZIO();

async function seguro(fn) {
  try { return await fn(); }
  catch (e) {
    if (e.message === 'SESSAO') { mostrarLogin(); aviso('Sua sessão expirou. Entre de novo.', 'atencao'); }
    else aviso(e.message || 'Erro inesperado.', 'ruim');
    return null;
  }
}

// ---------------- Login ----------------
function mostrarLogin() {
  $('#tela-login').hidden = false; $('#tela-app').hidden = true; $('#usuario').hidden = true;
}
async function mostrarApp() {
  $('#tela-login').hidden = true; $('#tela-app').hidden = false; $('#usuario').hidden = false;
  $('#email').textContent = db.email;
  await carregar();
}

$('#form-login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const btn = ev.target.querySelector('button'); btn.disabled = true;
  try { await db.entrar(String(f.get('email')).trim(), String(f.get('senha'))); ev.target.reset(); await mostrarApp(); }
  catch (e) { aviso(e.message, 'ruim'); }
  finally { btn.disabled = false; }
});
$('#btn-sair').addEventListener('click', async () => { await db.sair(); dados = VAZIO(); $('#revisao').replaceChildren(); mostrarLogin(); });

// ---------------- Abas ----------------
$$('.abas button').forEach((b) => b.addEventListener('click', () => {
  $$('.abas button').forEach((x) => x.classList.toggle('ativa', x === b));
  $$('.aba').forEach((s) => { s.hidden = s.id !== 'aba-' + b.dataset.aba; });
}));

// ---------------- Carregar dados ----------------
async function carregar() {
  $('#erro-config').hidden = true;
  const ok = await seguro(async () => {
    const [contas, receitas, compromissos, parcelas, lancamentos, config, limites, importacoes, dispositivos, descontos_folha, cartoes_pessoa] = await Promise.all([
      db.listar('contas'), db.listar('receitas'), db.listar('compromissos'), db.listar('parcelas'),
      db.listar('lancamentos', 'data.desc'), db.listar('config', 'user_id.asc'), db.listar('limites', 'categoria.asc'),
      db.listar('importacoes').catch(() => null), // null = 002_evolucao.sql ainda não rodou
      db.listar('sms_dispositivos', 'created_at.desc').catch(() => null), // null = 005_sms_cartao.sql ainda não rodou
      db.listar('descontos_folha').catch(() => null), // null = 009_descontos_folha.sql ainda não rodou
      db.listar('cartoes_pessoa').catch(() => null), // null = 010_pessoa_cartao.sql ainda não rodou
    ]);
    dados = { contas, receitas, compromissos, parcelas, lancamentos, config: config[0] || null, limites, importacoes: importacoes || [], dispositivos, descontos_folha, cartoes_pessoa };
    semMigracao = importacoes === null;
    renderTudo();
    return true;
  });
  if (!ok && db.logado) {
    $('#erro-config').textContent = 'Não foi possível carregar seus dados. Recarregue a página; se continuar, envie um print desta mensagem.';
    $('#erro-config').hidden = false;
  }
}

function renderTudo() { renderPainel(); renderCadastros(); preencherConfig(); renderSms(); preencherContas(); }
const correntes = () => dados.contas.filter((x) => x.tipo === 'corrente');
const nomeConta = (id) => dados.contas.find((x) => x.id === id)?.nome;

// ---------------- Painel ----------------
const STATUS = { ok: ['Bem', 'ok'], atencao: ['Atenção', 'atencao'], ruim: ['Preocupante', 'ruim'], sem_dados: ['Faltam dados', 'neutro'] };

function renderPainel() {
  const hoje = c.hojeISO();
  const r = c.resumoMes(dados, hoje);
  const ind = c.indicadores(dados, hoje);
  const proj = c.projecao(dados, hoje, 12);

  const [txt, cls] = STATUS[ind.geral];
  $('#status-geral').className = 'card status ' + cls;
  $('#status-texto').textContent = txt;
  const ruins = ind.lista.filter((i) => i.status === 'ruim').map((i) => i.nome.toLowerCase());
  const negativos = proj.filter((p) => p.mes >= r.mes && p.acumulado < 0).map((p) => c.nomeMes(p.mes));
  let frase;
  if (r.disponivel < 0) frase = `Faltam ${c.brl(-r.piorAcumulado)} para cobrir tudo o que já está previsto (pior mês: ${c.nomeMes(r.piorMes)}). `;
  else if (r.reservarPara) frase = `Você termina ${c.nomeMes(r.mes)} com ${c.brl(r.saldoFimMes)}, mas ${c.brl(r.saldoFimMes - r.disponivel)} precisam ficar guardados para ${c.nomeMes(r.reservarPara)}. `;
  else frase = `Disponível até o fim de ${c.nomeMes(r.mes)}: ${c.brl(r.disponivel)}. `;
  frase += negativos.length ? `Meses previstos no vermelho: ${negativos.join(', ')}. ` : 'Nenhum mês dos próximos 12 previsto no vermelho. ';
  if (ruins.length) frase += `Pontos fracos: ${ruins.join('; ')}.`;
  $('#status-frase').textContent = frase;
  const fora = c.foraDoFoco(dados, r.mes);
  $('#fora-foco').hidden = !fora.length;
  $('#fora-foco').textContent = fora.map((f) => `Fora do seu controle: ${f.pessoa} · ${c.brl(f.valor)}/mês`).join(' · ');

  $('#k-hoje').textContent = c.brl(Math.max(0, r.restanteHoje));
  $('#k-hoje').className = 'grande ' + (r.restanteHoje < 0 ? 'ruim' : '');
  $('#k-hoje-nota').textContent = r.gastosHoje > 0
    ? `limite ${c.brl(r.limiteDia)} · gasto hoje ${c.brl(r.gastosHoje)}` + (r.restanteHoje < 0 ? ` · ${c.brl(-r.restanteHoje)} acima` : '')
    : `limite do dia ${c.brl(r.limiteDia)}`;
  $('#k-livre').textContent = c.brl(r.disponivel);
  $('#k-livre').className = 'grande ' + (r.disponivel < 0 ? 'ruim' : 'ok');
  $('#k-dias').textContent = `${r.diasRestantes} dia(s) até o fim de ${c.nomeMes(r.mes)}` + (r.reservarPara ? ` · já descontado o que ${c.nomeMes(r.reservarPara)} vai precisar` : '');
  $('#k-gasto').textContent = c.brl(r.gastos);
  $('#k-gasto-nota').textContent = `renda do mês ${c.brl(r.renda)} · contas ${c.brl(r.fixos)} · parcelas ${c.brl(r.parcelas)}`;
  const corrente = dados.contas.filter((x) => x.tipo === 'corrente').reduce((s, x) => s + Number(x.saldo), 0);
  const reserva = dados.contas.filter((x) => x.tipo !== 'corrente').reduce((s, x) => s + Number(x.saldo), 0);
  $('#k-conta').textContent = c.brl(corrente);
  $('#k-reserva').textContent = `reserva e investimentos ${c.brl(reserva)}`;

  $('#ind-base').textContent = `Calculados pela média de ${ind.meses.map(c.nomeMes).join(', ')}: receitas e contas recorrentes, parcelas e gasto variável previsto.`;
  $('#lista-indicadores').replaceChildren(...ind.lista.map((i) => h('li', { class: STATUS[i.status][1] },
    h('span', { class: 'bola' }), h('span', { class: 'nome' }, i.nome),
    h('strong', {}, i.tipo === 'pct' ? c.pct(i.valor) : (i.valor == null ? '—' : i.valor.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' meses')),
    h('span', { class: 'ref' }, 'ref.: ' + i.ref))));

  const vis = proj.filter((p) => p.mes >= r.mes).slice(0, 7);
  const max = Math.max(1, ...vis.map((p) => Math.abs(p.acumulado)));
  $('#projecao').replaceChildren(...vis.map((p, idx) => h('div', { class: 'barra-linha' },
    h('span', { class: 'mes' }, c.nomeMes(p.mes) + (idx === 0 ? ' (atual)' : '')),
    h('span', { class: 'trilho' }, h('span', { class: 'barra ' + (p.acumulado < 0 ? 'ruim' : 'ok'), style: { width: Math.round(Math.abs(p.acumulado) / max * 100) + '%' } })),
    h('span', { class: 'valor ' + (p.acumulado < 0 ? 'ruim' : '') }, c.brl(p.acumulado)))));

  // Categorias do mês
  const porCat = {};
  dados.lancamentos.filter((l) => c.mesDe(l.data) === r.mes && c.ehDoFoco(dados, l)).forEach((l) => { porCat[l.categoria] = (porCat[l.categoria] || 0) + Number(l.valor); });
  const lim = Object.fromEntries(dados.limites.map((l) => [l.categoria, Number(l.limite_mensal)]));
  const cats = [...new Set([...Object.keys(porCat), ...Object.keys(lim)])].sort((a, b) => (porCat[b] || 0) - (porCat[a] || 0));
  $('#categorias').replaceChildren(cats.length ? h('div', { class: 'tabela' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Categoria'), h('th', { class: 'd' }, 'Gasto'), h('th', { class: 'd' }, 'Referência'), h('th', { class: 'd' }, 'Uso'))),
    h('tbody', {}, cats.map((k) => {
      const g = porCat[k] || 0, l = lim[k];
      const uso = l ? g / l : null;
      return h('tr', {}, h('td', {}, k), h('td', { class: 'd' }, c.brl(g)), h('td', { class: 'd' }, l ? c.brl(l) : '—'),
        h('td', { class: 'd ' + (uso == null ? '' : uso >= 1 ? 'ruim' : uso >= 0.8 ? 'atencao' : 'ok') }, uso == null ? '—' : c.pct(uso)));
    })))) : h('p', { class: 'nota' }, 'Nenhum gasto lançado neste mês.'));

  $('#ultimos').replaceChildren(...(dados.lancamentos.slice(0, 15).map((l) => h('li', {},
    h('span', { class: 'data' }, l.data.split('-').reverse().slice(0, 2).join('/')),
    h('span', { class: 'desc' }, l.descricao || l.categoria, h('small', {}, ` ${l.categoria} · ${l.meio}` + (l.origem === 'sms' ? ` · sms · final ${l.cartao_final || '?'}` : '') + (nomeConta(l.conta_id) ? ` · ${nomeConta(l.conta_id)}` : '') + (l.pessoa ? ` · ${l.pessoa}` : ''))),
    h('strong', {}, c.brl(l.valor)),
    'pessoa' in l ? h('button', { type: 'button', class: 'mini', onclick: () => editarPessoa(l) }, 'pessoa') : null,
    h('button', { type: 'button', class: 'mini', 'aria-label': 'Apagar', onclick: () => apagar('lancamentos', l.id) }, '✕')))));
  if (!dados.lancamentos.length) $('#ultimos').append(h('li', { class: 'nota' }, 'Nada lançado ainda. Use a aba Lançar.'));
}

// Pessoa do lançamento: o que você escolher aqui nunca é trocado por importação (o padrão do cartão só vale na criação).
async function editarPessoa(l) {
  const v = prompt(`Pessoa de "${l.descricao || l.categoria}" (vazio = sem pessoa):`, l.pessoa || '');
  if (v == null) return;
  const pessoa = v.replace(/\s+/g, ' ').trim().slice(0, 30) || null;
  await seguro(async () => { await db.atualizar('lancamentos', l.id, { pessoa }); await carregar(); aviso('Pessoa salva.'); });
}

async function apagar(tabela, id) {
  await seguro(async () => { await db.apagar(tabela, id); await carregar(); aviso('Apagado.'); });
}

// ---------------- Lançamento rápido ----------------
const fr = $('#form-rapido');
fr.categoria.replaceChildren(...c.CATEGORIAS.map((k) => new Option(k, k)));
fr.data.value = c.hojeISO();
let tocouCategoria = false, tocouMeio = false;
fr.categoria.addEventListener('change', () => { tocouCategoria = true; });
fr.meio.addEventListener('change', () => { tocouMeio = true; });
// Conta (débito, Pix, dinheiro): só contas-correntes; a última usada fica no navegador.
const CHAVE_CONTA = 'cf.conta';
const lerUltimaConta = () => { try { return localStorage.getItem(CHAVE_CONTA) || ''; } catch { return ''; } };
function preencherContas() {
  const atual = fr.conta.value || lerUltimaConta();
  fr.conta.replaceChildren(new Option('—', ''), ...correntes().map((x) => new Option(x.nome, x.id)));
  fr.conta.value = correntes().some((x) => x.id === atual) ? atual : '';
  mostrarConta();
}
const ehCredito = () => fr.meio.value === 'credito' || c.parseRapido(fr.texto.value).parcelas > 1;
function mostrarConta() { $('#campo-conta').hidden = ehCredito() || !correntes().length; }
fr.meio.addEventListener('change', mostrarConta);
fr.texto.addEventListener('input', () => {
  const p = c.parseRapido(fr.texto.value);
  if (p.erro) { $('#previa').textContent = fr.texto.value ? p.erro : ''; return; }
  if (!tocouCategoria) fr.categoria.value = p.categoria;
  if (!tocouMeio) fr.meio.value = p.meio;
  mostrarConta();
  $('#previa').textContent = `${c.brl(p.valor)} · ${p.descricao}` + (p.parcelas > 1 ? ` · ${p.parcelas}x de ${c.brl(p.valor / p.parcelas)}` : '');
});
fr.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const p = c.parseRapido(fr.texto.value);
  if (p.erro) { aviso(p.erro, 'atencao'); return; }
  const btn = fr.querySelector('button'); btn.disabled = true;
  await seguro(async () => {
    if (p.parcelas > 1) {
      await db.inserir('parcelas', { descricao: p.descricao, categoria: fr.categoria.value, valor_parcela: Math.round(p.valor / p.parcelas * 100) / 100, primeiro_mes: c.mesDe(fr.data.value) + '-01', quantidade: p.parcelas, total_parcelas: p.parcelas, cartao: 'crédito' });
    } else {
      const conta = fr.meio.value !== 'credito' && fr.conta.value;
      await db.inserir('lancamentos', { data: fr.data.value, valor: p.valor, descricao: p.descricao, categoria: fr.categoria.value, meio: fr.meio.value, ...(conta ? { conta_id: conta } : {}) });
      if (conta) try { localStorage.setItem(CHAVE_CONTA, conta); } catch { /* modo privado */ }
    }
    await carregar();
    const r = c.resumoMes(dados, c.hojeISO());
    aviso(`Registrado. Disponível hoje: ${c.brl(Math.max(0, r.restanteHoje))}` + (r.restanteHoje < 0 ? ` (${c.brl(-r.restanteHoje)} acima do ritmo)` : ''));
    fr.texto.value = ''; $('#previa').textContent = ''; tocouCategoria = tocouMeio = false; fr.data.value = c.hojeISO(); mostrarConta();
  });
  btn.disabled = false;
});

// ---------------- Colar mensagens do banco ----------------
// O texto colado é lido aqui (mesmo parser da função sms, js/sms.js). Só as compras marcadas são gravadas, como o usuário logado.
const NOTA_MSG = { ja_registrada: 'já registrada', repetida: 'repetida nesta colagem', fora_da_faixa: 'data fora da faixa (até 90 dias atrás)' };
const fc = $('#form-colar');
fc.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const itens = await planoMensagens(fc.texto.value, dados, new Date());
  const caixa = $('#revisao-colar');
  if (!itens.length) { caixa.replaceChildren(h('p', { class: 'nota atencao' }, 'Nenhuma mensagem começando com "BRADESCO CARTOES:" ou "BRADESCO:".')); return; }
  const linhas = itens.map((i) => {
    if (!i.compra) return h('tr', { class: 'dup' }, h('td', {}), h('td', { colspan: '5' }, i.tipo === 'aviso' ? 'Aviso de limite: ignorado' : 'Mensagem não reconhecida', h('small', {}, i.texto.slice(0, 80))));
    const cb = h('input', { type: 'checkbox', checked: i.marcado, disabled: i.status !== 'ok', 'aria-label': 'Gravar' });
    cb.addEventListener('change', () => { i.marcado = cb.checked; });
    const cat = h('select', { 'aria-label': 'Categoria' }, c.CATEGORIAS.map((k) => h('option', { value: k, selected: k === i.linha.categoria }, k)));
    cat.addEventListener('change', () => { i.linha.categoria = cat.value; });
    const n = i.compra.parcelas;
    return h('tr', { class: i.status !== 'ok' ? 'dup' : null },
      h('td', {}, cb), h('td', {}, dataBR(i.data).slice(0, 5)),
      h('td', {}, i.linha.descricao, h('small', {}, [`final ${i.compra.cartaoFinal}`, NOTA_MSG[i.status]].filter(Boolean).join(' · '))),
      h('td', { class: 'd' }, c.brl(i.compra.centavos / 100)),
      h('td', {}, n > 1 ? `${n}x de ${c.brl(i.linha.valor_parcela)}` : 'à vista'),
      h('td', {}, cat));
  });
  const btn = h('button', { type: 'button' }, 'Gravar marcadas');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const r = await seguro(() => g.gravarMensagens(db, itens));
    if (!r) { btn.disabled = false; return; }
    await carregar();
    caixa.replaceChildren(h('p', { class: 'ok' }, `${r.gravadas} compra(s) gravada(s)` + (r.jaRegistradas ? `, ${r.jaRegistradas} já estava(m) registrada(s).` : '.')));
    fc.reset();
  });
  caixa.replaceChildren(h('div', { class: 'tabela' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Gravar', 'Data', 'Loja', 'Valor', 'Parcelas', 'Categoria'].map((t, k) => h('th', { class: k === 3 ? 'd' : null }, t)))),
    h('tbody', {}, linhas))), btn);
});

// ---------------- Simulador ----------------
const fs = $('#form-simular');
fs.mes.value = c.mesDe(c.hojeISO());
fs.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const s = c.simular(dados, { valor: Number(fs.valor.value), parcelas: Number(fs.parcelas.value), primeiroMes: fs.mes.value }, c.hojeISO());
  const fatos = [
    `${s.n}x de ${c.brl(s.valorParcela)}, de ${c.nomeMes(s.primeiroMes)} a ${c.nomeMes(c.addMeses(s.primeiroMes, s.n - 1))}.`,
    s.viramNegativos.length
      ? `Com a compra, o saldo previsto fica negativo em: ${s.viramNegativos.map((l) => `${c.nomeMes(l.mes)} (${c.brl(l.acumDepois)})`).join(', ')}.`
      : 'A compra não deixa nenhum mês novo no vermelho.',
    s.jaNegativos.length ? `Atenção: ${s.jaNegativos.map((l) => c.nomeMes(l.mes)).join(', ')} já estava(m) no vermelho antes da compra.` : null,
    `Menor saldo previsto: ${c.brl(s.minAntes)} sem a compra, ${c.brl(s.minDepois)} com a compra.`,
    `Parcelas chegam a ${c.pct(s.piorParcRenda)} da renda no pior mês (referência: até 20%).`,
    s.mesesParaJuntar
      ? `Alternativa: guardando a sobra média prevista (${c.brl(s.sobraMedia)}/mês), você junta o valor à vista em ${s.mesesParaJuntar} mês(es).`
      : 'Alternativa de juntar à vista: a sobra prevista dos próximos meses não é positiva.',
  ].filter(Boolean);
  $('#sim-fatos').replaceChildren(...fatos.map((f) => h('li', {}, f)));
  $('#sim-tabela').replaceChildren(...s.linhas.filter((l, i) => i < 2 || l.parcelaCompra > 0 || i === s.linhas.length - 1).map((l) => h('tr', {},
    h('td', {}, c.nomeMes(l.mes)),
    h('td', { class: 'd' }, l.parcelaCompra > 0 ? c.brl(l.parcelaCompra) : '—'),
    h('td', { class: 'd ' + (l.acumAntes < 0 ? 'ruim' : '') }, c.brl(l.acumAntes)),
    h('td', { class: 'd ' + (l.acumDepois < 0 ? 'ruim' : '') }, c.brl(l.acumDepois)),
    h('td', { class: 'd' }, c.pct(l.parcelasRendaDepois)))));
  $('#resultado-simulacao').hidden = false;
});

// ---------------- Cadastros ----------------
const mesParaData = (v) => (v ? v + '-01' : null);
const dataParaMes = (v) => (v ? String(v).slice(0, 7) : '');

const CADASTROS = [
  { tabela: 'contas', titulo: 'Contas e saldos', ajuda: 'Atualize o saldo quando conferir no banco. Dólar ou bitcoin: informe só a quantidade e a cotação (em R$); a conta vira investimento e não entra no saldo inicial nem no disponível. Nunca digite seed phrase, chave privada ou PIN.',
    campos: [['nome', 'Nome', 'text'], ['tipo', 'Tipo', ['corrente', 'reserva', 'investimento']], ['moeda', 'Moeda', c.MOEDAS], ['saldo', 'Saldo (R$, se em reais)', 'money?'], ['quantidade', 'Quantidade (USD/BTC)', 'qtd'], ['cotacao', 'Cotação em R$ (USD/BTC)', 'qtd']],
    linha: (x) => [`${x.nome} · ${x.tipo}` + (x.moeda && x.moeda !== 'BRL' ? ` · ${Number(x.quantidade).toLocaleString('pt-BR', { maximumFractionDigits: 8 })} ${x.moeda} × ${c.brl(x.cotacao)}${x.cotacao_em ? ' em ' + dataBR(x.cotacao_em) : ''}` : '') + esperadoConta(x), c.brl(x.saldo)],
    ajustar: normalizarConta },
  { tabela: 'receitas', titulo: 'Receitas', ajuda: 'Salário (recorrente) e entradas pontuais como 13º, bônus ou valores a receber.',
    campos: [['descricao', 'Descrição', 'text'], ['valor', 'Valor (R$)', 'money'], ['pessoa', 'Pessoa', 'pessoa'], ['recorrente', 'Todo mês', 'bool'], ['mes', 'Mês (se pontual)', 'month'], ['inicio', 'A partir de', 'month'], ['fim', 'Até', 'month']],
    linha: (x) => [`${x.descricao} · ${x.recorrente ? 'mensal' : c.nomeMes(dataParaMes(x.mes))}` + (x.pessoa ? ` · ${x.pessoa}` : ''), c.brl(x.valor)], editar: true },
  { tabela: 'compromissos', titulo: 'Contas fixas e compromissos', ajuda: 'Contas mensais (luz, internet, assinaturas) e pagamentos pontuais (ex.: fatura já fechada).',
    campos: [['descricao', 'Descrição', 'text'], ['categoria', 'Categoria', c.CATEGORIAS], ['valor', 'Valor (R$)', 'money'], ['pessoa', 'Pessoa', 'pessoa'], ['recorrente', 'Todo mês', 'bool'], ['mes', 'Mês (se pontual)', 'month'], ['inicio', 'A partir de', 'month'], ['fim', 'Até', 'month']],
    linha: (x) => [`${x.descricao} · ${x.recorrente ? 'mensal' + (x.fim ? ` até ${c.nomeMes(dataParaMes(x.fim))}` : '') : c.nomeMes(dataParaMes(x.mes))}`, c.brl(x.valor)],
    editar: true, lista: (itens, item) => listaCompromissos(itens, item) },
  { tabela: 'parcelas', titulo: 'Parcelas em andamento', ajuda: 'Informe o mês da próxima parcela e quantas ainda faltam. O total de parcelas da compra (opcional) mostra o progresso, como "3/6".',
    campos: [['descricao', 'Descrição', 'text'], ['categoria', 'Categoria', c.CATEGORIAS], ['cartao', 'Cartão', 'text'], ['pessoa', 'Pessoa', 'pessoa'], ['valor_parcela', 'Valor da parcela (R$)', 'money'], ['primeiro_mes', 'Próxima parcela em', 'month'], ['quantidade', 'Faltam', 'int'], ['total_parcelas', 'Total de parcelas', 'int?']],
    linha: (x) => linhaParcela(x), editar: true, quadros: (itens, item) => quadrosParcelas(itens, item) },
  { tabela: 'descontos_folha', titulo: 'Descontos em folha', ajuda: 'Empréstimos consignados, descontados direto no contracheque. Informe a parcela descontada em um mês (ex.: 26 de 48 em dez/26). Depois de amortizar, corrija parcela, total e valor pelo que o banco mostrar. Taxa e saldo são opcionais (usados no simulador).',
    aviso: 'Já descontado no salário líquido: não conta como gasto. Na projeção, o salário sobe no mês seguinte à última parcela.',
    campos: [['descricao', 'Descrição', 'text'], ['valor_parcela', 'Valor da parcela (R$)', 'money'], ['parcela_atual', 'Parcela nº', 'prazo'], ['total_parcelas', 'De (total)', 'prazo'], ['mes_referencia', 'Descontada em', 'month'],
      ['taxa_mensal', 'Taxa mensal (%, opcional)', 'taxa'], ['saldo_devedor', 'Saldo devedor (R$, opcional)', 'money?'], ['saldo_em', 'Saldo em (data)', 'date']],
    linha: (x) => linhaDesconto(x), editar: true, simular: true, ajustar: normalizarDesconto, lista: (itens, item) => listaDescontos(itens, item) },
  { tabela: 'cartoes_pessoa', titulo: 'Pessoa por cartão', ajuda: 'Pessoa padrão das compras de cada cartão (pelos 4 últimos dígitos). Vale só para itens novos: se você mudar a pessoa de um lançamento ou parcela, a sua escolha fica, mesmo reimportando a fatura.',
    campos: [['cartao_final', 'Final do cartão', 'final'], ['pessoa', 'Pessoa', 'pessoa']],
    linha: (x) => [`Final ${x.cartao_final}`, x.pessoa], editar: true, ajustar: (l) => (l.pessoa ? null : 'Informe a pessoa.') },
  { tabela: 'limites', titulo: 'Referência de gasto por categoria', ajuda: 'Opcional. Usado só para mostrar quanto da referência você já usou.',
    campos: [['categoria', 'Categoria', c.CATEGORIAS], ['limite_mensal', 'Valor mensal (R$)', 'money']],
    linha: (x) => [x.categoria, c.brl(x.limite_mensal)] },
];

function campo([nome, rotulo, tipo]) {
  let input;
  if (Array.isArray(tipo)) input = h('select', { name: nome }, tipo.map((o) => h('option', { value: o }, o)));
  else if (tipo === 'bool') return h('label', { class: 'check' }, h('input', { type: 'checkbox', name: nome }), rotulo);
  else if (tipo === 'money') input = h('input', { type: 'number', name: nome, step: '0.01', min: nome === 'saldo' ? '-9999999' : '0.01', max: '99999999', required: true, inputmode: 'decimal' });
  else if (tipo === 'money?') input = h('input', { type: 'number', name: nome, step: '0.01', min: '-9999999', max: '99999999', inputmode: 'decimal' });
  else if (tipo === 'qtd') input = h('input', { type: 'number', name: nome, step: 'any', min: '0', max: '99999999', inputmode: 'decimal' });
  else if (tipo === 'int') input = h('input', { type: 'number', name: nome, step: '1', min: '1', max: '48', required: true });
  else if (tipo === 'prazo') input = h('input', { type: 'number', name: nome, step: '1', min: '1', max: '480', required: true });
  else if (tipo === 'taxa') input = h('input', { type: 'number', name: nome, step: '0.0001', min: '0.0001', max: '19.9999', inputmode: 'decimal' });
  else if (tipo === 'date') input = h('input', { type: 'date', name: nome });
  else if (tipo === 'int?') input = h('input', { type: 'number', name: nome, step: '1', min: '1', max: '48' });
  else if (tipo === 'pessoa') input = h('input', { type: 'text', name: nome, maxlength: '30', list: 'pessoas', autocomplete: 'off' });
  else if (tipo === 'month') input = h('input', { type: 'month', name: nome });
  else if (tipo === 'final') input = h('input', { type: 'text', name: nome, pattern: '[0-9]{4}', maxlength: '4', inputmode: 'numeric', required: true });
  else input = h('input', { type: 'text', name: nome, maxlength: '80', required: nome !== 'cartao' });
  return h('label', {}, rotulo, input);
}

function renderCadastros() {
  // Sugestões de pessoa: os valores já usados (nada fixo no código).
  const pessoas = [...new Set([...dados.compromissos, ...dados.parcelas, ...dados.lancamentos, ...dados.receitas, ...(dados.cartoes_pessoa || [])].map((x) => (x.pessoa || '').trim()).filter(Boolean))].sort();
  $('#pessoas').replaceChildren(...pessoas.map((p) => h('option', { value: p })));
  $('#cadastros').replaceChildren(...CADASTROS.map((cfg) => {
    const form = h('form', { class: 'form-cad' }, h('div', { class: 'linha' }, cfg.campos.map(campo)), h('button', { type: 'submit' }, 'Adicionar'));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const linha = {};
      for (const [nome, , tipo] of cfg.campos) {
        const el = form.elements[nome];
        if (tipo === 'bool') linha[nome] = el.checked;
        else if (tipo === 'month') linha[nome] = mesParaData(el.value);
        else if (tipo === 'money' || tipo === 'int' || tipo === 'prazo') linha[nome] = Number(el.value);
        else if (tipo === 'money?' || tipo === 'qtd' || tipo === 'int?' || tipo === 'taxa') linha[nome] = el.value === '' ? null : Number(el.value);
        else if (tipo === 'date') linha[nome] = el.value || null;
        else if (tipo === 'pessoa') linha[nome] = el.value.replace(/\s+/g, ' ').trim().slice(0, 30) || null;
        else linha[nome] = el.value.trim() || null;
      }
      if ('recorrente' in linha && !linha.recorrente && !linha.mes) { aviso('Informe o mês ou marque "Todo mês".', 'atencao'); return; }
      if (linha.total_parcelas != null && linha.total_parcelas < linha.quantidade) { aviso('O total de parcelas não pode ser menor que as que faltam.', 'atencao'); return; }
      const antes = form.dataset.editando && dados[cfg.tabela].find((x) => x.id === form.dataset.editando);
      // Colunas da 008 vazias num item novo: não manda (o cadastro continua funcionando antes da migração).
      for (const k of ['pessoa', 'total_parcelas']) if (k in linha && linha[k] == null && !(antes && k in antes)) delete linha[k];
      if (antes && linha.cotacao != null && Number(antes.cotacao) === linha.cotacao) linha.cotacao_em = antes.cotacao_em; // cotação não mudou: mantém a data
      if (cfg.ajustar) { const erro = cfg.ajustar(linha); if (erro) { aviso(erro, 'atencao'); return; } }
      const id = form.dataset.editando;
      // Conta que deixou de ser USD/BTC: limpa quantidade e cotação (só quando a 002 já rodou).
      if (id && cfg.tabela === 'contas' && !('moeda' in linha) && 'moeda' in (dados.contas.find((x) => x.id === id) || {}))
        Object.assign(linha, { moeda: 'BRL', quantidade: null, cotacao: null, cotacao_em: null });
      await seguro(async () => { await (id ? db.atualizar(cfg.tabela, id, linha) : db.inserir(cfg.tabela, linha)); await carregar(); aviso('Salvo.'); });
    });
    const itens = dados[cfg.tabela] || [];
    if (cfg.tabela === 'cartoes_pessoa' && dados.cartoes_pessoa === null)
      return h('div', { class: 'card' }, h('h2', {}, cfg.titulo), h('p', { class: 'alerta' }, 'Rode supabase/010_pessoa_cartao.sql no SQL Editor para definir a pessoa de cada cartão.'));
    if (cfg.tabela === 'descontos_folha' && dados.descontos_folha === null)
      return h('div', { class: 'card' }, h('h2', {}, cfg.titulo), h('p', { class: 'alerta' }, 'Rode supabase/009_descontos_folha.sql no SQL Editor para cadastrar os descontos em folha.'));
    return h('div', { class: 'card' },
      h('h2', {}, cfg.titulo), h('p', { class: 'nota' }, cfg.ajuda), cfg.aviso ? h('p', { class: 'nota' }, cfg.aviso) : null,
      cfg.tabela === 'contas' && itens.some((x) => x.moeda && x.moeda !== 'BRL') ? h('button', { type: 'button', class: 'sec', onclick: atualizarCotacoes }, 'Atualizar cotação (dólar e bitcoin)') : null,
      cfg.quadros && itens.length ? cfg.quadros(itens, (x) => itemCadastro(cfg, form, x))
        : h('ul', { class: 'lista' }, !itens.length ? h('li', { class: 'nota' }, 'Nada cadastrado.')
          : cfg.lista ? cfg.lista(itens, (x) => itemCadastro(cfg, form, x)) : itens.map((x) => itemCadastro(cfg, form, x))),
      h('details', {}, h('summary', {}, 'Adicionar'), form));
  }));
}

function itemCadastro(cfg, form, x) {
  const [txt, val] = cfg.linha(x);
  const acoes = [h('button', { type: 'button', class: 'mini', 'aria-label': 'Apagar', onclick: () => apagar(cfg.tabela, x.id) }, '✕')];
  if (cfg.tabela === 'contas') acoes.unshift(h('button', { type: 'button', class: 'mini', onclick: () => editarSaldo(x) }, 'saldo'));
  if (cfg.tabela === 'contas' || cfg.editar) acoes.unshift(h('button', { type: 'button', class: 'mini', onclick: () => editarItem(form, x, cfg) }, 'editar'));
  if (!cfg.simular) return h('li', {}, h('span', { class: 'desc' }, txt), h('strong', {}, val), ...acoes);
  const sim = h('div', { class: 'simulador', hidden: true });
  acoes.unshift(h('button', { type: 'button', class: 'mini', onclick: () => { sim.hidden = !sim.hidden; if (!sim.hidden && !sim.childNodes.length) sim.append(...simuladorDesconto(x)); } }, 'simular pagamento extra'));
  return h('li', { class: 'com-simulador' }, h('span', { class: 'desc' }, txt), h('strong', {}, val), ...acoes, sim);
}

// "Empréstimo X · parcela 26/48 em dez/26 · faltam 23 (R$ …) · termina out/28 · salário sobe em nov/28"
function linhaDesconto(x) {
  const mes = mesAtual(), g = c.progressoDesconto(x, mes);
  if (!g) return [`${x.descricao} · terminado em ${c.nomeMes(c.fimDesconto(x))} (o salário já subiu)`, c.brl(x.valor_parcela)];
  return [`${x.descricao} · parcela ${g.numero}/${g.total} em ${c.nomeMes(mes)} · faltam ${g.faltam} (${c.brl(g.restante)}) · termina ${c.nomeMes(g.ultimoMes)} · salário sobe em ${c.nomeMes(g.sobeEm)}`, c.brl(x.valor_parcela)];
}

function listaDescontos(itens, item) {
  const mes = mesAtual();
  const ativos = itens.filter((x) => c.progressoDesconto(x, mes));
  const out = itens.map(item);
  out.push(linhaTotal(`Total descontado em ${c.nomeMes(mes)}`, c.brl(c.soma2(ativos.map((x) => x.valor_parcela)))),
    linhaTotal('Total que falta descontar', c.brl(c.soma2(ativos.map((x) => c.progressoDesconto(x, mes).restante)))));
  const antigas = dados.receitas.filter(ehFimConsignadoAntigo);
  if (antigas.length) out.push(h('li', { class: 'alerta' }, `Há ${antigas.length} receita(s) antiga(s) "Fim de consignado" em Receitas. A projeção agora usa esta lista: remova-as para o aumento não contar em dobro.`));
  return out;
}

function normalizarDesconto(x) {
  x.descricao = (x.descricao || '').slice(0, 60);
  if (!x.descricao) return 'Informe a descrição.';
  if (!(Number.isInteger(x.parcela_atual) && Number.isInteger(x.total_parcelas) && x.parcela_atual >= 1 && x.total_parcelas <= 480)) return 'Parcela e total entre 1 e 480.';
  if (x.parcela_atual > x.total_parcelas) return 'A parcela não pode ser maior que o total.';
  if (!x.mes_referencia) return 'Informe o mês em que essa parcela foi descontada.';
  if (x.taxa_mensal != null && !(x.taxa_mensal > 0 && x.taxa_mensal < 20)) return 'Taxa mensal entre 0 e 20%.';
  if (x.saldo_devedor != null && !(x.saldo_devedor > 0)) return 'Saldo devedor deve ser maior que zero.';
}

// Simulador de pagamento extra. Simular não grava nada; "Salvar taxa/saldo" grava só esses três campos.
function simuladorDesconto(x) {
  const num = (attrs) => h('input', { type: 'number', inputmode: 'decimal', ...attrs });
  const extra = num({ step: '0.01', min: '0.01', 'aria-label': 'Valor extra' });
  const modo = h('select', { 'aria-label': 'O que reduzir' }, h('option', { value: 'prazo' }, 'Reduzir prazo'), h('option', { value: 'parcela' }, 'Reduzir parcela'));
  const taxa = num({ step: '0.0001', min: '0.0001', max: '19.9999', value: x.taxa_mensal ?? '' });
  const saldo = num({ step: '0.01', min: '0.01', value: x.saldo_devedor ?? '' });
  const saldoEm = h('input', { type: 'date', value: x.saldo_em ? String(x.saldo_em).slice(0, 10) : '' });
  const cdb = num({ step: '0.01', min: '0', max: '20' });
  const res = h('ul', { class: 'fatos' });
  const mes = mesAtual();
  const simular = () => {
    const r = c.simularAmortizacao(x, { extra: Number(extra.value), modo: modo.value, taxa: Number(taxa.value), saldo: Number(saldo.value), saldoEm: saldoEm.value, cdb: Number(cdb.value) }, mes);
    const li = (...t) => h('li', {}, ...t);
    const linhas = [];
    if (r.taxa != null) linhas.push(li(`Taxa ${r.origemTaxa === 'calculada' ? 'calculada pelo saldo (tabela Price)' : 'informada'}: ${(r.taxa * 100).toLocaleString('pt-BR', { maximumFractionDigits: 4 })}% a.m. · depois do desconto de ${c.nomeMes(mes)} restam ${r.n} parcelas.`),
      li(`Quitação total hoje: ${c.brl(r.quitar.valor)} · economia de juros ${c.brl(r.quitar.economia)} · salário sobe ${c.brl(x.valor_parcela)} em ${c.nomeMes(c.addMeses(mes, 1))}.`));
    if (r.erro) linhas.push(h('li', { class: 'alerta' }, r.erro));
    else if (r.modo === 'quitar') linhas.push(li(`O valor passa do saldo devedor: basta ${c.brl(r.quitar.valor)} para quitar (sobram ${c.brl(r.sobra)}). Economia ${c.brl(r.economia)}; o salário sobe ${c.brl(r.aumento)} em ${c.nomeMes(r.sobeEm)}.`));
    else if (r.modo === 'prazo') linhas.push(li(`Reduzir prazo: mesma parcela (${c.brl(x.valor_parcela)}), ${r.novoN} parcelas em vez de ${r.n} (total ${r.novoTotal}) · ${r.evitadas} a menos · termina ${c.nomeMes(r.terminaEm)} em vez de ${c.nomeMes(r.ultimoMesOriginal)}.`),
      li(`Juros economizados: ${r.evitadas} × ${c.brl(x.valor_parcela)} − ${c.brl(r.extra)} = ${c.brl(r.economia)} · na projeção, o salário sobe em ${c.nomeMes(r.sobeEm)}.`));
    else linhas.push(li(`Reduzir parcela: mesmo prazo (termina ${c.nomeMes(r.terminaEm)}), nova parcela ${c.brl(r.novaParcela)} · a renda mensal sobe ${c.brl(r.aumentoJa)} já em ${c.nomeMes(r.aumentoJaEm)} e o resto (${c.brl(r.novaParcela)}) em ${c.nomeMes(r.sobeEm)}.`),
      li(`Juros economizados: ${c.brl(r.economia)}.`));
    if (!r.erro && r.comparacao) {
      const k = r.comparacao;
      linhas.push(li(`Comparação (só informação): ${c.brl(r.extra)} a ${(k.taxa * 100).toLocaleString('pt-BR')}% a.m. por ${k.meses} meses renderia ${c.brl(k.rendimento)} · juros economizados ${c.brl(k.juros)} · diferença (juros − rendimento) ${c.brl(k.diferenca)}. Não considera imposto sobre o rendimento.`));
    }
    res.replaceChildren(...linhas);
  };
  const salvar = async () => {
    const campos = { taxa_mensal: taxa.value === '' ? null : Number(taxa.value), saldo_devedor: saldo.value === '' ? null : Number(saldo.value), saldo_em: saldoEm.value || null };
    if (campos.taxa_mensal != null && !(campos.taxa_mensal > 0 && campos.taxa_mensal < 20)) { aviso('Taxa mensal entre 0 e 20%.', 'atencao'); return; }
    if (campos.saldo_devedor != null && !(campos.saldo_devedor > 0)) { aviso('Saldo devedor deve ser maior que zero.', 'atencao'); return; }
    await seguro(async () => { await db.atualizar('descontos_folha', x.id, campos); await carregar(); aviso('Taxa/saldo salvos.'); });
  };
  return [h('div', { class: 'linha' },
    h('label', {}, 'Valor extra (R$)', extra), h('label', {}, 'Reduzir', modo),
    h('label', {}, 'Taxa mensal (%)', taxa), h('label', {}, 'ou saldo devedor (R$)', saldo), h('label', {}, 'Saldo em', saldoEm),
    h('label', {}, 'Comparar com aplicação a (% a.m.)', cdb)),
  h('button', { type: 'button', onclick: simular }, 'Simular'), ' ', h('button', { type: 'button', class: 'sec', onclick: salvar }, 'Salvar taxa/saldo'),
  h('p', { class: 'nota' }, 'Simular não grava nada. O app informa, não recomenda.'), res];
}
const linhaTotal = (txt, val, cls = 'total') => h('li', { class: cls }, h('span', { class: 'desc' }, txt), val == null ? null : h('strong', {}, val));
const mesAtual = () => c.mesDe(c.hojeEfetivo(dados));

// Saldo esperado (informativo): saldo informado − saídas lançadas com esta conta depois da data do saldo.
function esperadoConta(x) {
  if (x.tipo !== 'corrente' || (x.moeda && x.moeda !== 'BRL') || !x.atualizado_em) return '';
  const e = c.saldoEsperado(x, dados.lancamentos);
  return ` · informado em ${dataBR(e.desde)} · esperado hoje ${c.brl(e.esperado)} (diferença ${c.brl(-e.saidas)}: saídas lançadas nesta conta desde então)`;
}

// Compromissos agrupados por pessoa, com subtotal; total recorrente do mês e % da renda recorrente; pontuais do mês à parte.
function listaCompromissos(itens, item) {
  const mes = mesAtual();
  const t = c.totaisCompromissos(itens, mes);
  const renda = c.receitasMes(c.noFoco(dados).receitas.filter((r) => r.recorrente), mes);
  const aParte = (g) => g.pessoa !== c.SEM_PESSOA && !c.ehDoFoco(dados, g);
  const out = [];
  for (const g of t.grupos) out.push(h('li', { class: 'grupo' }, h('span', { class: 'desc' }, g.pessoa, aParte(g) ? h('span', { class: 'selo' }, 'à parte') : null), h('strong', {}, c.brl(g.subtotal))), ...g.itens.map(item));
  const seu = c.soma2(t.grupos.filter((g) => !aParte(g)).map((g) => g.subtotal));
  const rotulo = c.pessoaFoco(dados) ? 'Total mensal recorrente (seu)' : 'Total mensal recorrente';
  out.push(linhaTotal(`${rotulo} em ${c.nomeMes(mes)}` + (renda > 0 ? ` · ${c.pct(seu / renda)} da renda recorrente` : ''), c.brl(seu)));
  if (seu !== t.recorrente) out.push(linhaTotal(`Total mensal recorrente de todos em ${c.nomeMes(mes)}`, c.brl(t.recorrente)));
  if (t.pontuais.itens.length) out.push(linhaTotal(`Pontuais de ${c.nomeMes(mes)} (faturas, boletos únicos)`, null, 'grupo'), ...t.pontuais.itens.map(item), linhaTotal('Total pontual do mês', c.brl(t.pontuais.total)));
  if (t.outros.length) out.push(h('li', {}, h('details', {}, h('summary', {}, `Outros meses (${t.outros.length})`), h('ul', { class: 'lista' }, t.outros.map(item)))));
  return out;
}

// A pessoa fica no título do quadro. "Loja · Bradesco 0000 · 6x de R$ 416,66 · próxima 3/6 em jan/27 · faltam 4 (R$ 1.666,64) · termina abr/27"
function linhaParcela(x) {
  const g = c.progressoParcela(x, mesAtual());
  const ini = [x.descricao, x.cartao].filter(Boolean).join(' · ');
  if (!g) return [`${ini} · terminada`, c.brl(x.valor_parcela)];
  const desc = h('span', {}, `${ini} · ${g.total ? g.total + 'x' : 'parcela'} de ${c.brl(x.valor_parcela)} · próxima ${g.numero ? g.numero + '/' + g.total + ' ' : ''}em ${c.nomeMes(g.proximoMes)}` +
    ` · faltam ${g.faltam} (${c.brl(g.restante)}) · termina ${c.nomeMes(g.ultimoMes)}`, g.ultima ? h('span', { class: 'ultima' }, ' · última parcela') : null);
  return [desc, c.brl(x.valor_parcela)];
}

// Parcelas: só as que não terminaram; um quadro por pessoa (alfabética, "Sem pessoa" por último), agrupado por cartão
// e ordenado pela que termina primeiro; rodapé com os totais da pessoa; no fim, o total geral.
function quadrosParcelas(itens, item) {
  const mes = mesAtual();
  const ativas = itens.filter((x) => c.progressoParcela(x, mes));
  if (!ativas.length) return h('ul', { class: 'lista' }, h('li', { class: 'nota' }, 'Nenhuma parcela em andamento.'));
  const prox = c.nomeMes(c.addMeses(mes, 1));
  const ultimo = (x) => c.progressoParcela(x, mes).ultimoMes;
  // Mesmas chaves de c.totaisParcelas (pessoa com trim, cartão sem), para achar o subtotal do cartão.
  const agrupar = (lista, chave) => lista.reduce((m, x) => { (m[chave(x)] ||= []).push(x); return m; }, {});
  const ordem = (vazio) => ([a], [b]) => (a === vazio) - (b === vazio) || a.localeCompare(b, 'pt-BR');
  const rodape = (nome, t) => [
    linhaTotal(`${nome} · parcelas de ${prox}: ${c.brl(t.geral.proximoMes)} · terminam nos próximos 3 meses: ${t.geral.terminam}`, `falta ${c.brl(t.geral.restante)}`),
    ...t.alivio.map((a) => h('li', { class: 'nota' }, `Em ${c.nomeMes(a.mes)} deixam de sair ${c.brl(a.valor)}.`))];
  const quadros = Object.entries(agrupar(ativas, (x) => (x.pessoa || '').trim() || c.SEM_PESSOA)).sort(ordem(c.SEM_PESSOA)).map(([pessoa, doPessoa]) => {
    const t = c.totaisParcelas(doPessoa, mes);
    const linhas = Object.entries(agrupar(doPessoa, (x) => x.cartao || 'Sem cartão')).sort(ordem('Sem cartão')).flatMap(([cartao, xs]) => [
      linhaTotal(`${cartao} · ${prox}`, c.brl(t.porCartao[cartao].proximoMes), 'grupo'),
      ...xs.sort((a, b) => ultimo(a).localeCompare(ultimo(b))).map(item)]);
    const aParte = pessoa !== c.SEM_PESSOA && !c.ehDoFoco(dados, { pessoa });
    return h('div', { class: 'card' }, h('h3', {}, `Parcelas · ${pessoa}`, aParte ? h('span', { class: 'selo' }, 'à parte') : null), h('ul', { class: 'lista' }, ...linhas, ...rodape('Total', t)));
  });
  if (!c.pessoaFoco(dados)) return [...quadros, h('ul', { class: 'lista' }, ...rodape('Total geral', c.totaisParcelas(ativas, mes)))];
  const suas = ativas.filter((x) => c.ehDoFoco(dados, x));
  return [...quadros, h('ul', { class: 'lista' }, ...rodape('Total geral (seu)', c.totaisParcelas(suas, mes)),
    ...(suas.length !== ativas.length ? rodape('Total geral de todos', c.totaisParcelas(ativas, mes)) : []))];
}

// Valida e completa uma conta antes de gravar. Devolve a mensagem de erro, ou nada.
function normalizarConta(x) {
  if (!c.MOEDAS.includes(x.moeda)) return 'Moeda inválida.';
  if (x.moeda === 'BRL') {
    if (!(x.saldo != null && isFinite(x.saldo) && x.saldo >= -9999999 && x.saldo <= 99999999)) return 'Informe o saldo em R$.';
    delete x.moeda; delete x.quantidade; delete x.cotacao; delete x.cotacao_em; // padrão do banco (BRL); funciona mesmo sem a 002
  } else {
    if (!(x.quantidade >= 0 && x.quantidade < 1e9)) return 'Informe a quantidade.';
    if (!(x.cotacao > 0 && x.cotacao < 1e8)) return 'Informe a cotação em R$.';
    Object.assign(x, { tipo: 'investimento', saldo: c.saldoEmReais(x.quantidade, x.cotacao), cotacao_em: x.cotacao_em || c.hojeISO() });
  }
  if (!(x.saldo >= -9999999 && x.saldo <= 99999999)) return 'Saldo fora da faixa.';
  x.atualizado_em = c.hojeISO();
}

// Abre o formulário preenchido com o item; ao salvar, atualiza em vez de criar.
function editarItem(form, x, cfg) {
  form.dataset.editando = x.id;
  for (const [k, , tipo] of cfg.campos) {
    const el = form.elements[k];
    if (tipo === 'bool') { el.checked = !!x[k]; continue; }
    const v = tipo === 'month' ? dataParaMes(x[k]) : k === 'moeda' ? x.moeda || 'BRL' : String(x[k] ?? '');
    // Valor antigo fora da lista (ex.: categoria 'Contas', padrão do banco): acrescenta a opção para não se perder.
    if (el.tagName === 'SELECT' && v && ![...el.options].some((o) => o.value === v)) el.append(new Option(v, v));
    el.value = v;
  }
  form.querySelector('button[type=submit]').textContent = `Salvar ${x.nome || x.descricao || 'final ' + x.cartao_final}`;
  const det = form.closest('details'); det.open = true; det.scrollIntoView({ block: 'nearest' });
}

const numBR = (v) => Number(String(v).trim().replace(/\./g, '').replace(',', '.'));
async function editarSaldo(conta) {
  const estrangeira = conta.moeda && conta.moeda !== 'BRL';
  const v = prompt(estrangeira ? `Cotação de 1 ${conta.moeda} em R$ (${conta.nome}):` : `Novo saldo de ${conta.nome} (R$):`, String(estrangeira ? conta.cotacao : conta.saldo).replace('.', ','));
  if (v == null) return;
  const n = numBR(v);
  const campos = estrangeira ? { cotacao: n, cotacao_em: null } : { moeda: 'BRL', saldo: n };
  const erro = normalizarConta({ ...conta, ...campos });
  if (erro || !isFinite(n)) { aviso(erro || 'Valor inválido.', 'atencao'); return; }
  const x = { ...conta, ...campos }; normalizarConta(x);
  await seguro(async () => { await db.atualizar('contas', conta.id, { saldo: x.saldo, cotacao: x.cotacao, cotacao_em: x.cotacao_em, atualizado_em: x.atualizado_em }); await carregar(); aviso('Saldo atualizado.'); });
}

// Cotação automática (opcional): uma única API pública, sem chave e sem dado do usuário na requisição.
// Se falhar, a cotação manual (botão "saldo") continua funcionando.
const URL_COTACAO = 'https://economia.awesomeapi.com.br/json/last/USD-BRL,BTC-BRL';
async function atualizarCotacoes() {
  const alvo = dados.contas.filter((x) => x.moeda && x.moeda !== 'BRL');
  if (!alvo.length) { aviso('Nenhuma conta em dólar ou bitcoin.', 'atencao'); return; }
  let cot;
  try {
    const r = await fetch(URL_COTACAO, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    cot = c.cotacoesDaApi(r.ok ? await r.json() : null);
  } catch { cot = {}; }
  if (!alvo.some((x) => cot[x.moeda])) { aviso('Não consegui buscar a cotação. Informe manualmente no botão "saldo".', 'atencao'); return; }
  await seguro(async () => {
    for (const x of alvo) if (cot[x.moeda]) {
      await db.atualizar('contas', x.id, { cotacao: cot[x.moeda], cotacao_em: c.hojeISO(), saldo: c.saldoEmReais(x.quantidade, cot[x.moeda]), atualizado_em: c.hojeISO() });
    }
    await carregar(); aviso('Cotações atualizadas.');
  });
}

function preencherConfig() {
  const f = $('#form-config');
  f.meta_poupanca.value = dados.config?.meta_poupanca ?? 0;
  f.gasto_variavel_previsto.value = dados.config?.gasto_variavel_previsto ?? 0;
  f.saldo_inicial.value = dados.config?.saldo_inicial ?? 0;
  f.mes_inicio.value = dados.config?.mes_inicio ? String(dados.config.mes_inicio).slice(0, 7) : c.mesDe(c.hojeISO());
  f.nome_pix.value = dados.config?.nome_pix ?? '';
  f.pessoa_foco.value = dados.config?.pessoa_foco ?? '';
}
$('#usar-correntes').addEventListener('click', () => {
  const correntes = dados.contas.filter((x) => x.tipo === 'corrente' && (x.moeda || 'BRL') === 'BRL');
  $('#form-config').saldo_inicial.value = c.soma2(correntes.map((x) => x.saldo));
  aviso(`Soma de ${correntes.length} conta(s)-corrente(s) em reais. Clique em Salvar para confirmar.`);
});
$('#form-config').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const campos = { meta_poupanca: Number(f.meta_poupanca.value) || 0, gasto_variavel_previsto: Number(f.gasto_variavel_previsto.value) || 0, saldo_inicial: Number(f.saldo_inicial.value) || 0, mes_inicio: f.mes_inicio.value + '-01', updated_at: new Date().toISOString() };
  const nomePix = f.nome_pix.value.replace(/\s+/g, ' ').trim().slice(0, 60);
  // nome_pix só existe depois da 007: sem ela, não manda a coluna (o resto das preferências continua salvando).
  const temColuna = !!dados.config && 'nome_pix' in dados.config;
  if (nomePix && dados.config && !temColuna) { aviso('Rode supabase/007_extrato.sql no SQL Editor para guardar o nome do Pix.', 'atencao'); return; }
  if (temColuna || nomePix) campos.nome_pix = nomePix.length >= 3 ? nomePix : null;
  // pessoa_foco só existe depois da 010: mesma regra do nome do Pix.
  const foco = f.pessoa_foco.value.replace(/\s+/g, ' ').trim().slice(0, 30);
  const temFoco = !!dados.config && 'pessoa_foco' in dados.config;
  if (foco && dados.config && !temFoco) { aviso('Rode supabase/010_pessoa_cartao.sql no SQL Editor para escolher de quem é o controle.', 'atencao'); return; }
  if (temFoco || foco) campos.pessoa_foco = foco || null;
  await seguro(async () => {
    await db.salvarConfig(campos);
    await carregar(); aviso('Preferências salvas.');
  });
});

// ---------------- Celular (SMS do cartão) ----------------
// O token nasce aqui no navegador e aparece UMA vez. Só o SHA-256 dele vai para o banco (via RLS, como dono).
$('#sms-url').textContent = `${SUPABASE_URL}/functions/v1/sms`;
const dataHora = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function renderSms() {
  const ds = dados.dispositivos;
  $('#form-sms').hidden = ds === null;
  $('#sms-lista').replaceChildren(...(ds === null ? [h('li', { class: 'nota atencao' }, 'Rode supabase/005_sms_cartao.sql no SQL Editor para usar.')]
    : ds.length ? ds.map((d) => h('li', {},
      h('span', { class: 'desc' }, d.nome, h('small', {}, ` criado ${dataHora(d.created_at)} · último uso ${dataHora(d.ultimo_uso)}` + (d.revogado_em ? ` · revogado ${dataHora(d.revogado_em)}` : ''))),
      d.revogado_em ? null : h('button', { type: 'button', class: 'mini', onclick: () => revogarSms(d) }, 'Revogar')))
      : [h('li', { class: 'nota' }, 'Nenhum celular cadastrado.')]));
}

$('#form-sms').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const nome = ev.target.nome.value.trim().slice(0, 40);
  if (!nome) return;
  const b = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ok = await seguro(async () => { await db.inserir('sms_dispositivos', { nome, token_hash: await sha256(token) }); await carregar(); return true; });
  if (!ok) return;
  const caixa = $('#sms-token');
  caixa.replaceChildren(
    h('p', { class: 'alerta' }, 'Guarde agora, ele não será mostrado de novo. Cole no MacroDroid: Authorization: Bearer <token>.'),
    h('p', {}, h('code', {}, token)),
    h('button', { type: 'button', class: 'sec', onclick: () => navigator.clipboard.writeText(token).then(() => aviso('Token copiado.'), () => aviso('Não consegui copiar: selecione e copie à mão.', 'atencao')) }, 'Copiar'),
    h('button', { type: 'button', class: 'sec', onclick: () => { caixa.replaceChildren(); caixa.hidden = true; } }, 'Já guardei'));
  caixa.hidden = false;
});

async function revogarSms(d) {
  if (!confirm(`Revogar o token de "${d.nome}"? O celular para de lançar na hora.`)) return;
  await seguro(async () => { await db.atualizar('sms_dispositivos', d.id, { revogado_em: new Date().toISOString() }); await carregar(); aviso('Token revogado.'); });
}

// ---------------- Importar PDF ----------------
// O PDF é lido aqui, no navegador. Só as linhas confirmadas vão para o Supabase.
let semMigracao = false;
const fi = $('#form-importar');
const NOMES_TIPO = { fatura_bradesco: 'Fatura Bradesco', fatura_nubank: 'Fatura Nubank', contracheque: 'Contracheque', extrato_bradesco: 'Extrato Bradesco (CSV)' };
const dataBR = (iso) => iso.split('-').reverse().join('/');
const LEITORES = {};

fi.arquivo.addEventListener('change', () => { $('#campo-senha').hidden = true; fi.senha.value = ''; $('#revisao').replaceChildren(); });
fi.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const arquivo = fi.arquivo.files[0];
  const btn = fi.querySelector('button');
  if (!arquivo || btn.disabled) return;
  if (g.emGravacao()) { aviso('Aguarde a gravação terminar.', 'atencao'); return; }
  const senha = fi.senha.value;
  fi.senha.value = ''; // a senha só vive nesta chamada
  btn.disabled = true;
  $('#revisao').replaceChildren(h('p', { class: 'nota' }, 'Lendo o arquivo…'));
  try {
    if (semMigracao) throw new Error('Rode supabase/002_evolucao.sql no SQL Editor antes de importar.');
    let tipo = fi.tipo.value, conteudo, texto;
    if (tipo === 'extrato_bradesco' || /\.csv$/i.test(arquivo.name)) {
      // CSV: lido aqui como bytes (ISO-8859-1, quebras só CR) e nunca sai do navegador.
      if (arquivo.size > MAX_BYTES) throw new Error('Arquivo grande demais (máx. 10 MB).');
      tipo = 'extrato_bradesco';
      conteudo = texto = decodificar(new Uint8Array(await arquivo.arrayBuffer()));
    } else {
      // Contracheque: só a página 1. As páginas 2 e 3 (memória de cálculo, com dependentes) nem são extraídas.
      const paginas = await lerPdf(arquivo, senha, (pag1) => {
        tipo = tipo || detectarTipo(textoDe(pag1));
        return tipo === 'contracheque' ? 1 : 20;
      });
      $('#campo-senha').hidden = true;
      conteudo = paginas.flat();
      texto = textoDe(conteudo);
    }
    if (!tipo || !LEITORES[tipo]) throw new Error('Não reconheci o tipo do documento. Escolha o tipo e tente de novo.');
    const hash = await sha256(tipo + '\n' + texto);
    if (dados.importacoes.some((i) => i.hash === hash)) throw new Error('Este arquivo já foi importado.');
    LEITORES[tipo](conteudo, hash);
  } catch (e) {
    if (e.message === 'SENHA' || e.message === 'SENHA_ERRADA') {
      $('#campo-senha').hidden = false; fi.senha.focus();
      $('#revisao').replaceChildren(h('p', { class: 'nota atencao' }, e.message === 'SENHA' ? 'Este PDF tem senha. Digite a senha e clique em Ler arquivo.' : 'Senha incorreta.'));
    } else $('#revisao').replaceChildren(h('div', { class: 'card' }, h('p', { class: 'ruim' }, e.message || 'Erro ao ler o arquivo.')));
  } finally { btn.disabled = false; }
});

function caixaErros(erros, extra) {
  return h('div', { class: 'card' }, h('h2', {}, 'Não dá para importar'),
    h('ul', { class: 'fatos ruim' }, erros.map((e) => h('li', {}, e))), extra,
    h('p', { class: 'nota' }, 'Nada foi gravado. Se o arquivo estiver certo, o layout pode ter mudado e o leitor precisa de ajuste.'));
}

function concluido(msg) {
  $('#revisao').replaceChildren(h('div', { class: 'card' }, h('p', { class: 'ok' }, msg)));
  fi.reset(); aviso(msg);
}

// Grava pelo módulo gravar.js (trava + hash conferido no servidor antes de inserir). O botão "Ler PDF"
// fica desabilitado durante a gravação, para não abrir outra revisão no meio.
async function gravar(fn) {
  const lerBtn = fi.querySelector('button');
  lerBtn.disabled = true;
  try { return await seguro(async () => { await fn(); await carregar(); return true; }); }
  finally { lerBtn.disabled = false; }
}
const gravarImportacao = (registro, criar, ajustar) => gravar(() => g.gravarImportacao(db, registro, criar, ajustar));

const ACAO = { lancamento: 'Gasto no dia da compra', parcela: 'Vira parcela', na_fatura: 'Entra no compromisso da fatura (compra antes do início)', credito: 'Crédito/estorno: não é gravado', ignorar: 'Ignorada (fatura antes do início do controle)' };

LEITORES.fatura_bradesco = (linhas, hash) => revisarFatura(lerFaturaBradesco(linhas), hash);
LEITORES.fatura_nubank = (linhas, hash) => revisarFatura(lerFaturaNubank(linhas), hash);

function revisarFatura(f, hash) {
  const resumo = h('ul', { class: 'fatos' },
    h('li', {}, `${NOMES_TIPO[f.tipo]} · vencimento ${f.vencimento ? dataBR(f.vencimento) : '—'} · total ${c.brl(f.total)}`),
    f.saldoAnterior || f.pagamentos ? h('li', {}, `Saldo anterior ${c.brl(f.saldoAnterior)} e pagamentos ${c.brl(f.pagamentos)}: entram só na conferência, nunca como gasto.`) : null,
    h('li', {}, `Soma dos lançamentos ${c.brl(f.conferencia.somaItens)} · esperado ${c.brl(f.conferencia.esperado)} · diferença ${c.brl(f.conferencia.diferenca)}`));
  if (f.erros.length) { $('#revisao').replaceChildren(caixaErros(f.erros, resumo)); return; }

  const p = planoFatura(f, dados);
  const linhas = p.linhas.map((l) => {
    const cat = h('select', { 'aria-label': 'Categoria' }, c.CATEGORIAS.map((k) => h('option', { value: k, selected: k === l.categoria }, k)));
    cat.addEventListener('change', () => { l.categoria = cat.value; if (l.parcelaNova) l.parcelaNova.categoria = cat.value; });
    let acao = ACAO[l.acao] + (l.parcela ? ` (parcela ${l.parcela.k}/${l.parcela.n})` : '');
    if (l.jaSms) acao = 'Já lançada pelas mensagens: não será gravada de novo' + (l.parcela ? ` (parcela ${l.parcela.k}/${l.parcela.n})` : '');
    else if (l.parcelaNova) acao += ` · ${l.parcelaNova.quantidade}x a partir de ${c.nomeMes(c.mesDe(l.parcelaNova.primeiro_mes))}` + (l.parcelaExistente ? ' · parcela já cadastrada, será atualizada' : '');
    else if (l.parcelaExistente) acao += ' · era a última: remove a cadastrada';
    let escolha = null;
    if (l.duplicata && !l.jaSms) {
      escolha = h('select', { 'aria-label': 'Qual manter' }, h('option', { value: 'meu' }, 'Manter o já lançado'), h('option', { value: 'importado' }, 'Manter o importado'));
      escolha.addEventListener('change', () => { l.manter = escolha.value; });
    }
    return h('tr', { class: l.duplicata || l.jaSms ? 'dup' : null },
      h('td', {}, dataBR(l.data).slice(0, 5)),
      h('td', {}, l.descricao, l.duplicata ? h('small', {}, `Parecido com: ${dataBR(l.duplicata.data)} ${l.duplicata.descricao || l.duplicata.categoria} ${c.brl(l.duplicata.valor)}${l.duplicata.origem === 'whatsapp' ? ' (via WhatsApp)' : ''}`) : null),
      h('td', { class: 'd' }, c.brl(l.valor)),
      h('td', {}, l.cartao.replace(/^\S+ final /, '')),
      h('td', {}, l.acao === 'lancamento' || l.parcelaNova ? cat : '—'),
      h('td', {}, acao, escolha));
  });
  const criarFatura = h('input', { type: 'checkbox', checked: true });
  const blocoFatura = p.compromisso
    ? h('label', { class: 'check' }, criarFatura, `Criar compromisso "${p.compromisso.descricao}" de ${c.brl(p.compromisso.valor)} em ${c.nomeMes(c.mesDe(p.compromisso.mes))}` +
      (p.compromissoExistente ? ' (atualiza o que já existe)' : '') + '. Desmarque se esta fatura já foi paga.')
    : h('p', { class: 'nota' }, 'Nenhum compromisso de fatura será criado (todas as compras são do início do controle em diante e já contam como gasto ou parcela, ou a fatura vence antes do início).');
  const m = p.possivelManual;
  const alertaManual = m ? h('p', { class: 'alerta' }, `Atenção: já existe o compromisso pontual "${m.descricao}" de ${c.brl(m.valor)} em ${c.nomeMes(c.mesDe(m.mes))}, com valor parecido e mês igual ou depois deste vencimento. Esta fatura provavelmente já foi cadastrada à mão: apague um dos dois ou desmarque o compromisso abaixo.`) : null;
  const btn = h('button', { type: 'button' }, 'Confirmar importação');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    if (await gravarFatura(f, p, hash, criarFatura.checked)) concluido('Fatura importada.');
    else btn.disabled = false;
  });
  $('#revisao').replaceChildren(h('div', { class: 'card revisao' }, h('h2', {}, 'Revisar antes de gravar'), resumo,
    h('div', { class: 'tabela' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Data', 'Descrição', 'Valor', 'Cartão', 'Categoria', 'O que acontece'].map((t, i) => h('th', { class: i === 2 ? 'd' : null }, t)))),
      h('tbody', {}, linhas))),
    alertaManual, blocoFatura, btn));
}

function gravarFatura(f, p, hash, criarFatura) {
  const comp = p.compromisso && criarFatura ? p.compromisso : null;
  const gv = gravacoesFatura(p);
  return gravarImportacao({ hash, tipo: f.tipo, competencia: f.competencia + '-01', total: f.total }, async (id) => {
    const novos = gv.lancamentos.map((x) => ({ ...x, importacao_id: id }));
    if (novos.some((n) => !(n.valor > 0 && n.valor < 1000000) || !c.CATEGORIAS.includes(n.categoria))) throw new Error('Linha com valor ou categoria inválidos.');
    if (novos.length) await db.inserir('lancamentos', novos);
    const parcNovas = gv.parcelas.map((x) => ({ ...x, importacao_id: id }));
    if (parcNovas.length) await db.inserir('parcelas', parcNovas);
    if (comp && !p.compromissoExistente) await db.inserir('compromissos', { ...comp, importacao_id: id });
  }, async () => {
    for (const u of gv.atualizarParcelas) await db.atualizar('parcelas', u.id, u.campos);
    for (const id of gv.apagarParcelas) await db.apagar('parcelas', id);
    for (const id of gv.apagarLancamentos) await db.apagar('lancamentos', id);
    if (p.compromissoExistente) await (comp ? db.atualizar('compromissos', p.compromissoExistente, { valor: comp.valor }) : db.apagar('compromissos', p.compromissoExistente));
  });
}

// ---------------- Contracheque ----------------
const CLASSE = { recorrente: 'Todo mês', pontual: 'Pontual', consignado: 'Consignado' };
LEITORES.contracheque = (linhas, hash) => revisarContracheque(lerContracheque(linhas), hash);

function revisarContracheque(cc, hash) {
  const t = cc.totais, k = cc.conferencia;
  const resumo = h('ul', { class: 'fatos' },
    h('li', {}, `Contracheque ${cc.competencia ? c.nomeMes(cc.competencia) : '—'} · ${cc.folha.toLowerCase()}` + (cc.credito ? ` · crédito em ${dataBR(cc.credito)}` : '')),
    h('li', {}, `Bruto ${c.brl(t.bruto)} − descontos ${c.brl(t.descontos)} = líquido ${c.brl(t.liquido)}`),
    h('li', {}, `Conferência: remunerações ${c.brl(k.somaRem)} (dif. ${c.brl(k.difBruto)}) · descontos ${c.brl(k.somaDes)} (dif. ${c.brl(k.difDescontos)}) · líquido (dif. ${c.brl(k.difLiquido)})`));
  if (cc.erros.length) { $('#revisao').replaceChildren(caixaErros(cc.erros, resumo)); return; }

  const a = analisar(cc);
  const itens = planoContracheque(cc, a, dados);
  const tabela = h('div', { class: 'tabela' }, h('table', {},
    h('thead', {}, h('tr', {}, ['Rubrica', 'Remuneração', 'Desconto', 'Tipo'].map((x, i) => h('th', { class: i === 1 || i === 2 ? 'd' : null }, x)))),
    h('tbody', {}, cc.rubricas.map((r) => h('tr', {},
      h('td', {}, r.descricao),
      h('td', { class: 'd' }, r.lado === 'remuneracao' ? c.brl(r.valor) : ''),
      h('td', { class: 'd' }, r.lado === 'desconto' ? c.brl(r.valor) : ''),
      h('td', {}, CLASSE[r.classe] + (r.classe === 'consignado' ? ` ${r.prazo.n}/${r.prazo.m}` : '')))))));

  const rotulo = (i) => {
    if (i.id === 'salario') {
      const v = i.atualizar ? i.atualizar.campos.valor : i.criar.valor;
      return `Receita recorrente "Salário (líquido)": ${c.brl(v)} a partir de ${c.nomeMes(c.addMeses(cc.competencia, 1))}` +
        (i.atualizar ? ` (troca o valor de "${i.atual.descricao}")` : i.encerrar ? ` (a atual, "${i.atual.descricao}" de ${c.brl(i.valorAnterior)}, termina em ${c.nomeMes(cc.competencia)})` : '');
    }
    if (i.id.startsWith('outroSalario')) return `Encerrar outro salário cadastrado "${i.atual.descricao}" de ${c.brl(Number(i.atual.valor))} em ${c.nomeMes(cc.competencia)} (senão a renda soma em dobro)`;
    if (i.id === 'folha') return `Receita pontual "${i.criar.descricao}": ${c.brl(i.criar.valor)} em ${c.nomeMes(c.mesDe(i.criar.mes))}`;
    if (i.id.startsWith('extra')) return `Receita pontual "${i.criar.descricao}": ${c.brl(i.criar.valor)} (líquido estimado) em ${c.nomeMes(c.mesDe(i.criar.mes))}`;
    if (i.id.startsWith('fimAntigo')) return `Remover a receita antiga "${i.atual.descricao}" de ${c.brl(Number(i.atual.valor))} (a projeção agora usa os descontos em folha; mantida, o aumento conta em dobro)`;
    const k = i.consignado;
    return `Desconto em folha "${k.descricao.slice(0, 60)}" ${c.brl(k.valor)}: ${i.criar ? 'cadastrar' : `atualizar (era ${i.atual.parcela_atual}/${i.atual.total_parcelas} em ${c.nomeMes(c.mesDe(i.atual.mes_referencia))})`} parcela ${k.n}/${k.m} em ${c.nomeMes(cc.competencia)} · salário sobe em ${c.nomeMes(c.addMeses(k.ultimoMes, 1))}. Não vira gasto.`;
  };
  const renda = h('p', { class: 'formula' });
  const mostrarRenda = () => {
    const r = rendaAntesDepois(dados.receitas, itens, c.addMeses(cc.competencia, 1), dados.descontos_folha);
    renda.textContent = `Renda total de ${c.nomeMes(r.mes)}: antes ${c.brl(r.antes)} → depois ${c.brl(r.depois)}`;
    renda.className = 'formula' + (r.depois > r.antes * 1.3 && r.antes > 0 ? ' alerta' : '');
  };
  mostrarRenda();
  const caixas = itens.map((i) => {
    const cb = h('input', { type: 'checkbox', checked: i.marcado });
    const txt = h('span', {}, rotulo(i));
    cb.addEventListener('change', () => { i.marcado = cb.checked; mostrarRenda(); });
    const caixa = h('label', { class: 'check' }, cb, txt);
    if (i.id !== 'folha') return caixa;
    // Folha extra: receita pontual no mês do crédito, que dá para mudar antes de gravar.
    const mes = h('input', { type: 'month', value: c.mesDe(i.criar.mes), required: true, 'aria-label': 'Mês do crédito' });
    mes.addEventListener('change', () => { if (/^\d{4}-\d{2}$/.test(mes.value)) { i.criar.mes = mes.value + '-01'; txt.textContent = rotulo(i); } });
    return h('div', {}, caixa, h('label', {}, (a.creditoEstimado ? 'Data Crédito vazia: usei o mês seguinte à competência. ' : '') + 'Mês do crédito ', mes),
      h('p', { class: 'nota' }, 'Folha extra: não altera a receita recorrente do salário.'));
  });

  const info = h('ul', { class: 'fatos' },
    h('li', {}, `Líquido deste mês: ${c.brl(t.liquido)}.`),
    a.normal ? h('li', {}, 'Líquido que se repete = líquido − remunerações pontuais + descontos pontuais + IR estimado das pontuais:',
      h('div', { class: 'formula' }, a.formula), h('div', { class: 'formula' }, `IR estimado = (pontuais tributáveis − previdência pontual) × alíquota = ${a.formulaIR}`)) : null,
    a.consignados.length && dados.descontos_folha === null ? h('li', { class: 'alerta' }, 'Rode supabase/009_descontos_folha.sql para guardar os consignados em "Descontos em folha".') : null,
    a.consignados.length ? h('li', {}, 'Consignados (já descontados no líquido: nunca viram gasto ou compromisso): ',
      a.consignados.map((x) => h('small', {}, `${x.descricao} ${c.brl(x.valor)} · parcela ${x.n}/${x.m} · última em ${c.nomeMes(x.ultimoMes)}`))) : null,
    a.plano.mensalidade || a.plano.coparticipacao ? h('li', {}, `Plano de saúde: mensalidade ${c.brl(a.plano.mensalidade)} + coparticipação ${c.brl(a.plano.coparticipacao)} − auxílio-saúde ${c.brl(a.plano.auxilio)} = custo líquido ${c.brl(a.plano.liquido)}.`) : null,
    cc.margem.base != null ? h('li', { class: 'nota' }, `Margem consignável (informativo): base ${c.brl(cc.margem.base)}, empréstimos ${c.brl(cc.margem.emprestimos)}, disponível ${c.brl(cc.margem.disponivel)}.`) : null);

  const btn = h('button', { type: 'button' }, 'Confirmar importação');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    if (await gravarContracheque(cc, itens, hash)) concluido('Contracheque importado.');
    else btn.disabled = false;
  });
  $('#revisao').replaceChildren(h('div', { class: 'card revisao' }, h('h2', {}, 'Revisar antes de gravar'), resumo, tabela, info,
    h('p', { class: 'nota' }, 'O que será gravado (desmarque o que não quiser):'), caixas, renda, btn));
}

const gravarContracheque = (cc, itens, hash) => gravar(() => g.gravarContracheque(db, cc, itens, hash));

// ---------------- Extrato Bradesco (CSV) ----------------
const NOME_CLASSE = { gasto: 'Gasto', pagamento_fatura: 'Pagamento de fatura', transferencia_propria: 'Transferência própria', receita: 'Receita', rendimento: 'Rendimento' };
const NOTA_CLASSE = { pagamento_fatura: 'já está nos compromissos/parcelas', transferencia_propria: 'entre contas suas: não é gasto', receita: 'só informação (receitas ficam em Receitas)', rendimento: 'ignorado' };
const NOTA_STATUS = { antes: 'antes do início do controle', ja_importado: 'já importado', repetido: 'repetido neste arquivo' };
LEITORES.extrato_bradesco = (texto, hash) => revisarExtrato(lerExtratoBradesco(texto), hash);

function revisarExtrato(ex, hash) {
  if (ex.erros.length) { $('#revisao').replaceChildren(caixaErros(ex.erros)); return; }
  if (dados.config && !('nome_pix' in dados.config)) { $('#revisao').replaceChildren(caixaErros(['Rode supabase/007_extrato.sql no SQL Editor antes de importar extratos.'])); return; }
  const p = planoExtrato(ex, dados);
  const totais = h('ul', { class: 'fatos' });
  const mostrarTotais = () => {
    const t = totaisPorClasse(p.linhas);
    const lanc = p.linhas.filter((l) => l.marcado && !l.compromisso && podeMarcar(l));
    const comps = p.linhas.filter((l) => l.compromisso && podeMarcar(l)).length;
    totais.replaceChildren(
      h('li', {}, `Extrato de ${dataBR(ex.periodo.de)} a ${dataBR(ex.periodo.ate)} · ${p.linhas.length} lançamento(s)` + (p.inicio > '0000-00' ? ` · controle começa em ${c.nomeMes(p.inicio)}` : '')),
      h('li', {}, CLASSES.map((k) => `${NOME_CLASSE[k]} ${c.brl(t[k])}`).join(' · ')),
      h('li', {}, `Serão gravados ${lanc.length} gasto(s), total ${c.brl(-lanc.reduce((s, l) => s + l.valor, 0))}` + (comps ? ` e ${comps} compromisso(s) mensal(is)` : '') + '.'));
  };
  const linhas = p.linhas.map((l) => {
    const pode = podeMarcar(l);
    const cb = h('input', { type: 'checkbox', checked: l.marcado, disabled: !pode, 'aria-label': 'Gravar como gasto' });
    const nota = h('small', {});
    const mostrarNota = () => {
      nota.textContent = [NOTA_STATUS[l.status], NOTA_CLASSE[l.classe],
        l.duplicata ? `parecido com ${dataBR(l.duplicata.data)} ${l.duplicata.descricao || l.duplicata.categoria} ${c.brl(l.duplicata.valor)}, já lançado` : null,
        l.compromisso ? 'vira compromisso mensal a partir do mês seguinte' : null].filter(Boolean).join(' · ');
    };
    const classe = h('select', { 'aria-label': 'Classe' }, CLASSES.map((k) => h('option', { value: k, selected: k === l.classe }, NOME_CLASSE[k])));
    const cat = h('select', { 'aria-label': 'Categoria' }, c.CATEGORIAS.map((k) => h('option', { value: k, selected: k === l.categoria }, k)));
    const comp = h('input', { type: 'checkbox', disabled: !pode, 'aria-label': 'Transformar em compromisso mensal' });
    cb.addEventListener('change', () => { l.marcado = cb.checked; mostrarTotais(); });
    classe.addEventListener('change', () => { l.classe = classe.value; l.marcado = cb.checked = pode && l.classe === 'gasto' && !l.compromisso; mostrarNota(); mostrarTotais(); });
    cat.addEventListener('change', () => { l.categoria = cat.value; });
    comp.addEventListener('change', () => {
      l.compromisso = comp.checked;
      if (comp.checked) l.marcado = cb.checked = false;
      cb.disabled = comp.checked || !pode;
      mostrarNota(); mostrarTotais();
    });
    mostrarNota();
    return h('tr', { class: l.duplicata || l.status !== 'ok' ? 'dup' : null },
      h('td', {}, cb),
      h('td', {}, dataBR(l.data).slice(0, 5)),
      h('td', {}, l.descricao, h('small', {}, l.historico), nota),
      h('td', { class: 'd' + (l.valor > 0 ? ' ok' : '') }, c.brl(l.valor)),
      h('td', {}, classe),
      h('td', {}, l.valor < 0 ? cat : '—'),
      h('td', {}, l.valor < 0 ? h('label', { class: 'check' }, comp, 'mensal') : '—'));
  });
  mostrarTotais();
  // Conta de onde saíram os gastos (vai em conta_id). Pré-seleciona a conta-corrente com "Bradesco" no nome.
  const conta = h('select', { 'aria-label': 'Conta' }, new Option('— sem conta —', ''), ...correntes().map((x) => new Option(x.nome, x.id)));
  conta.value = contaBradesco(dados.contas) || '';
  const btn = h('button', { type: 'button' }, 'Gravar');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const r = registrosExtrato(p, dados.compromissos, conta.value || null);
    if (await gravar(() => g.gravarExtrato(db, ex, r, hash))) concluido(`Extrato importado: ${r.lancamentos.length} gasto(s)` + (r.compromissos.length ? ` e ${r.compromissos.length} compromisso(s) mensal(is).` : '.'));
    else btn.disabled = false;
  });
  $('#revisao').replaceChildren(h('div', { class: 'card revisao' }, h('h2', {}, 'Revisar antes de gravar'), totais,
    h('p', { class: 'nota' }, 'Só "Gasto" vem marcado: pagamento de fatura, transferência entre contas suas, receita e rendimento contariam em dobro. "Mensal": em vez de lançar, cria um compromisso recorrente a partir do mês seguinte (escola, plano de saúde, energia, financiamento).'),
    h('div', { class: 'tabela' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Gravar', 'Data', 'Descrição', 'Valor', 'Classe', 'Categoria', 'Compromisso'].map((t, i) => h('th', { class: i === 3 ? 'd' : null }, t)))),
      h('tbody', {}, linhas))),
    h('label', {}, 'Conta dos gastos ', conta), btn));
}

// ---------------- Início ----------------
// ---------------- Versão ----------------
// Mostra a versão em uso e avisa quando o site publicado tem uma mais nova (navegador com arquivos antigos em cache).
$('#versao').textContent = `Versão ${VERSAO} · ${DATA_VERSAO.split('-').reverse().join('/')}`;
$('#btn-atualizar').addEventListener('click', () => location.reload());
async function conferirVersao() {
  try {
    const r = await fetch('versao.json', { cache: 'no-store' });
    const j = await r.json();
    if (typeof j.versao === 'string' && j.versao !== VERSAO) {
      $('#btn-atualizar').textContent = `Nova versão ${j.versao.slice(0, 20)} disponível: atualizar`;
      $('#btn-atualizar').hidden = false;
    }
  } catch { /* sem rede: ignora */ }
}
conferirVersao();
document.addEventListener('visibilitychange', () => { if (!document.hidden) conferirVersao(); });

if (db.logado) mostrarApp(); else mostrarLogin();
