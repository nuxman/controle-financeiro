// Gravação das importações. Recebe `db` (cliente de supa.js) para poder ser testada sem navegador.
let gravando = false;
export const emGravacao = () => gravando;

// Trava (uma gravação por vez) → confere o hash NO SERVIDOR antes de inserir qualquer linha →
// grava `importacoes` e roda `criar(imp.id)`. Se `criar` falhar, apagar a importação desfaz
// (on delete cascade) as linhas que ela já criou. Depois roda `ajustar()` (atualiza/encerra linhas antigas).
export async function gravarImportacao(db, registro, criar, ajustar) {
  if (gravando) throw new Error('Já existe uma gravação em andamento. Aguarde.');
  gravando = true; // antes de qualquer await: duas chamadas simultâneas não passam juntas
  try {
    // Simplificação: lista todas as importações (poucas por usuário); filtrar por hash na URL se crescer.
    const ja = await db.listar('importacoes');
    if (ja.some((i) => i.hash === registro.hash)) throw new Error('Este arquivo já foi importado. Nada foi gravado.');
    const [imp] = await db.inserir('importacoes', registro);
    try { await criar(imp.id); } catch (e) { await db.apagar('importacoes', imp.id).catch(() => {}); throw e; }
    await ajustar();
  } finally { gravando = false; }
}

export function gravarContracheque(db, cc, itens, hash) {
  const marcados = itens.filter((i) => i.marcado);
  return gravarImportacao(db, { hash, tipo: 'contracheque', competencia: cc.competencia + '-01', total: cc.totais.liquido,
    total_bruto: cc.totais.bruto, total_descontos: cc.totais.descontos, liquido: cc.totais.liquido }, async (id) => {
    const novas = marcados.filter((i) => i.criar && !i.tabela).map((i) => ({ ...i.criar, importacao_id: id }));
    if (novas.some((n) => !(n.valor > 0 && n.valor < 10000000))) throw new Error('Valor inválido.');
    if (novas.length) await db.inserir('receitas', novas);
  }, async () => {
    // Descontos em folha (consignados) não têm importacao_id: desfazer a importação não os apaga.
    for (const i of marcados) {
      const tabela = i.tabela || 'receitas';
      if (i.criar && i.tabela) await db.inserir(tabela, i.criar);
      if (i.encerrar) await db.atualizar(tabela, i.encerrar.id, i.encerrar.campos);
      if (i.atualizar) await db.atualizar(tabela, i.atualizar.id, i.atualizar.campos);
      if (i.apagar) await db.apagar(tabela, i.apagar.id);
    }
  });
}

// Extrato: além do hash do arquivo, cada linha tem `extrato_chave` (data|docto|valor). As chaves já gravadas
// são conferidas NO SERVIDOR antes de inserir (o mesmo lançamento vem em exportações diferentes);
// o índice único parcial na 007 barra o que escapar.
export function gravarExtrato(db, ex, registros, hash) {
  if (!registros.lancamentos.length && !registros.compromissos.length) return Promise.reject(new Error('Nada marcado para gravar.'));
  return gravarImportacao(db, { hash, tipo: 'extrato_bradesco', competencia: ex.periodo.de.slice(0, 7) + '-01',
    total: Math.round(registros.lancamentos.reduce((s, l) => s + l.valor, 0) * 100) / 100 }, async (id) => {
    const ja = new Set((await db.listar('lancamentos')).map((l) => l.extrato_chave).filter(Boolean));
    const novos = registros.lancamentos.filter((l) => !ja.has(l.extrato_chave)).map((l) => ({ ...l, importacao_id: id }));
    if (novos.some((n) => !(n.valor > 0 && n.valor < 1000000))) throw new Error('Linha com valor inválido.');
    if (novos.length) await db.inserir('lancamentos', novos);
    if (registros.compromissos.length) await db.inserir('compromissos', registros.compromissos.map((c) => ({ ...c, importacao_id: id })));
  }, async () => {});
}

// Mensagens coladas: cada compra marcada vai para lancamentos (à vista) ou parcelas (parcelada), como o usuário logado (RLS).
// Uma por vez: 23505 (sms_hash já existe, ex.: a função sms gravou no meio tempo) conta como "já registrada", sem erro.
export async function gravarMensagens(db, itens) {
  if (gravando) throw new Error('Já existe uma gravação em andamento. Aguarde.');
  gravando = true;
  const r = { gravadas: 0, jaRegistradas: 0 };
  try {
    for (const i of itens.filter((x) => x.marcado && x.status === 'ok')) {
      try { await db.inserir(i.tabela, i.linha); r.gravadas++; }
      catch (e) { if (e.code === '23505') r.jaRegistradas++; else throw e; }
    }
  } finally { gravando = false; }
  return r;
}
