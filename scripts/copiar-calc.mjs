// Copia js/calc.js e js/sms.js para a Edge Function (o deploy do Supabase só empacota o que está em supabase/functions).
// Rode depois de mexer neles: npm run copiar-calc. Os testes (whatsapp e mensagens) falham se as cópias divergirem.
import { copyFileSync } from 'node:fs';
for (const f of ['calc.js', 'sms.js']) {
  copyFileSync(new URL(`../js/${f}`, import.meta.url), new URL(`../supabase/functions/_shared/${f}`, import.meta.url));
  console.log(`js/${f} → supabase/functions/_shared/${f}`);
}
