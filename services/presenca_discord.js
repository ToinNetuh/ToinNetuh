// Presença do Toin no Discord para o site (toinnetuh.com.br).
// O bot do Discord (discordindex.js) chama ligarPresencaDiscord(client) e este módulo grava
// dados/presenca_discord.json sempre que o status ou as atividades do dono mudam.
// O services/site_toin.js lê esse arquivo e publica /api/presenca.json.
// Precisa do intent GuildPresences e de o bot estar num servidor junto com o dono.
import { writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const ARQ = join(RAIZ, 'dados', 'presenca_discord.json');
const TIPOS = ['jogando', 'transmitindo', 'ouvindo', 'assistindo', 'personalizado', 'competindo'];
// imagens só destes domínios vão para o site
const IMG_OK = /^https:\/\/(cdn\.discordapp\.com|media\.discordapp\.net|i\.scdn\.co)\//;

function imagem(a) {
  try {
    const url = a.assets?.largeImageURL?.({ size: 128 }) || a.assets?.smallImageURL?.({ size: 128 }) || null;
    return url && IMG_OK.test(url) ? url : null;
  } catch { return null; }
}

function resumo(presenca) {
  const atividades = (presenca?.activities || []).map((a) => ({
    tipo: TIPOS[a.type] || 'jogando',
    nome: a.name || '',
    detalhe: a.details || '',
    estado: a.state || '',
    emoji: a.emoji?.id ? null : (a.emoji?.name || null),
    inicio: a.timestamps?.start ? new Date(a.timestamps.start).getTime() : null,
    fim: a.timestamps?.end ? new Date(a.timestamps.end).getTime() : null,
    imagem: imagem(a),
  })).slice(0, 4);
  return { status: presenca?.status || 'offline', atividades };
}

let ultimo = '';
function gravar(dados) {
  const json = JSON.stringify(dados);
  if (json === ultimo) return;
  ultimo = json;
  try {
    mkdirSync(dirname(ARQ), { recursive: true });
    writeFileSync(ARQ + '.tmp', JSON.stringify({ ...dados, atualizado: Date.now() }));
    renameSync(ARQ + '.tmp', ARQ);
  } catch (e) { console.error('[presenca] gravar:', e.message); }
}

export function ligarPresencaDiscord(client) {
  const dono = String(process.env.DISCORD_OWNER_ID || '').trim();
  if (!dono) { console.log('[presenca] sem DISCORD_OWNER_ID, desligado'); return; }

  const atual = () => {
    for (const g of client.guilds.cache.values()) {
      const p = g.presences?.cache?.get(dono);
      if (p) return p;
    }
    return null;
  };

  client.once('ready', () => {
    gravar(resumo(atual()));
    console.log('[presenca] ligado (presença do dono no Discord para o site)');
  });
  client.on('presenceUpdate', (_antes, depois) => {
    if (depois?.userId !== dono) return;
    gravar(resumo(depois));
  });
  // se o bot cair e voltar, regrava o que estiver no cache
  client.on('shardResume', () => gravar(resumo(atual())));
}
