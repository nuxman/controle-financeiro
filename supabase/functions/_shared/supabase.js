// Acesso ao banco pelas Edge Functions (whatsapp e sms), com a chave secreta (ignora o RLS).
// JavaScript puro: roda igual no Deno e no Node (testes).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABELAS = new Set(['contas', 'receitas', 'compromissos', 'parcelas', 'lancamentos', 'config', 'whatsapp_vinculos', 'whatsapp_mensagens', 'sms_dispositivos', 'rpc/gastos_por_mes']);

// Chave que o Supabase injeta na função. Nova: SUPABASE_SECRET_KEYS = {"default":"sb_secret_..."} (usa "default",
// ou a primeira). Legada: SUPABASE_SERVICE_ROLE_KEY (JWT). Nenhuma das duas é definida à mão.
export function chaveDoSupabase(secretKeysJson, serviceRoleKey) {
  try {
    const ks = JSON.parse(secretKeysJson || '{}');
    const k = ks.default || Object.values(ks)[0];
    if (k) return k;
  } catch { /* cai na legada */ }
  return serviceRoleKey || '';
}

// sb_secret_ não é JWT: vai só no apikey (com Authorization: Bearer o gateway recusa). JWT legado: apikey + Bearer.
export function cabecalhosSupabase(chave) {
  if (/^sb_secret_/.test(chave)) return { apikey: chave };
  if (/^eyJ/.test(chave)) return { apikey: chave, Authorization: `Bearer ${chave}` };
  throw new Error('chave do Supabase ausente ou não é secreta'); // publishable/anon não serve: o RLS bloquearia tudo
}

export function restSupabase(url, chave, fetchFn = fetch) {
  const auth = cabecalhosSupabase(chave);
  return async (metodo, tabela, consulta = '', corpo, prefer = 'return=representation') => {
    if (!TABELAS.has(tabela)) throw new Error('tabela não permitida');
    const r = await fetchFn(`${url}/rest/v1/${tabela}${consulta ? '?' + consulta : ''}`, {
      method: metodo,
      headers: { ...auth, 'Content-Type': 'application/json', Prefer: prefer },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    if (!r.ok) {
      // Só o código do PostgREST/Postgres (ex.: 42501, PGRST301): a mensagem pode conter valores da linha.
      let codigo = '';
      try { codigo = String((await r.json())?.code ?? '').replace(/[^\w.]/g, '').slice(0, 12); } catch { /* sem corpo */ }
      throw new Error(`rest ${r.status} ${tabela}${codigo ? ' ' + codigo : ''}`);
    }
    return r.status === 204 ? null : r.json();
  };
}

// ÚNICA porta de acesso aos dados de um usuário: toda leitura, escrita e exclusão leva user_id = o do vínculo.
export function doUsuario(rest, userId) {
  if (!UUID.test(String(userId))) throw new Error('user_id inválido');
  const comDono = (q) => `user_id=eq.${userId}${q ? '&' + q : ''}`;
  const porId = (id) => { if (!UUID.test(String(id))) throw new Error('id inválido'); return comDono('id=eq.' + id); };
  return {
    userId,
    listar: (tabela, q = '') => rest('GET', tabela, comDono(q)),
    inserir: (tabela, linha, q = '', prefer) => rest('POST', tabela, q, { ...linha, user_id: userId }, prefer),
    atualizar: async (tabela, id, campos) => rest('PATCH', tabela, porId(id), campos, 'return=minimal'),
    // Total gasto por mês, agregado no banco (não esbarra no limite de 1000 linhas do PostgREST).
    gastosPorMes: (desde) => rest('POST', 'rpc/gastos_por_mes', '', { p_user: userId, p_desde: desde }),
    apagar: async (tabela, id) => rest('DELETE', tabela, porId(id)),
  };
}

// Motivo do erro para o log, sem dados pessoais: só mensagens que nós mesmos geramos (formato conhecido).
const MOTIVO_SEGURO = /^(rest \d{3} [a-z_]+( [\w.]+)?|graph \d{3}( \d+){0,2}|chave do Supabase ausente ou não é secreta|config do envio inválida|destinatário inválido|tabela não permitida|user_id inválido|id inválido)$/;
export function motivoSeguro(e) {
  const msg = String(e?.message ?? '');
  return MOTIVO_SEGURO.test(msg) ? msg : `outro:${String(e?.name ?? 'Error').replace(/[^\w]/g, '').slice(0, 30)}`;
}
