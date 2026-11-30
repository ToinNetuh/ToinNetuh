import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'fs';
import { createHash, X509Certificate } from 'crypto';
import { gunzipSync } from 'zlib';
import http from 'http';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import sharp from 'sharp';
import { fotoDoZap, fotoDoDiscord } from './github_icon.js';
import { contribuicoes, sequencias } from './github_card.js';

// Site toinnetuh.com.br (servido pelo nginx a partir de /var/www/toinnetuh).
// - A cada 15 min grava /api/status.json: Tomoko online, diário, GitHub, status "Agora" e se os recados estão abertos.
// - Uma vez por dia atualiza as fotos de perfil (zap, Discord e Tomoko).
// - Recebe os recados do site (POST /api/recado -> 127.0.0.1:3013) e entrega no zap do dono.
// - Conta as visitas pelo log do nginx (/var/log/nginx/toinnetuh.access.log).
// - *site: card com visitas, recados, status e certificado; *site agora <texto>; *site recados [on|off].

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const ESTADO = join(RAIZ, 'dados', 'site_toin.json');
const AVATAR_TOMOKO = join(RAIZ, 'dados', 'tomoko_avatar.jpg');
const PASTA = '/var/www/toinnetuh';
const STATUS = join(PASTA, 'api', 'status.json');
const LOG = '/var/log/nginx/toinnetuh.access.log';
const CERT = '/etc/letsencrypt/live/toinnetuh.com.br/cert.pem';
const DOMINIO = 'toinnetuh.com.br';
const LOGIN = 'ToinNetuh';
const DIARIO = 'ToinNetuh/tomoko-diario';
const PORTA_RECADOS = 3013;
const INTERVALO = 15 * 60 * 1000;
const UM_DIA = 24 * 60 * 60 * 1000;
const OCULTOS = new Set(['ToinNetuh']); // o próprio repo do perfil não entra na lista
const DESCRICOES = { ToiniuBot: 'Meu primeiro bot, em JavaScript.' };
const FONTE_TITULO = "'Dela Gothic One', 'DejaVu Sans', sans-serif";
const FONTE_TEXTO = "'Zen Kaku Gothic New', 'DejaVu Sans', sans-serif";
const LIMITE_POR_HORA = 3;
const LIMITE_POR_DIA_IP = 6;
const LIMITE_POR_DIA = 40;

let estado = { ultimo: 0, fotos: 0, versoes: {}, agora: null, recadosOff: false, recados: [], recadosTotal: 0, visitas: {} };
try { estado = { ...estado, ...JSON.parse(readFileSync(ESTADO, 'utf8')) }; } catch {}
let iniciado = false;
let rodando = null;
let ultimoErro = null;
let ultimoOk = 0;
let servidor = null;
const porIp = new Map();

function salvar() {
  try { writeFileSync(ESTADO, JSON.stringify(estado)); } catch (e) { console.error('[site] salvar:', e.message); }
}

function env(nome) {
  if (process.env[nome]) return process.env[nome].trim();
  try { return (dotenv.parse(readFileSync(join(RAIZ, '.env')))[nome] || '').trim(); } catch { return ''; }
}

function gravar(caminho, conteudo) {
  mkdirSync(dirname(caminho), { recursive: true });
  const tmp = `${caminho}.tmp`;
  writeFileSync(tmp, conteudo);
  renameSync(tmp, caminho);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const diaBR = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
const quandoBR = (d = new Date()) => new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d).replace(',', '');
const num = (n) => new Intl.NumberFormat('pt-BR').format(n || 0);

// ---------------------------------------------------------------- GitHub e diário
async function gh(caminho, { comToken = true } = {}) {
  const tk = comToken ? env('GITHUB_TOKEN_PERFIL') : '';
  const r = await fetch(`https://api.github.com${caminho}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'tomoko-bot',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(tk && { Authorization: `Bearer ${tk}` }),
    },
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} em ${caminho.split('?')[0]}`);
  return r.json();
}

async function perfilGithub() {
  // sem token: assim só aparece o que é público
  const [u, lista] = await Promise.all([
    gh(`/users/${LOGIN}`, { comToken: false }),
    gh(`/users/${LOGIN}/repos?per_page=100&sort=pushed`, { comToken: false }),
  ]);
  const repos = lista
    .filter((r) => !r.fork && !r.private && !OCULTOS.has(r.name))
    .map((r) => {
      let descricao = DESCRICOES[r.name] || (r.description || '').trim();
      if (descricao.length < 6) descricao = '';
      return { nome: r.name, descricao, linguagem: r.language, estrelas: r.stargazers_count, atualizado: r.pushed_at, url: r.html_url };
    });
  const dias = await contribuicoes(LOGIN);
  let contrib = null;
  if (dias?.length) {
    const { atual, maior } = sequencias(dias);
    contrib = {
      total: dias.reduce((s, d) => s + (d.qtd || 0), 0),
      atual, maior,
      dias: dias.map((d) => ({ d: d.data, n: d.nivel, q: d.qtd })),
    };
  }
  return { login: u.login, seguidores: u.followers, reposPublicos: u.public_repos, desde: u.created_at, repos, contribuicoes: contrib };
}

async function diario() {
  if (!env('GITHUB_TOKEN_PERFIL')) return null;
  const arq = await gh(`/repos/${DIARIO}/contents/contador.json?ref=main`);
  const c = JSON.parse(Buffer.from(arq.content || '', 'base64').toString('utf8') || '{}');
  return {
    total: c.total || 0, sequencia: c.sequencia || 0, maior: c.maior || 0,
    desde: c.primeiroBr || null, ultimoDiaUTC: c.ultimoDiaUTC || null, ultimoQuando: c.ultimoQuando || null,
  };
}

// ---------------------------------------------------------------- fotos
async function gravarFoto(nome, buffer) {
  const jpg = await sharp(buffer).resize(256, 256, { fit: 'cover' }).jpeg({ quality: 86 }).toBuffer();
  const hash = createHash('sha256').update(jpg).digest('hex').slice(0, 10);
  const destino = join(PASTA, 'img', `${nome}.jpg`);
  if (estado.versoes[nome] !== hash || !existsSync(destino)) gravar(destino, jpg);
  estado.versoes[nome] = hash;
}

async function atualizarFotos(getSock, donoJid, telefone) {
  const sock = getSock?.();
  const tarefas = [
    ['discord', () => fotoDoDiscord()],
    ['zap', async () => { if (!sock) throw new Error('zap desconectado'); return fotoDoZap(sock, [`${telefone}@s.whatsapp.net`, donoJid].filter(Boolean)); }],
    ['tomoko', async () => {
      if (sock?.user?.id) {
        try {
          const url = await sock.profilePictureUrl(sock.user.id.replace(/:\d+@/, '@'), 'image');
          if (url) { const r = await fetch(url); if (r.ok) return Buffer.from(await r.arrayBuffer()); }
        } catch {}
      }
      if (existsSync(AVATAR_TOMOKO)) return readFileSync(AVATAR_TOMOKO);
      throw new Error('sem foto da Tomoko');
    }],
  ];
  let falhou = false;
  for (const [nome, pegar] of tarefas) {
    try { await gravarFoto(nome, await pegar()); }
    catch (e) { falhou = true; console.error(`[site] foto ${nome}:`, e.message); }
  }
  // se alguma foto falhou (ex.: zap ainda conectando), tenta de novo em ~30 min em vez de esperar 1 dia
  estado.fotos = falhou ? Date.now() - UM_DIA + 30 * 60 * 1000 : Date.now();
}

// ---------------------------------------------------------------- visitas (log do nginx)
const MESES = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const RE_LINHA = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "[^"]*" "([^"]*)"/;
const ROBO = /bot|crawl|spider|slurp|facebookexternalhit|telegram|discord|curl|wget|python|go-http|node|axios|preview|headless|monitor|uptime|lighthouse|scan|http-client|okhttp|java\//i;
const PAGINA = /^\/(index\.html)?(\?.*)?$/;

function lerLinhasLog() {
  const textos = [];
  for (const arq of [LOG, `${LOG}.1`]) { try { textos.push(readFileSync(arq, 'utf8')); } catch {} }
  for (let i = 2; i <= 14; i++) { try { textos.push(gunzipSync(readFileSync(`${LOG}.${i}.gz`)).toString('utf8')); } catch {} }
  return textos.join('\n').split('\n');
}

function contarVisitas() {
  const dias = new Map();
  for (const linha of lerLinhasLog()) {
    const m = RE_LINHA.exec(linha);
    if (!m) continue;
    const [, ip, dd, mon, aaaa, hh, mi, ss, tzh, tzm, metodo, caminho, cod, ua] = m;
    if (metodo !== 'GET' || !PAGINA.test(caminho) || !/^(200|304)$/.test(cod)) continue;
    const data = new Date(`${aaaa}-${MESES[mon]}-${dd}T${hh}:${mi}:${ss}${tzh}:${tzm}`);
    if (Number.isNaN(data.getTime())) continue;
    const dia = diaBR(data);
    if (!dias.has(dia)) dias.set(dia, { pessoas: new Set(), paginas: 0, previas: 0 });
    const d = dias.get(dia);
    if (/whatsapp/i.test(ua)) { d.previas++; continue; } // prévia de link no zap
    if (ROBO.test(ua)) continue;
    d.paginas++;
    d.pessoas.add(createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 12));
  }
  for (const [dia, d] of dias) estado.visitas[dia] = { u: d.pessoas.size, p: d.paginas, z: d.previas };
  const chaves = Object.keys(estado.visitas).sort();
  for (const k of chaves.slice(0, Math.max(0, chaves.length - 400))) delete estado.visitas[k];
}

function resumoVisitas() {
  try { contarVisitas(); } catch (e) { console.error('[site] visitas:', e.message); }
  const hoje = diaBR();
  const ultimos = [];
  for (let i = 6; i >= 0; i--) {
    const dia = diaBR(new Date(Date.now() - i * UM_DIA));
    ultimos.push({ dia, ...(estado.visitas[dia] || { u: 0, p: 0, z: 0 }) });
  }
  const total = Object.values(estado.visitas).reduce((s, v) => s + (v.u || 0), 0);
  return {
    hoje: estado.visitas[hoje]?.u || 0,
    semana: ultimos.reduce((s, v) => s + v.u, 0),
    previasSemana: ultimos.reduce((s, v) => s + v.z, 0),
    total, ultimos,
  };
}

// ---------------------------------------------------------------- status.json
function statusAtual() { try { return JSON.parse(readFileSync(STATUS, 'utf8')); } catch { return {}; } }

function escreverStatus(extra = {}) {
  const s = { ...statusAtual(), ...extra, agora: estado.agora?.texto ? estado.agora : null, recados: { ativo: !estado.recadosOff } };
  gravar(STATUS, JSON.stringify(s));
}

export async function atualizarSiteToin(getSock, { donoJid, telefone, fotos = false } = {}) {
  if (rodando) return rodando;
  rodando = (async () => {
    if (!existsSync(PASTA)) throw new Error(`a pasta ${PASTA} não existe (rode scripts/site_publicar.py)`);
    if (fotos || Date.now() - (estado.fotos || 0) > UM_DIA) await atualizarFotos(getSock, donoJid, telefone);

    const anterior = statusAtual();
    const [g, d] = await Promise.allSettled([perfilGithub(), diario()]);
    if (g.status === 'rejected') console.error('[site] github:', g.reason?.message);
    if (d.status === 'rejected') console.error('[site] diário:', d.reason?.message);

    const versao = (n) => (estado.versoes[n] && existsSync(join(PASTA, 'img', `${n}.jpg`)) ? `/img/${n}.jpg?v=${estado.versoes[n]}` : null);
    escreverStatus({
      atualizado: new Date().toISOString(),
      tomoko: { online: true, ligadaDesde: new Date(Date.now() - process.uptime() * 1000).toISOString() },
      diario: d.status === 'fulfilled' && d.value ? d.value : (anterior.diario || null),
      github: g.status === 'fulfilled' ? g.value : (anterior.github || null),
      avatares: Object.fromEntries(['zap', 'discord', 'tomoko'].map((n) => [n, versao(n)]).filter(([, v]) => v)),
    });
    try { contarVisitas(); } catch (e) { console.error('[site] visitas:', e.message); }
    estado.ultimo = Date.now(); salvar();
    ultimoOk = Date.now();
    ultimoErro = g.status === 'rejected' ? `GitHub: ${g.reason?.message}` : null;
  })().catch((e) => { ultimoErro = e.message; throw e; }).finally(() => { rodando = null; });
  return rodando;
}

// ---------------------------------------------------------------- recados
const limpar = (v, max, linhas = false) => {
  let s = String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  s = linhas ? s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
  return s.trim().slice(0, max);
};

async function receberRecado(corpo, ip, getSock, donoJid) {
  let d;
  try { d = JSON.parse(corpo); } catch { return [400, { erro: 'Não entendi o recado.' }]; }
  if (d.website) return [200, { ok: true }]; // pote de mel: robô preencheu o campo escondido
  if (estado.recadosOff) return [503, { erro: 'Os recados estão pausados agora. Me chama direto no WhatsApp.' }];
  const nome = limpar(d.nome, 60);
  const contato = limpar(d.contato, 80);
  const mensagem = limpar(d.mensagem, 600, true);
  if (nome.length < 2) return [400, { erro: 'Escreve o seu nome.' }];
  if (mensagem.length < 3) return [400, { erro: 'Escreve o recado.' }];
  if ((mensagem.match(/https?:\/\/|www\./gi) || []).length > 2) return [400, { erro: 'O recado tem links demais.' }];

  const agoraMs = Date.now();
  const chave = createHash('sha256').update(`recado|${ip}`).digest('hex').slice(0, 16);
  const lista = (porIp.get(chave) || []).filter((t) => agoraMs - t < UM_DIA);
  if (lista.filter((t) => agoraMs - t < 3600 * 1000).length >= LIMITE_POR_HORA || lista.length >= LIMITE_POR_DIA_IP) {
    return [429, { erro: 'Você já mandou vários recados. Tenta de novo mais tarde.' }];
  }
  const hoje = diaBR();
  const deHoje = estado.recados.filter((r) => diaBR(new Date(r.quando)) === hoje).length;
  if (deHoje >= LIMITE_POR_DIA) return [429, { erro: 'A caixa de recados encheu hoje. Me chama direto no WhatsApp.' }];

  const sock = getSock?.();
  if (!sock || !donoJid) return [503, { erro: 'A Tomoko está fora do ar agora. Me chama direto no WhatsApp.' }];
  const texto = [
    '💌 *Recado pelo site*',
    '',
    `👤 ${nome}`,
    contato ? `📇 ${contato}` : null,
    '',
    mensagem,
    '',
    `_${DOMINIO} · ${quandoBR()}_`,
  ].filter((l) => l !== null).join('\n');
  try {
    await Promise.race([
      sock.sendMessage(donoJid, { text: texto }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('tempo esgotado')), 15000)),
    ]);
  } catch (e) {
    console.error('[site] recado não entregue:', e.message);
    return [503, { erro: 'Não consegui entregar agora. Me chama direto no WhatsApp.' }];
  }
  lista.push(agoraMs);
  porIp.set(chave, lista);
  estado.recados = [{ quando: new Date().toISOString(), nome, contato, mensagem }, ...estado.recados].slice(0, 50);
  estado.recadosTotal = (estado.recadosTotal || 0) + 1;
  salvar();
  return [200, { ok: true }];
}

function ligarServidor(getSock, donoJid) {
  if (servidor) return;
  servidor = http.createServer((req, res) => {
    const responder = (cod, obj) => {
      res.writeHead(cod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (req.method !== 'POST' || !req.url.startsWith('/recado')) return responder(404, { erro: 'não achei' });
    let corpo = '';
    let grande = false;
    req.setEncoding('utf8');
    req.on('data', (c) => { corpo += c; if (corpo.length > 8192 && !grande) { grande = true; responder(413, { erro: 'Recado grande demais.' }); req.destroy(); } });
    req.on('end', async () => {
      if (grande) return;
      const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '');
      try { const [cod, obj] = await receberRecado(corpo, ip, getSock, donoJid); responder(cod, obj); }
      catch (e) { console.error('[site] recado:', e.message); responder(500, { erro: 'Deu erro aqui. Me chama direto no WhatsApp.' }); }
    });
  });
  servidor.on('error', (e) => { console.error('[site] servidor de recados:', e.message); servidor = null; });
  servidor.listen(PORTA_RECADOS, '127.0.0.1');
}

// ---------------------------------------------------------------- comandos do dono
export function definirAgora(texto) {
  const t = limpar(texto, 90);
  estado.agora = t ? { texto: t, quando: new Date().toISOString() } : null;
  salvar();
  try { escreverStatus(); } catch (e) { return `⚠️ salvei, mas não consegui gravar no site: ${e.message}`; }
  return t ? `📌 status do site: "${t}"\n(aparece na capa do ${DOMINIO} na hora)` : '📌 tirei o status "Agora" do site.';
}

export function alternarRecados(ligar) {
  estado.recadosOff = !ligar;
  salvar();
  try { escreverStatus(); } catch {}
  return ligar ? '💌 recados do site *abertos*. Chegam aqui no zap.' : '💌 recados do site *pausados*. O formulário some do site até você mandar *site recados on.';
}

export function listarRecados(n = 5) {
  const lista = estado.recados.slice(0, n);
  if (!lista.length) return `💌 nenhum recado pelo site ainda.${estado.recadosOff ? '\n(os recados estão pausados: *site recados on pra abrir)' : ''}`;
  const linhas = lista.map((r, i) => `${i + 1}. *${r.nome}*${r.contato ? ` (${r.contato})` : ''} · ${quandoBR(new Date(r.quando))}\n${r.mensagem.length > 220 ? r.mensagem.slice(0, 219) + '…' : r.mensagem}`);
  return `💌 *últimos recados do site* (${num(estado.recadosTotal)} no total, ${estado.recadosOff ? 'pausados' : 'abertos'})\n\n${linhas.join('\n\n')}`;
}

export function ogSite() {
  try { return readFileSync(join(PASTA, 'img', 'og.jpg')); } catch { return null; }
}

function diasCertificado() {
  try { return Math.floor((Date.parse(new X509Certificate(readFileSync(CERT)).validTo) - Date.now()) / UM_DIA); } catch { return null; }
}

async function noAr() {
  try {
    const r = await fetch(`https://${DOMINIO}/`, { method: 'HEAD', signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch { return false; }
}

function quebrar(texto, max, qtd) {
  const palavras = String(texto || '').split(/\s+/).filter(Boolean);
  const out = [];
  let atual = '';
  for (const p of palavras) {
    if ((`${atual} ${p}`).trim().length <= max) { atual = `${atual} ${p}`.trim(); continue; }
    if (atual) out.push(atual);
    atual = p.length > max ? `${p.slice(0, max - 1)}…` : p;
    if (out.length === qtd) break;
  }
  if (out.length < qtd && atual) out.push(atual);
  if (out.length === qtd && palavras.join(' ').length > out.join(' ').length) out[qtd - 1] = `${out[qtd - 1].slice(0, max - 1)}…`;
  return out.slice(0, qtd);
}

export async function cardSite() {
  const v = resumoVisitas();
  const st = statusAtual();
  const ar = await noAr();
  const cert = diasCertificado();
  const minutos = st.atualizado ? Math.round((Date.now() - Date.parse(st.atualizado)) / 60000) : null;
  const ultimo = estado.recados[0];
  const W = 1200, H = 675;

  // focos do painel grande
  let linhasFoco = '';
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const x1 = 270 + Math.cos(a) * 220, y1 = 300 + Math.sin(a) * 150;
    const x2 = 270 + Math.cos(a) * 700, y2 = 300 + Math.sin(a) * 700;
    linhasFoco += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#000" stroke-width="${i % 3 ? 1.2 : 2.6}"/>`;
  }
  // 7 dias em pontos de retícula
  const maxDia = Math.max(1, ...v.ultimos.map((d) => d.u));
  const semana = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  let barras = '';
  v.ultimos.forEach((d, i) => {
    const x = 462 + i * 33;
    const qtd = Math.round((d.u / maxDia) * 9);
    for (let j = 0; j < 9; j++) {
      const ativo = j < qtd || (j === 0 && d.u > 0);
      barras += `<circle cx="${x}" cy="${400 - j * 22}" r="${ativo ? 9 : 2.4}" fill="${ativo ? (i === 6 ? '#ff5aa5' : '#000') : '#b5b5b5'}"${ativo && i === 6 ? ' stroke="#000" stroke-width="2"' : ''}/>`;
    }
    const wd = new Date(`${d.dia}T12:00:00Z`).getUTCDay();
    barras += `<text x="${x}" y="436" font-family="${FONTE_TEXTO}" font-size="15" text-anchor="middle" fill="#000">${semana[wd]}</text>`;
  });

  const agoraTxt = estado.agora?.texto ? quebrar(estado.agora.texto, 24, 3) : ['sem status agora'];
  const recTxt = ultimo ? quebrar(`${ultimo.nome}: ${ultimo.mensagem}`, 30, 2) : ['nenhum recado ainda'];
  const rodape = [
    ar ? 'no ar' : 'FORA DO AR',
    cert !== null ? `certificado vence em ${cert} dias` : 'sem certificado',
    minutos !== null ? `dados de há ${minutos} min` : 'sem dados ainda',
    `recados ${estado.recadosOff ? 'pausados' : 'abertos'}`,
  ].join('   ✦   ');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="#fff"/>
  <defs><clipPath id="p1"><rect x="34" y="96" width="672" height="402"/></clipPath></defs>
  <g clip-path="url(#p1)" opacity=".9">${linhasFoco}</g>
  <rect x="34" y="96" width="672" height="402" fill="none" stroke="#000" stroke-width="6"/>
  <rect x="58" y="144" width="624" height="306" fill="#fff" stroke="#000" stroke-width="3"/>
  <text x="76" y="186" font-family="${FONTE_TEXTO}" font-size="24" font-weight="700" fill="#000">visitantes hoje</text>
  <text x="70" y="330" font-family="${FONTE_TITULO}" font-size="150" fill="#000">${esc(num(v.hoje))}</text>
  <text x="76" y="385" font-family="${FONTE_TEXTO}" font-size="24" fill="#000">7 dias: <tspan font-weight="700">${esc(num(v.semana))}</tspan>   total: <tspan font-weight="700">${esc(num(v.total))}</tspan></text>
  <text x="76" y="420" font-family="${FONTE_TEXTO}" font-size="20" fill="#555">prévias no zap (7 dias): ${esc(num(v.previasSemana))}</text>
  ${barras}

  <g transform="rotate(-1.5 200 52)"><rect x="34" y="26" width="372" height="52" fill="#000"/>
  <text x="54" y="63" font-family="${FONTE_TITULO}" font-size="28" fill="#fff">toinnetuh.com.br</text></g>

  <rect x="726" y="96" width="440" height="190" fill="#fff" stroke="#000" stroke-width="6"/>
  <rect x="746" y="114" width="92" height="34" rx="17" fill="#000"/>
  <text x="792" y="138" font-family="${FONTE_TITULO}" font-size="17" fill="#fff" text-anchor="middle">Agora</text>
  ${agoraTxt.map((l, i) => `<text x="750" y="${188 + i * 32}" font-family="${FONTE_TEXTO}" font-size="26" font-weight="500" fill="#000">${esc(l)}</text>`).join('')}

  <rect x="726" y="306" width="440" height="192" fill="#fff" stroke="#000" stroke-width="6"/>
  <text x="750" y="352" font-family="${FONTE_TITULO}" font-size="30" fill="#000">Recados</text>
  <text x="1142" y="356" font-family="${FONTE_TITULO}" font-size="44" fill="#000" text-anchor="end">${esc(num(estado.recadosTotal))}</text>
  <rect x="750" y="372" width="392" height="5" fill="#ff5aa5"/>
  ${recTxt.map((l, i) => `<text x="750" y="${418 + i * 30}" font-family="${FONTE_TEXTO}" font-size="22" fill="#000">${esc(l)}</text>`).join('')}

  <rect x="34" y="520" width="1132" height="72" fill="#000"/>
  <text x="600" y="566" font-family="${FONTE_TEXTO}" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">${esc(rodape)}</text>
  <text x="1166" y="640" font-family="${FONTE_TITULO}" font-size="30" fill="#000" text-anchor="end">つづく</text>
  <text x="34" y="640" font-family="${FONTE_TEXTO}" font-size="18" fill="#555">*site agora &lt;texto&gt;   ·   *site recados   ·   *site recados on|off</text>
</svg>`;
  const buffer = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
  const legenda = [
    `🌐 *${DOMINIO}* ${ar ? '— no ar ✅' : '— FORA DO AR ⚠️'}`,
    `👀 hoje: ${num(v.hoje)} · 7 dias: ${num(v.semana)} · total: ${num(v.total)}`,
    `💬 prévias do link no zap (7 dias): ${num(v.previasSemana)}`,
    `💌 recados: ${num(estado.recadosTotal)} (${estado.recadosOff ? 'pausados' : 'abertos'})`,
    `📌 agora: ${estado.agora?.texto || '—'}`,
    cert !== null ? `🔒 certificado vence em ${cert} dias` : '🔒 sem certificado',
    '',
    '*site agora <texto> · *site recados · *site recados on|off',
  ].join('\n');
  return { buffer, legenda };
}

// ---------------------------------------------------------------- liga tudo
export function iniciarSiteToin(getSock, donoJid, telefone) {
  if (iniciado) return;
  iniciado = true;
  ligarServidor(getSock, donoJid);
  const rodar = () => atualizarSiteToin(getSock, { donoJid, telefone }).catch((e) => console.error('[site] erro:', e.message));
  setTimeout(rodar, 60 * 1000);
  setInterval(rodar, INTERVALO);
  console.log('[site] ligado (toinnetuh.com.br: dados a cada 15 min, recados na porta 3013)');
}

// linha da seção Processos do *stats
export function statusSiteToin() {
  if (!existsSync(PASTA)) return '🔴 🌐 *site* — pasta do site não existe';
  if (ultimoErro) return `🔴 🌐 *site* — ${String(ultimoErro).slice(0, 70)}`;
  const quando = ultimoOk || estado.ultimo;
  if (!quando) return `${iniciado ? '🟡' : '🔴'} 🌐 *site* — toinnetuh.com.br · esperando a 1ª atualização`;
  const min = Math.round((Date.now() - quando) / 60000);
  const hoje = estado.visitas?.[diaBR()]?.u || 0;
  return `${iniciado && min < 40 ? '🟢' : '🔴'} 🌐 *site* — ${hoje} ${hoje === 1 ? 'visitante' : 'visitantes'} hoje · ${num(estado.recadosTotal)} recados · dados de ${min < 1 ? 'agora' : `há ${min} min`}`;
}
