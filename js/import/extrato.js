// Extrato da conta-corrente do Bradesco exportado em CSV pelo internet banking. Funções puras: nada de rede nem DOM.
// O arquivo é lido no navegador; só os lançamentos confirmados na revisão vão para o banco.
import { normal, valorBR, soma, dataValida } from './texto.js';
import { categorizar, addMeses, mesDe } from '../calc.js';

// Bytes → texto. O Bradesco exporta em ISO-8859-1 com quebras só CR. Se o arquivo já for UTF-8 válido
// (ex.: salvo de novo por uma planilha), usa UTF-8; senão, Latin-1 (que nunca falha).
export function decodificar(bytes) {
  let t;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { t = new TextDecoder('iso-8859-1').decode(bytes); }
  return t.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

const RE_CABECALHO = /^DATA;HISTORICO;DOCTO\.;CREDITO \(R\$\);DEBITO \(R\$\);/;
export const ehExtratoBradesco = (texto) => /^EXTRATO DE: AG:/.test(normal(texto).trimStart()) && normal(texto).split('\n').some((l) => RE_CABECALHO.test(l.trim()));

const limpa = (s, n = 80) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Simplificação: split simples por ";" — os campos do Bradesco não têm ";" dentro das aspas. Parser de CSV completo se mudar.
const campos = (l) => l.split(';').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));

// Texto → { periodo: { de, ate }, linhas: [{ data, historico, docto, valor, complemento, secao }], erros }.
// valor: positivo = crédito, negativo = débito. Lê o período e os "Últimos Lançamentos"; ignora
// "SALDO ANTERIOR", "Total", o rodapé e "Saldos Invest Fácil".
export function lerExtratoBradesco(texto) {
  const erros = [];
  const linhasTxt = String(texto).split('\n');
  if (!ehExtratoBradesco(texto)) return { periodo: null, linhas: [], erros: ['Este arquivo não é um extrato CSV do Bradesco.'] };
  const p = linhasTxt[0].match(/Entre (\d{2})\/(\d{2})\/(\d{4}) e (\d{2})\/(\d{2})\/(\d{4})/);
  const periodo = p ? { de: `${p[3]}-${p[2]}-${p[1]}`, ate: `${p[6]}-${p[5]}-${p[4]}` } : null;
  if (!periodo || !dataValida(periodo.de) || !dataValida(periodo.ate)) erros.push('Não encontrei o período do extrato ("Entre dd/mm/aaaa e dd/mm/aaaa").');

  const linhas = [];
  let secao = null, ultimo = null;
  for (const bruta of linhasTxt) {
    const l = bruta.trim();
    const n = normal(l);
    if (RE_CABECALHO.test(n)) { secao = secao ? 'ultimos' : 'periodo'; ultimo = null; continue; }
    if (/^SALDOS INVEST/.test(n)) { secao = null; continue; }
    if (!secao || !l) continue;
    const c = campos(l);
    const d = c[0].match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
    if (d) {
      ultimo = null;
      if (/^SALDO ANTERIOR/.test(normal(c[1]))) continue;
      const data = `20${d[3]}-${d[2]}-${d[1]}`;
      // Crédito (coluna 4) positivo; débito (coluna 5) sempre negativo, venha ou não com o sinal.
      const valor = c[3] ? valorBR(c[3]) : c[4] ? -Math.abs(valorBR(c[4]) ?? NaN) : null;
      if (!dataValida(data) || !valor || !(Math.abs(valor) < 10000000)) { erros.push(`Linha não entendida: ${limpa(l, 60)}`); continue; }
      ultimo = { data, historico: limpa(c[1]), docto: limpa(c[2], 20).replace(/[^0-9A-Za-z]/g, ''), valor, complemento: '', secao };
      linhas.push(ultimo);
    } else if (c[0] === '' && !/^TOTAL$/.test(normal(c[1] || ''))) {
      // Complemento (";Des: Fulano 03/11;;"): pertence ao lançamento anterior.
      if (ultimo && c[1]) ultimo.complemento = limpa([ultimo.complemento, c[1]].filter(Boolean).join(' '));
    } else ultimo = null; // "Total", rodapé ("Os dados acima…"), "Últimos Lançamentos"
  }
  if (!linhas.length && !erros.length) erros.push('Nenhum lançamento encontrado no extrato.');
  return { periodo, linhas, erros };
}

// "Des: Fulano de Tal 03/11" / "Rem: Ciclano 07/11" → "Fulano de Tal" / "Ciclano".
export const nomeDoComplemento = (s) => limpa(String(s || '').replace(/^(DES|REM)\s*:\s*/i, '').replace(/\s+\d{2}\/\d{2}$/, ''));

// O nome do titular no Pix pode vir cortado pelo banco: casa se um começa com o outro (mínimo 8 letras).
function ehTitular(nome, titular) {
  const n = normal(nome).replace(/\s+/g, ' ').trim(), t = normal(titular || '').replace(/\s+/g, ' ').trim();
  return t.length >= 3 && n.length >= 3 && (n === t || (Math.min(n.length, t.length) >= 8 && (n.startsWith(t) || t.startsWith(n))));
}

export const CLASSES = ['gasto', 'pagamento_fatura', 'transferencia_propria', 'receita', 'rendimento'];

// Classe de uma linha. Só "gasto" vira lançamento por padrão: o resto contaria a mesma coisa duas vezes
// (fatura já está nos compromissos/parcelas, transferência própria não é gasto, receita está em Receitas).
export function classificarLinha(l, titular = '') {
  const h = normal(l.historico), c = normal(l.complemento);
  if (/RENT\.?\s*INV|RENDIMENTO|INVEST FACIL/.test(h)) return 'rendimento';
  if (/GASTO C\.? CREDITO|GASTO CART|PROVISAO GASTO/.test(h)) return 'pagamento_fatura';
  if (l.valor < 0 && /BRADESCARD|NU PAGAMENTOS|NUBANK/.test(c)) return 'pagamento_fatura';
  if (/TRANS\.? SAL/.test(h)) return 'transferencia_propria';
  if (/PIX|TRANSF|TED|DOC\b/.test(h) && ehTitular(nomeDoComplemento(l.complemento), titular)) return 'transferencia_propria';
  if (l.valor > 0) return 'receita';
  return 'gasto';
}

export const chaveExtrato = (l) => `${l.data}|${l.docto}|${l.valor.toFixed(2)}`;
export const RE_CHAVE = /^\d{4}-\d{2}-\d{2}\|[0-9A-Za-z]{0,20}\|-?\d{1,9}\.\d{2}$/;

const dias = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

// Plano da revisão. status: 'ok' | 'antes' (antes do início do controle) | 'ja_importado' (chave já gravada)
// | 'repetido' (mesma chave mais acima no arquivo). Só linhas 'ok' de débito podem ser marcadas.
export function planoExtrato(ex, d) {
  const titular = d.config?.nome_pix || '';
  const inicio = d.config?.mes_inicio ? mesDe(d.config.mes_inicio) : '0000-00';
  const gravadas = new Set((d.lancamentos || []).map((x) => x.extrato_chave).filter(Boolean));
  const vistas = new Set(), usados = new Set();
  const linhas = ex.linhas.map((l) => {
    const chave = chaveExtrato(l);
    const status = gravadas.has(chave) ? 'ja_importado' : vistas.has(chave) ? 'repetido' : mesDe(l.data) < inicio ? 'antes' : 'ok';
    vistas.add(chave);
    const classe = classificarLinha(l, titular);
    const pix = /PIX/.test(normal(l.historico));
    const nome = nomeDoComplemento(l.complemento);
    const descricao = limpa(pix ? `Pix ${nome}`.trim() : nome || l.historico) || 'Sem descrição';
    const p = { ...l, chave, status, classe, descricao, meio: pix ? 'pix' : 'debito', categoria: categorizar(descricao), compromisso: false, duplicata: null };
    // Gasto parecido já lançado à mão, pelo WhatsApp ou SMS (mesmo valor, até 2 dias): desmarcado, com aviso.
    if (status === 'ok' && l.valor < 0) {
      const dup = (d.lancamentos || []).find((m) => !m.extrato_chave && !usados.has(m.id) && Math.abs(Number(m.valor) + l.valor) <= 0.01 && dias(m.data, l.data) <= 2);
      if (dup) { usados.add(dup.id); p.duplicata = dup; }
    }
    p.marcado = podeMarcar(p) && classe === 'gasto' && !p.duplicata;
    return p;
  });
  return { linhas, inicio };
}

export const podeMarcar = (l) => l.status === 'ok' && l.valor < 0;

export function totaisPorClasse(linhas) {
  return Object.fromEntries(CLASSES.map((k) => [k, soma(linhas.filter((l) => l.classe === k && l.status !== 'repetido'), (l) => Math.abs(l.valor))]));
}

// Linhas → o que vai para o banco. Lançamento: linhas marcadas. "Compromisso mensal" substitui o lançamento
// e cria um compromisso recorrente a partir do mês seguinte (se ainda não houver um com a mesma descrição).
// contaId: conta-corrente escolhida na revisão (vai em conta_id; sem ela, a coluna nem é enviada).
export function registrosExtrato(plano, compromissos = [], contaId = null) {
  const lancamentos = plano.linhas.filter((l) => l.marcado && !l.compromisso && podeMarcar(l)).map((l) => ({
    data: l.data, valor: Math.abs(l.valor), descricao: l.descricao.slice(0, 80), categoria: l.categoria, meio: l.meio, extrato_chave: l.chave,
    ...(contaId ? { conta_id: contaId } : {}),
  }));
  const existe = (desc) => compromissos.some((c) => c.recorrente && normal(c.descricao) === normal(desc) && !c.fim);
  const novos = plano.linhas.filter((l) => l.compromisso && l.valor < 0 && !existe(l.descricao)).map((l) => ({
    descricao: l.descricao.slice(0, 80), categoria: l.categoria, valor: Math.abs(l.valor), recorrente: true, inicio: addMeses(mesDe(l.data), 1) + '-01', fim: null,
  }));
  return { lancamentos, compromissos: novos };
}

// Conta pré-selecionada na revisão do extrato: a conta-corrente com "Bradesco" no nome (ou nenhuma).
export const contaBradesco = (contas = []) => contas.find((c) => c.tipo === 'corrente' && /BRADESCO/.test(normal(c.nome)))?.id || null;
