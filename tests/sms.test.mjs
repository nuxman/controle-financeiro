// Testes da Edge Function sms. Mensagens no formato real do Bradesco com valores, nomes e cartão FICTÍCIOS (0000).
import test from 'node:test';
import assert from 'node:assert/strict';
import { criarHandler, lerMensagem, dataDoUsuario, sha256Hex, LIMITE_HORA } from '../supabase/functions/sms/sms.js';

const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222';
const TOKEN = 'A'.repeat(42) + 'B', TOKEN_REVOGADO = 'C'.repeat(43), TOKEN_OUTRO = 'D'.repeat(43);
const AGORA = new Date('2026-12-01T15:00:00Z'); // 11h em Porto Velho
const D1 = 'dddddddd-0000-0000-0000-000000000001';

const COMPRA1 = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 30/11/2026 20:57. VALOR DE R$ 59,90 LANCHONETE EXEMPLO    PORTO VELHO.';
const COMPRA2 = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 01/12/2026 07:23. VALOR DE R$ 10,49 PADARIA   CIA              PORTO VELHO.';
const AVISO = 'BRADESCO: Em 01/12, seu cartao final 0000 teve uma compra aprovada acima do limite disponivel. Este servico emergencial e isento de tarifa.';
const compra = (data, hora, valor = '10,00', resto = 'LOJA FICTICIA  CIDADE') =>
  `BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM ${data} ${hora}. VALOR DE R$ ${valor} ${resto}.`;
// Formato real da parcelada (sem ponto após a hora, "NO VALOR DE", "EM n X"); o valor é o TOTAL.
const PARCELADA1 = 'BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM 29/11/2026 16:40 NO VALOR DE R$ 219,99 EM 2 X LOJA EXEMPLO COMER       PORTO VELHO.';
const parcelada = (n, valor = '120,00', data = '01/12/2026') =>
  `BRADESCO CARTOES: COMPRA APROVADA NO CARTAO FINAL 0000 EM ${data} 10:00 NO VALOR DE R$ ${valor} EM ${n} LOJA FICTICIA  CIDADE.`;

// ---------- PostgREST falso: colunas reais (schema + 002 + 003 + 005 + 006 + 008), índice (user_id, sms_hash) ----------
const COLUNAS = {
  lancamentos: new Set(['id', 'user_id', 'data', 'valor', 'categoria', 'descricao', 'meio', 'created_at', 'importacao_id', 'origem', 'wamid', 'cartao_final', 'sms_hash']),
  parcelas: new Set(['id', 'user_id', 'descricao', 'categoria', 'cartao', 'valor_parcela', 'primeiro_mes', 'quantidade', 'created_at', 'importacao_id', 'origem', 'wamid', 'cartao_final', 'sms_hash', 'pessoa', 'total_parcelas']),
  sms_dispositivos: new Set(['id', 'user_id', 'nome', 'token_hash', 'created_at', 'ultimo_uso', 'revogado_em', 'janela_inicio', 'usos_janela']),
};

async function bancoFalso() {
  const t = {
    sms_dispositivos: [
      { id: D1, user_id: U1, nome: 'Celular', token_hash: await sha256Hex(TOKEN), revogado_em: null, janela_inicio: null, usos_janela: 0 },
      { id: 'dddddddd-0000-0000-0000-000000000002', user_id: U1, nome: 'Antigo', token_hash: await sha256Hex(TOKEN_REVOGADO), revogado_em: '2026-11-01T00:00:00Z', janela_inicio: null, usos_janela: 0 },
    ],
    lancamentos: [],
    parcelas: [],
  };
  const chamadas = [];
  let n = 0;
  const recusaColunas = (tabela, cols) => { for (const c of cols) if (!COLUNAS[tabela].has(c)) throw new Error(`rest 400 ${tabela} 42703`); };
  const filtros = (q) => {
    const fs = [], opts = {};
    for (const [k, v] of new URLSearchParams(q)) {
      if (k === 'select' || k === 'limit') opts[k] = v;
      else { const i = v.indexOf('.'); fs.push([k, v.slice(0, i), v.slice(i + 1)]); }
    }
    return { fs, opts };
  };
  const passa = (row, fs) => fs.every(([k, op, v]) => op === 'eq' ? String(row[k]) === v : op === 'is' && v === 'null' ? row[k] == null : false);
  const rest = async (metodo, tabela, q = '', corpo) => {
    chamadas.push({ metodo, tabela, q, corpo });
    if (!COLUNAS[tabela]) throw new Error('tabela não permitida');
    const { fs, opts } = filtros(q);
    recusaColunas(tabela, fs.map((f) => f[0]));
    if (metodo === 'GET') {
      if (opts.select) recusaColunas(tabela, opts.select.split(','));
      return t[tabela].filter((x) => passa(x, fs)).slice(0, Number(opts.limit) || 1000).map((x) => ({ ...x }));
    }
    if (metodo === 'PATCH') { recusaColunas(tabela, Object.keys(corpo)); for (const x of t[tabela].filter((x) => passa(x, fs))) Object.assign(x, corpo); return null; }
    if (metodo === 'POST') {
      recusaColunas(tabela, Object.keys(corpo));
      if (corpo.sms_hash && t[tabela].some((x) => x.user_id === corpo.user_id && x.sms_hash === corpo.sms_hash)) throw new Error(`rest 409 ${tabela} 23505`);
      const linha = { id: `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`, ...corpo };
      t[tabela].push(linha);
      return [linha];
    }
    throw new Error('método');
  };
  return { t, rest, chamadas };
}

async function montar(banco) {
  banco = banco || await bancoFalso();
  const logs = [];
  const handler = criarHandler({ rest: banco.rest, agora: () => AGORA, log: (evento, extra) => logs.push(JSON.stringify({ evento, ...extra })) });
  const post = (corpo, { token = TOKEN, tipo = 'application/json', metodo = 'POST' } = {}) => {
    const headers = { 'content-type': tipo };
    if (token != null) headers.authorization = `Bearer ${token}`;
    return handler(new Request('https://x.supabase.co/functions/v1/sms', { method: metodo, headers, body: metodo === 'GET' ? undefined : corpo }));
  };
  const enviar = (texto, extra = {}) => post(JSON.stringify({ texto, ...extra }));
  return { banco, post, enviar, logs, eventos: () => logs.map((l) => JSON.parse(l).evento) };
}

// ---------- Parser ----------
test('compra 1: estabelecimento e cidade separados por 2+ espaços', () => {
  assert.deepEqual(lerMensagem(COMPRA1), { tipo: 'compra', cartaoFinal: '0000', data: '2026-11-30', hora: '20:57', centavos: 5990, parcelas: 1, estabelecimento: 'LANCHONETE EXEMPLO' });
});

test('compra 2: espaços duplos dentro do nome; o separador é a ÚLTIMA sequência', () => {
  const c = lerMensagem(COMPRA2);
  assert.equal(c.estabelecimento, 'PADARIA CIA');
  assert.equal(c.centavos, 1049);
  assert.equal(c.data, '2026-12-01');
});

test('sem 2+ espaços: tudo é estabelecimento', () => {
  assert.equal(lerMensagem(compra('01/12/2026', '10:00', '5,00', 'LOJA FICTICIA')).estabelecimento, 'LOJA FICTICIA');
});

test('valor com milhar', () => {
  assert.equal(lerMensagem(compra('01/12/2026', '10:00', '1.234,56')).centavos, 123456);
  assert.equal(lerMensagem(compra('01/12/2026', '10:00', '999.999,99')).centavos, 99999999);
});

test('valor zero, acima do limite ou mal formado: não é compra', () => {
  for (const v of ['0,00', '1.000.000,00', '12,3', '1.23,45']) assert.equal(lerMensagem(compra('01/12/2026', '10:00', v)).tipo, 'desconhecido', v);
});

test('aviso de compra acima do limite: ignorado', () => {
  assert.deepEqual(lerMensagem(AVISO), { tipo: 'aviso' });
});

test('quebras de linha, espaços nas pontas, minúsculas e acentos', () => {
  const t = '  Bradesco Cartões\n' + COMPRA1.toLowerCase().replace('cartao', 'cartão').replace('lanchonete', 'lanchonéte') + '\r\n ';
  const c = lerMensagem(t);
  assert.equal(c.tipo, 'compra');
  assert.equal(c.estabelecimento, 'LANCHONETE EXEMPLO');
  assert.equal(c.centavos, 5990);
});

test('parcelada: formato real, valor total e n', () => {
  assert.deepEqual(lerMensagem(PARCELADA1), { tipo: 'compra', cartaoFinal: '0000', data: '2026-11-29', hora: '16:40', centavos: 21999, parcelas: 2, estabelecimento: 'LOJA EXEMPLO COMER' });
  for (const n of ['12X', '12 X', '12x']) assert.equal(lerMensagem(parcelada(n)).parcelas, 12, n);
  assert.equal(lerMensagem(parcelada('48X')).parcelas, 48);
  assert.equal(lerMensagem(parcelada('2 x').toLowerCase()).parcelas, 2);
});

test('parcelada fora do formato: desconhecido', () => {
  const casos = [parcelada('1X'), parcelada('1 X'), parcelada('49X'), parcelada('0X'), parcelada('100X'), parcelada('3X', '0,01'),
    parcelada('3 VEZES'), parcelada('3'),
    parcelada('2X').replace('10:00', '10:00.'),          // ponto após a hora é da à vista
    parcelada('2X').replace('NO VALOR DE', 'VALOR DE'),  // "EM n X" no formato da à vista
    parcelada('2X').replace(' EM 2X', '')];              // "NO VALOR DE" sem parcelas
  for (const t of casos) assert.equal(lerMensagem(t).tipo, 'desconhecido', t);
});

test('lixo, vazio e data impossível', () => {
  for (const t of ['', '   ', null, 'oi', 'BRADESCO CARTOES: COMPRA APROVADA', compra('31/02/2026', '10:00'), compra('01/12/2026', '25:00')]) {
    assert.equal(lerMensagem(t).tipo, 'desconhecido', String(t));
  }
});

test('fuso: hora de Brasília vira data de Porto Velho (23:30 daqui chega 00:30 do dia seguinte)', () => {
  assert.equal(dataDoUsuario('2026-12-01', '00:30'), '2026-11-30');
  assert.equal(dataDoUsuario('2026-12-01', '01:00'), '2026-12-01');
  assert.equal(dataDoUsuario('2026-11-30', '20:57'), '2026-11-30');
});

// ---------- Handler: sucesso ----------
test('compra válida: 200 {"ok":true} e grava crédito sms do dono do token', async () => {
  const s = await montar();
  const r = await s.enviar(COMPRA1);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  const [l] = s.banco.t.lancamentos;
  assert.equal(s.banco.t.lancamentos.length, 1);
  assert.equal(l.user_id, U1);
  assert.equal(l.data, '2026-11-30');
  assert.equal(l.valor, 59.9);
  assert.equal(l.descricao, 'Lanchonete Exemplo');
  assert.equal(l.categoria, 'Restaurantes e lanches');
  assert.equal(l.meio, 'credito');
  assert.equal(l.origem, 'sms');
  assert.equal(l.cartao_final, '0000');
  assert.match(l.sms_hash, /^[0-9a-f]{64}$/);
});

test('virada de dia pelo fuso: compra às 23:30 em Porto Velho grava no dia certo', async () => {
  const s = await montar();
  await s.enviar(compra('01/12/2026', '00:30'));
  assert.equal(s.banco.t.lancamentos[0].data, '2026-11-30');
});

test('categoria sem palavra conhecida: Outros; descrição até 80', async () => {
  const s = await montar();
  await s.enviar(compra('01/12/2026', '10:00', '5,00', 'X'.repeat(120) + '  CIDADE'));
  assert.equal(s.banco.t.lancamentos[0].categoria, 'Outros');
  assert.equal(s.banco.t.lancamentos[0].descricao.length, 80);
});

test('mensagem repetida: grava uma vez, a segunda responde 200 com sms_repetido', async () => {
  const s = await montar();
  assert.equal((await s.enviar(COMPRA1)).status, 200);
  assert.equal((await s.enviar('  ' + COMPRA1 + '\n')).status, 200);
  assert.equal(s.banco.t.lancamentos.length, 1);
  assert.ok(s.eventos().includes('sms_repetido'));
});

test('parcelada: grava em parcelas (2 x 110,00 a partir de 2026-11), não em lancamentos', async () => {
  const s = await montar();
  const r = await s.enviar(PARCELADA1.replace('219,99', '220,00'));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(s.banco.t.lancamentos.length, 0);
  const [p] = s.banco.t.parcelas;
  assert.equal(s.banco.t.parcelas.length, 1);
  assert.equal(p.user_id, U1);
  assert.equal(p.descricao, 'Loja Exemplo Comer');
  assert.equal(p.categoria, 'Compras');
  assert.equal(p.cartao, 'crédito');
  assert.equal(p.valor_parcela, 110);
  assert.equal(p.quantidade, 2);
  assert.equal(p.total_parcelas, 2); // 008: total da compra, para "1/2"
  assert.equal(p.primeiro_mes, '2026-11-01');
  assert.equal(p.origem, 'sms');
  assert.equal(p.cartao_final, '0000');
  assert.match(p.sms_hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(s.eventos(), ['sms_gravado']);
});

test('parcelada: 219,99 em 2x grava 110,00 (arredondado); 12X; mês da compra em Porto Velho', async () => {
  const s = await montar();
  await s.enviar(PARCELADA1);
  assert.equal(s.banco.t.parcelas[0].valor_parcela, 110);
  await s.enviar(parcelada('12X', '1.200,00'));
  assert.equal(s.banco.t.parcelas[1].valor_parcela, 100);
  assert.equal(s.banco.t.parcelas[1].quantidade, 12);
  assert.equal(s.banco.t.parcelas[1].primeiro_mes, '2026-12-01');
  // 00:30 de 01/12 em Brasília = 30/11 em Porto Velho → mês 2026-11
  await s.enviar(parcelada('3X').replace('10:00', '00:30'));
  assert.equal(s.banco.t.parcelas[2].primeiro_mes, '2026-11-01');
});

test('parcelada repetida: grava uma vez, a segunda é sms_repetido; outro n é outra compra', async () => {
  const s = await montar();
  assert.equal((await s.enviar(PARCELADA1)).status, 200);
  assert.equal((await s.enviar(PARCELADA1.replace('2 X', '2X') + '\n')).status, 200);
  assert.equal(s.banco.t.parcelas.length, 1);
  assert.deepEqual(s.eventos(), ['sms_gravado', 'sms_repetido']);
  await s.enviar(PARCELADA1.replace('2 X', '3 X'));
  assert.equal(s.banco.t.parcelas.length, 2);
});

test('user_id do corpo é ignorado: grava sempre com o do dispositivo', async () => {
  const s = await montar();
  await s.enviar(COMPRA1, { user_id: U2, origem: 'app', meio: 'pix' });
  const [l] = s.banco.t.lancamentos;
  assert.equal(l.user_id, U1);
  assert.equal(l.origem, 'sms');
  assert.equal(l.meio, 'credito');
});

test('atualiza o ultimo_uso do dispositivo', async () => {
  const s = await montar();
  await s.enviar(COMPRA1);
  assert.equal(s.banco.t.sms_dispositivos[0].ultimo_uso, AGORA.toISOString());
});

test('"PARCERIA LANCHES" à vista é gravada normalmente (sem detecção genérica de PARC)', async () => {
  assert.equal(lerMensagem(compra('01/12/2026', '10:00', '25,00', 'PARCERIA LANCHES  CIDADE')).estabelecimento, 'PARCERIA LANCHES');
  for (const r of ['XPARC 01  CIDADE', 'LOJA 3XL  CIDADE', 'LOJA FICTICIA  PARCAO']) assert.equal(lerMensagem(compra('01/12/2026', '10:00', '5,00', r)).tipo, 'compra', r);
  const s = await montar();
  assert.equal((await s.enviar(compra('01/12/2026', '10:00', '25,00', 'PARCERIA LANCHES  CIDADE'))).status, 200);
  const [l] = s.banco.t.lancamentos;
  assert.equal(l.descricao, 'Parceria Lanches');
  assert.equal(l.categoria, 'Restaurantes e lanches');
});

// ---------- Handler: ignorados ----------
test('aviso de limite, parcelada e lixo: 200 e nada gravado', async () => {
  const s = await montar();
  for (const t of [AVISO, parcelada('49X'), 'lixo', '']) assert.equal((await s.enviar(t)).status, 200);
  assert.equal(s.banco.t.lancamentos.length + s.banco.t.parcelas.length, 0);
  assert.deepEqual(s.eventos(), ['aviso_ignorado', 'formato_desconhecido', 'formato_desconhecido', 'formato_desconhecido']);
});

test('faixa de data: até 1 dia no futuro e 90 no passado (em Porto Velho)', async () => {
  const s = await montar();
  // hoje em Porto Velho = 2026-12-01
  const casos = [['02/12/2026', true], ['03/12/2026', false], ['02/09/2026', true], ['01/09/2026', false]];
  for (const [d, grava] of casos) {
    const antes = s.banco.t.lancamentos.length;
    assert.equal((await s.enviar(compra(d, '12:00'))).status, 200);
    assert.equal(s.banco.t.lancamentos.length - antes, grava ? 1 : 0, d);
  }
  assert.equal(s.eventos().filter((e) => e === 'formato_desconhecido').length, 2);
});

// ---------- Handler: recusas ----------
test('token ausente, mal formado, errado ou revogado: 401 vazio e nada gravado', async () => {
  const s = await montar();
  for (const token of [null, '', 'curto', TOKEN + 'x', TOKEN_OUTRO, TOKEN_REVOGADO]) {
    const r = await s.post(JSON.stringify({ texto: COMPRA1 }), { token });
    assert.equal(r.status, 401, String(token));
    assert.equal(await r.text(), '');
  }
  assert.equal(s.banco.t.lancamentos.length, 0);
  assert.ok(s.eventos().every((e) => e === 'token_invalido'));
  // Token mal formado nem consulta o banco; só os dois bem formados consultam
  assert.equal(s.banco.chamadas.length, 2);
});

test('método errado: 405; content-type errado ou JSON inválido: 400', async () => {
  const s = await montar();
  assert.equal((await s.post(null, { metodo: 'GET' })).status, 405);
  assert.equal((await s.post(JSON.stringify({ texto: COMPRA1 }), { metodo: 'PUT' })).status, 405);
  assert.equal((await s.post(JSON.stringify({ texto: COMPRA1 }), { tipo: 'text/plain' })).status, 400);
  assert.equal((await s.post('{quebrado')).status, 400);
  assert.equal((await s.post(JSON.stringify({ texto: 123 }))).status, 400);
  assert.equal((await s.post('[]')).status, 400);
  assert.equal((await s.post(JSON.stringify({ texto: COMPRA1 }), { tipo: 'application/json; charset=utf-8' })).status, 200);
  assert.equal(s.banco.t.lancamentos.length, 1);
});

test('corpo acima de 4 KB: 413 sem tocar no banco', async () => {
  const s = await montar();
  const r = await s.enviar(COMPRA1 + ' '.repeat(5000));
  assert.equal(r.status, 413);
  assert.equal(s.banco.chamadas.length, 0);
});

test(`limite de ${LIMITE_HORA} por hora por dispositivo: a seguinte recebe 429; nova janela libera`, async () => {
  const s = await montar();
  for (let i = 0; i < LIMITE_HORA; i++) assert.equal((await s.enviar('lixo')).status, 200);
  assert.equal((await s.enviar(COMPRA1)).status, 429);
  assert.equal(s.banco.t.lancamentos.length, 0);
  assert.ok(s.eventos().includes('limite_hora'));
  s.banco.t.sms_dispositivos[0].janela_inicio = new Date(AGORA.getTime() - 3600000).toISOString();
  assert.equal((await s.enviar(COMPRA1)).status, 200);
  assert.equal(s.banco.t.lancamentos.length, 1);
});

test('erro do banco: 500 e log só com o motivo seguro', async () => {
  const b = await bancoFalso();
  const rest = b.rest;
  b.rest = async (m, tabela, ...r) => { if (m === 'POST') throw new Error(`rest 403 lancamentos 42501 ${COMPRA1}`); return rest(m, tabela, ...r); };
  const s = await montar(b);
  assert.equal((await s.enviar(COMPRA1)).status, 500);
  assert.deepEqual(JSON.parse(s.logs.at(-1)), { evento: 'erro_interno', motivo: 'outro:Error' });
});

test('toda chamada ao banco depois da busca do token leva o user_id do dispositivo', async () => {
  const s = await montar();
  await s.enviar(COMPRA1);
  const [busca, ...resto] = s.banco.chamadas;
  assert.match(busca.q, /token_hash=eq\.[0-9a-f]{64}&revogado_em=is\.null/);
  assert.ok(!busca.q.includes(TOKEN));
  for (const c of resto) assert.ok(c.q.includes(`user_id=eq.${U1}`) || c.corpo?.user_id === U1, JSON.stringify(c));
});

test('logs nunca têm texto, valor, estabelecimento, cartão ou token', async () => {
  const s = await montar();
  await s.enviar(COMPRA1); await s.enviar(COMPRA1); await s.enviar(AVISO); await s.enviar(COMPRA2.replace('07:23', '07:24'));
  await s.post(JSON.stringify({ texto: COMPRA1 }), { token: TOKEN_OUTRO });
  const tudo = s.logs.join('\n').toUpperCase();
  for (const proibido of ['59', '10,49', 'LANCHONETE', 'PADARIA', 'PORTO', '0000', TOKEN.toUpperCase(), TOKEN_OUTRO, 'BRADESCO']) {
    assert.ok(!tudo.includes(proibido), proibido);
  }
});

test('banco falso recusa coluna inexistente (como o PostgREST)', async () => {
  const b = await bancoFalso();
  await assert.rejects(b.rest('GET', 'lancamentos', 'select=id,nao_existe'), /42703/);
  await assert.rejects(b.rest('POST', 'lancamentos', '', { user_id: U1, nao_existe: 1 }), /42703/);
  await assert.rejects(b.rest('PATCH', 'sms_dispositivos', `id=eq.${D1}`, { token: 'x' }), /42703/);
});
