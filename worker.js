// Cloudflare Worker - envia avisos ao bot do Telegram.
// Variaveis no painel do Cloudflare (Settings > Variables and Secrets):
//   TELEGRAM_TOKEN (Secret) | CHAT_ID | ALLOWED_ORIGIN (ex.: https://ricardomelosalles.github.io)
export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const lista = String(env.ALLOWED_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean);
    const permitido = lista.includes(origin);
    const cors = {
      'Vary': 'Origin',
      'Access-Control-Allow-Origin': permitido ? origin : (lista[0] || ''),
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST' || !permitido)
      return new Response('proibido', { status: 403, headers: cors });
    let d;
    try { d = await req.json(); } catch { return new Response('invalido', { status: 400, headers: cors }); }
    const t = (x, n = 60) => String(x ?? '').slice(0, n);
    const n = x => Math.max(0, parseInt(x, 10) || 0);
    const dataBR = s => { const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}/${m[2]}/${m[1]}` : t(s, 10); };
    let texto;
    if (d.tipo === 'teste') {
      texto = `✅ TESTE DE CONEXÃO | CONTROLE DE TEMPERATURAS\n\n🏢 Filial: ${t(d.filial)}\n👤 Fiscal: ${t(d.fiscal) || '-'}\n\nO aviso de horário finalizado está funcionando.`;
    } else if (d.tipo === 'fim') {
      const lista = Array.isArray(d.criticos) ? d.criticos.slice(0, 15).map(x => '• ' + t(x, 140)).join('\n') : '';
      const mais = n(d.mais);
      texto = `✅ HORÁRIO FINALIZADO | CONTROLE DE TEMPERATURAS\n\n` +
        `🏢 Filial: ${t(d.filial)}\n` +
        `📅 Data: ${dataBR(d.data)} • Horário: ${t(d.horario, 5)}\n` +
        `👤 Fiscal: ${t(d.fiscal) || '-'}\n\n` +
        (d.semAf ? `⚠️ Horário concluído SEM AFERIÇÃO.\nGerência: ${t(d.semAf, 140)}\n` :
          `📊 Aferidos: ${n(d.total)} • OK: ${n(d.ok)} • Atenção: ${n(d.atencao)} • Crítico: ${n(d.critico)}\n`) +
        (n(d.critico) > 0 ? `\n🔴 CRÍTICOS:\n${lista}${mais ? `\n• e mais ${mais}…` : ''}\n` : (d.semAf ? '' : `\n🟢 Nenhum equipamento crítico.\n`)) +
        (d.dia ? `\n🏁 Todos os horários do dia foram finalizados.\n` : '') +
        `\nNotificação automática do aplicativo CONTROLE DE TEMPERATURAS.`;
    } else {
      return new Response('invalido', { status: 400, headers: cors });
    }
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.CHAT_ID, text: texto })
    });
    return new Response(r.ok ? 'ok' : 'erro', { status: r.ok ? 200 : 502, headers: cors });
  }
};
