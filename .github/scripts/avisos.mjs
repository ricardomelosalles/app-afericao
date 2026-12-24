// Avisos do App Aferição no Telegram, rodando no GitHub Actions a cada 5 minutos.
// ▶️ aferição iniciada (mesmo antes do horário previsto) • ✅ aferição finalizada • ⏳ não iniciada 30 min depois do horário
// ⏰ não finalizada 1 hora depois do horário • 🚨 temperatura CRÍTICA
// Token, chat IDs e login ficam nos Secrets do repositório (nunca neste arquivo).
import fs from 'node:fs';

const AF = {
  PROJETO: 'controle-temperaturas-245',
  CHAVE_WEB: 'AIzaSyCBwsVRuqyv8mYTiRAK65_VWML44Q2WCfw', // chave pública do app (a mesma do index.html)
  HORARIOS: ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'],
  NAO_INICIADA_MIN: 30, // ⏳ avisa se ninguém começou 30 min depois do horário
  APOS_HORARIO_MIN: 60, // ⏰ avisa se não foi finalizada 1 hora depois do horário
  JANELA_MIN: 150,     // não manda aviso velho (mais de 2h30 depois do prazo)
  ANTECIPADA_MIN: 180, // a aferição pode começar até 3 horas antes do horário previsto
  CRITICO_HORAS: 3,    // crítico: só avisa leituras das últimas 3 horas
  TZ: 'America/Fortaleza',
  FILIAL: '245'
};

const env = process.env;
const ARQ_ESTADO = env.AF_ESTADO || 'estado/avisos.json';
const agora = Number(env.AF_AGORA_MS) || Date.now(); // AF_AGORA_MS só é usado nas simulações

function config() {
  const faltam = ['TELEGRAM_BOT_TOKEN', 'AF_CHAT_IDS', 'AF_EMAIL', 'AF_SENHA'].filter(k => !env[k]);
  if (faltam.length) throw new Error('Faltam os Secrets: ' + faltam.join(', '));
  const chats = env.AF_CHAT_IDS.split(',').map(s => s.trim()).filter(Boolean);
  const horarios = (env.AF_HORARIOS || AF.HORARIOS.join(',')).split(',').map(s => s.trim()).filter(s => AF.HORARIOS.includes(s));
  return { chats, horarios, critico: String(env.AF_AVISAR_CRITICO || 'SIM').toUpperCase() !== 'NAO' };
}

const dataTxt = ms => new Intl.DateTimeFormat('en-CA', { timeZone: AF.TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const quando = (data, t) => new Date(data + 'T' + t + ':00-03:00').getTime(); // Fortaleza: UTC-3, sem horário de verão
const hhmm = ms => new Intl.DateTimeFormat('pt-BR', { timeZone: AF.TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
// "2h antes do horário", "35 min depois do horário", "no horário"
function relacaoHorario(inicio, hora) {
  const min = Math.round((hora - inicio) / 60000);
  const dur = m => { const h = Math.floor(m / 60), r = m % 60; return h ? h + 'h' + (r ? String(r).padStart(2, '0') : '') : r + ' min'; };
  if (min >= 5) return dur(min) + ' antes do horário';
  if (min <= -5) return dur(-min) + ' depois do horário';
  return 'no horário';
}
// Hora de início; com a data quando for outro dia (a das 00:00 começada às 23:30 da véspera)
const inicioTxt = (ms, d) => hhmm(ms) + (dataTxt(ms) !== d ? ' de ' + dataTxt(ms).split('-').reverse().slice(0, 2).join('/') : '');
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function lerEstado() {
  try { return JSON.parse(fs.readFileSync(ARQ_ESTADO, 'utf8')); } catch { return null; }
}
function gravarEstado(e) {
  for (const k of Object.keys(e.avisados)) if (agora - e.avisados[k] > 3 * 864e5) delete e.avisados[k];
  fs.mkdirSync(ARQ_ESTADO.split('/').slice(0, -1).join('/') || '.', { recursive: true });
  fs.writeFileSync(ARQ_ESTADO, JSON.stringify(e));
}

let token = null;
async function entrar() {
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + AF.CHAVE_WEB, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.AF_EMAIL, password: env.AF_SENHA, returnSecureToken: true })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.idToken) throw new Error('Login no Firebase falhou: ' + ((j.error && j.error.message) || r.status));
  token = j.idToken;
  return token;
}

async function lerHorario(data, t) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + AF.PROJETO + '/databases/(default)/documents/afericoes/' + data + '_' + t.replace(':', '');
  let r = await fetch(url, { headers: { Authorization: 'Bearer ' + (token || await entrar()) } });
  if (r.status === 401 || r.status === 403) r = await fetch(url, { headers: { Authorization: 'Bearer ' + await entrar() } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Firestore HTTP ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const f = (await r.json()).fields || {};
  const txt = v => (v && (v.stringValue !== undefined ? v.stringValue : v.integerValue !== undefined ? String(v.integerValue) : '')) || '';
  const regs = {};
  const m = (f.registros && f.registros.mapValue && f.registros.mapValue.fields) || {};
  for (const id of Object.keys(m)) {
    const g = (m[id].mapValue && m[id].mapValue.fields) || {};
    regs[id] = { equip: txt(g.equip), prod: txt(g.prod), status: txt(g.status), obs: txt(g.obs), nome: txt(g.nome), limite: txt(g.limite), atualizado: txt(g.atualizado), feito: !!(g.feito && g.feito.booleanValue) };
  }
  const tempos = Object.values(regs).filter(r => r.feito).map(r => new Date(r.atualizado).getTime()).filter(n => !isNaN(n));
  const sa = f.semAfericao && f.semAfericao.mapValue && f.semAfericao.mapValue.fields;
  const fechadoEm = new Date(txt(f.fechadoEm)).getTime();
  return { fechadoEm: isNaN(fechadoEm) ? null : fechadoEm, fechadoPor: txt(f.fechadoPor), semAf: sa ? { ausente: !!(sa.ausente && sa.ausente.booleanValue) } : null, fechado: !!(f.fechado && f.fechado.booleanValue), qtd: Number(txt(f.qtd) || 0), fiscal: txt(f.fiscal), registros: regs, iniciou: tempos.length ? Math.min(...tempos) : null };
}

async function telegram(texto, chatId) {
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: texto, parse_mode: 'HTML', disable_web_page_preview: true })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error('Telegram HTTP ' + r.status + ': ' + (j.description || ''));
}

async function principal() {
  const cfg = config();

  if (String(env.AF_TESTE || '').toLowerCase() === 'sim') {
    const doc = await lerHorario(dataTxt(agora), '00:00');
    for (const id of cfg.chats) {
      await telegram('🧪 <b>TESTE | AFERIÇÃO DE TEMPERATURAS</b>\nConexão com o app OK (' + (doc ? 'horário 00:00 de hoje encontrado' : 'horário 00:00 de hoje ainda sem registro') + ').\nNenhum alerta real foi gerado.', id);
      console.log('Teste enviado para', id);
    }
    return;
  }

  // Primeira execução (ou estado perdido): começa do zero, sem avisos retroativos
  const estado = lerEstado() || { inicio: agora, avisados: {} };
  const docs = {};
  const ler = async (d, t) => { const k = d + ' ' + t; if (!(k in docs)) docs[k] = await lerHorario(d, t); return docs[k]; };
  let enviados = 0;
  const enviar = async (chave, linhas) => {
    const texto = linhas.filter(x => x !== '').join('\n');
    let algum = false;
    for (const id of cfg.chats) {
      try { await telegram(texto, id); algum = true; } catch (e) { console.log('Falha ao enviar para ' + id + ': ' + e.message); }
    }
    if (algum) { estado.avisados[chave] = agora; enviados++; } // se ninguém recebeu, tenta de novo na próxima
  };

  try {
  // Ontem, hoje e amanhã: amanhã entra para a aferição das 00:00 começada antes da meia-noite
  for (const diasAtras of [1, 0, -1]) {
    const d = dataTxt(agora - diasAtras * 864e5);
    const dBR = d.split('-').reverse().join('/');
    for (const t of AF.HORARIOS) {
      const hora = quando(d, t);
      // Olha cada horário desde 3 horas antes (aferição adiantada) até 6 horas depois
      if (hora - agora > AF.ANTECIPADA_MIN * 60000 || agora - hora > 6 * 3600000) continue;

      const rodape = ['', '<i>Notificação automática do App Aferição.</i>'];

      // ▶️ Iniciada: avisa assim que alguém começa, mesmo antes do horário previsto
      {
        const doc = await ler(d, t);
        const chI = 'I ' + d + ' ' + t;
        if (doc && doc.iniciou && doc.iniciou >= estado.inicio && !estado.avisados[chI] && agora - doc.iniciou <= AF.JANELA_MIN * 60000) {
          await enviar(chI, [
            '▶️ <b>AFERIÇÃO INICIADA | TEMPERATURAS</b>', '',
            '🏬 <b>Filial:</b> ' + AF.FILIAL,
            '📅 <b>Horário previsto:</b> ' + t + ' de ' + dBR,
            '🕒 <b>Iniciada às:</b> ' + inicioTxt(doc.iniciou, d) + ' (' + relacaoHorario(doc.iniciou, hora) + ')',
            doc.fiscal ? '👤 <b>Fiscal:</b> ' + esc(doc.fiscal) : '',
            doc.fechado ? '✅ Já finalizada.' : '', ...rodape
          ]);
        }
      }

      // ✅ Finalizada: avisa assim que o horário é finalizado (para todos os chat IDs)
      {
        const doc = await ler(d, t);
        const chF = 'F ' + d + ' ' + t;
        if (doc && doc.fechado && doc.fechadoEm && doc.fechadoEm >= estado.inicio && !estado.avisados[chF] && agora - doc.fechadoEm <= AF.JANELA_MIN * 60000) {
          const regs = Object.values(doc.registros).filter(r => r.feito);
          const ok = regs.filter(r => r.status === 'OK').length;
          const at = regs.filter(r => r.status === 'ATENÇÃO').length;
          const cr = regs.filter(r => r.status === 'CRÍTICO');
          const quem = doc.fiscal || doc.fechadoPor;
          await enviar(chF, [
            '✅ <b>AFERIÇÃO FINALIZADA | TEMPERATURAS</b>', '',
            '🏬 <b>Filial:</b> ' + AF.FILIAL,
            '📅 <b>Horário previsto:</b> ' + t + ' de ' + dBR,
            '🕒 <b>Finalizada às:</b> ' + hhmm(doc.fechadoEm),
            quem ? '👤 <b>Fiscal:</b> ' + esc(quem) : '',
            doc.semAf ? '📝 <b>Finalizada SEM aferição</b> (' + (doc.semAf.ausente ? 'gerência ausente, com justificativa' : 'com assinatura da gerência') + ').' : '📊 <b>Equipamentos:</b> ' + regs.length + ' aferido(s) — ' + ok + ' OK, ' + at + ' atenção, ' + cr.length + ' crítico',
            !doc.semAf && cr.length ? '🚨 <b>Críticos:</b> ' + cr.slice(0, 10).map(r => esc(r.nome || 'equipamento')).join(', ') + (cr.length > 10 ? ' e mais ' + (cr.length - 10) : '') : '', ...rodape
          ]);
        }
      }

      // ⏳ Não iniciada 30 min depois do horário
      const limiteN = hora + AF.NAO_INICIADA_MIN * 60000;
      const chN = 'N ' + d + ' ' + t;
      if (cfg.horarios.includes(t) && agora >= limiteN && agora - limiteN <= AF.JANELA_MIN * 60000 && limiteN >= estado.inicio && !estado.avisados[chN]) {
        const doc = await ler(d, t);
        if (!(doc && (doc.qtd || doc.fechado))) {
          await enviar(chN, [
            '⏳ <b>AFERIÇÃO NÃO INICIADA | TEMPERATURAS</b>', '',
            '🏬 <b>Filial:</b> ' + AF.FILIAL,
            '📅 <b>Horário previsto:</b> ' + t + ' de ' + dBR,
            '⚠️ Passaram ' + AF.NAO_INICIADA_MIN + ' minutos do horário e a aferição ainda não foi iniciada.', ...rodape
          ]);
        }
      }

      // ⏰ Não finalizada 1 hora depois do horário
      const prazo = hora + AF.APOS_HORARIO_MIN * 60000;
      const chA = 'A ' + d + ' ' + t;
      if (cfg.horarios.includes(t) && agora >= prazo && agora - prazo <= AF.JANELA_MIN * 60000 && prazo >= estado.inicio && !estado.avisados[chA]) {
        const doc = await ler(d, t);
        if (!(doc && doc.fechado)) {
          await enviar(chA, [
            '⏰ <b>AFERIÇÃO ATRASADA | TEMPERATURAS</b>', '',
            '🏬 <b>Filial:</b> ' + AF.FILIAL,
            '📅 <b>Horário previsto:</b> ' + t + ' de ' + dBR,
            '⌛ <b>Situação:</b> ' + (doc && doc.qtd ? 'iniciada às ' + (doc.iniciou ? inicioTxt(doc.iniciou, d) + ' (' + relacaoHorario(doc.iniciou, hora) + ')' : '?') + ' e não finalizada (' + doc.qtd + ' equipamento(s) registrado(s))' : 'não iniciada'),
            doc && doc.fiscal ? '👤 <b>Fiscal:</b> ' + esc(doc.fiscal) : '',
            '⚠️ Passou 1 hora do horário e a aferição não foi finalizada.', ...rodape
          ]);
        }
      }

      // 🚨 Crítico
      if (cfg.critico) {
        const doc = await ler(d, t);
        if (!doc) continue;
        for (const [id, r] of Object.entries(doc.registros)) {
          if (!r.feito || r.status !== 'CRÍTICO') continue;
          const em = new Date(r.atualizado || 0).getTime();
          const chC = 'C ' + d + ' ' + t + ' ' + id;
          if (estado.avisados[chC] || em < estado.inicio || agora - em > AF.CRITICO_HORAS * 3600000) continue;
          await enviar(chC, [
            '🚨 <b>TEMPERATURA CRÍTICA | AFERIÇÃO</b>', '',
            '🏬 <b>Filial:</b> ' + AF.FILIAL,
            '📅 <b>Horário previsto:</b> ' + t + ' de ' + dBR,
            '❄️ <b>Equipamento:</b> ' + esc(r.nome || 'ID ' + id),
            '🌡️ <b>Leitura:</b> equip ' + esc(r.equip || '-') + '° / prod ' + esc(r.prod || '-') + '°' + (r.limite ? ' (faixa ' + esc(r.limite) + ')' : ''),
            r.obs ? '📝 <b>Providência:</b> ' + esc(r.obs) : '',
            doc.fiscal ? '👤 <b>Fiscal:</b> ' + esc(doc.fiscal) : '',
            '🔁 O app pede reaferição em 30 minutos.', '',
            '<i>Notificação automática do App Aferição.</i>'
          ]);
        }
      }
    }
  }
  } finally { gravarEstado(estado); } // guarda o que já foi avisado mesmo se der erro no meio
  console.log('Verificação concluída. Avisos enviados: ' + enviados);
}

principal().catch(e => { console.error('ERRO: ' + e.message); process.exit(1); });
