import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'fs';
import { createHash, X509Certificate, randomBytes, timingSafeEqual } from 'crypto';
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
// - *site foto: busca na hora as fotos de perfil (Discord, zap, Tomoko) em vez de esperar a de 1x por dia.
// - /api/presenca.json a cada 30 s: o que o dono está fazendo no Discord e se está online no zap.
// - *site painel: link privado para /bastidores (analytics: dias, origens, aparelhos, horários e o segredo da Albedo).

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

let ultimasFalhas = {};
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
  ultimasFalhas = {};
  for (const [nome, pegar] of tarefas) {
    try { await gravarFoto(nome, await pegar()); }
    catch (e) { falhou = true; ultimasFalhas[nome] = e.message; console.error(`[site] foto ${nome}:`, e.message); }
  }
  // se alguma foto falhou (ex.: zap ainda conectando), tenta de novo em ~30 min em vez de esperar 1 dia
  estado.fotos = falhou ? Date.now() - UM_DIA + 30 * 60 * 1000 : Date.now();
}

// ---------------------------------------------------------------- visitas (log do nginx)
const MESES = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const RE_LINHA = /^(\S+) \S+ \S+ \[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})\] "(\S+) (\S+)[^"]*" (\d{3}) \S+ "([^"]*)" "([^"]*)"/;
const ROBO = /bot|crawl|spider|slurp|facebookexternalhit|telegram|discord|curl|wget|python|go-http|node|axios|preview|headless|monitor|uptime|lighthouse|scan|http-client|okhttp|java\//i;
const PAGINA = /^\/(index\.html)?(\?.*)?$/;
const SEGREDO = /^\/api\/evento\?e=albedo$/;
const CELULAR = /mobi|android|iphone|ipad|ipod/i;
const horaBR = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' });
// nomes amigáveis para quem mandou a visita
const ORIGENS = [
  [/(^|\.)google\.|googlequicksearchbox/, 'Google'], [/(^|\.)bing\.com$/, 'Bing'], [/duckduckgo/, 'DuckDuckGo'],
  [/instagram/, 'Instagram'], [/facebook|fb\.com/, 'Facebook'], [/(^|\.)t\.co$|twitter|(^|\.)x\.com$/, 'X / Twitter'],
  [/linkedin|lnkd\.in/, 'LinkedIn'], [/github/, 'GitHub'], [/whatsapp/, 'WhatsApp'], [/discord/, 'Discord'],
  [/android\.gm$|mail\.google/, 'Gmail'], [/youtube|youtu\.be/, 'YouTube'], [/tiktok/, 'TikTok'], [/reddit/, 'Reddit'],
];
function origemDe(ref) {
  if (!ref || ref === '-') return 'Direto';
  let host;
  try { host = new URL(ref).hostname.replace(/^www\./, '').toLowerCase(); } catch { return 'Direto'; }
  if (!host || host === DOMINIO) return 'Direto';
  for (const [re, nome] of ORIGENS) if (re.test(host)) return nome;
  return host.length > 32 ? `${host.slice(0, 31)}…` : host;
}
const pessoa = (ip, ua) => createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 12);

function lerLinhasLog() {
  const textos = [];
  for (const arq of [LOG, `${LOG}.1`]) { try { textos.push(readFileSync(arq, 'utf8')); } catch {} }
  for (let i = 2; i <= 14; i++) { try { textos.push(gunzipSync(readFileSync(`${LOG}.${i}.gz`)).toString('utf8')); } catch {} }
  return textos.join('\n').split('\n');
}

function contarVisitas() {
  const dias = new Map();
  const dono = new Set(estado.donoAparelhos || []);
  for (const linha of lerLinhasLog()) {
    const m = RE_LINHA.exec(linha);
    if (!m) continue;
    const [, ip, dd, mon, aaaa, hh, mi, ss, tzh, tzm, metodo, caminho, cod, ref, ua] = m;
    if (metodo !== 'GET') continue;
    const ehPagina = PAGINA.test(caminho) && /^(200|304)$/.test(cod);
    const ehSegredo = SEGREDO.test(caminho) && cod === '204';
    if (!ehPagina && !ehSegredo) continue;
    const data = new Date(`${aaaa}-${MESES[mon]}-${dd}T${hh}:${mi}:${ss}${tzh}:${tzm}`);
    if (Number.isNaN(data.getTime())) continue;
    const dia = diaBR(data);
    if (!dias.has(dia)) dias.set(dia, { pessoas: new Set(), celular: new Set(), paginas: 0, previas: 0, origens: new Map(), horas: Array(24).fill(0), segredo: new Set() });
    const d = dias.get(dia);
    if (ehPagina && /whatsapp/i.test(ua)) { d.previas++; continue; } // prévia de link no zap
    if (ROBO.test(ua)) continue;
    const quem = pessoa(ip, ua);
    if (dono.has(quem)) continue; // o próprio Toin não conta
    if (ehSegredo) { d.segredo.add(quem); continue; }
    d.paginas++;
    d.horas[Number(horaBR.format(data)) % 24]++;
    if (!d.pessoas.has(quem)) {
      d.pessoas.add(quem);
      if (CELULAR.test(ua)) d.celular.add(quem);
      const o = origemDe(ref);
      d.origens.set(o, (d.origens.get(o) || 0) + 1);
    }
  }
  for (const [dia, d] of dias) {
    estado.visitas[dia] = { u: d.pessoas.size, p: d.paginas, z: d.previas, m: d.celular.size, s: d.segredo.size, h: d.horas, r: Object.fromEntries(d.origens) };
  }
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

const totalSegredo = () => Object.values(estado.visitas || {}).reduce((s, v) => s + (v.s || 0), 0);

function escreverStatus(extra = {}) {
  const s = { ...statusAtual(), ...extra, agora: estado.agora?.texto ? estado.agora : null, recados: { ativo: !estado.recadosOff }, segredo: totalSegredo() };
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
    try { contarVisitas(); } catch (e) { console.error('[site] visitas:', e.message); }
    escreverStatus({
      atualizado: new Date().toISOString(),
      tomoko: { online: true, ligadaDesde: new Date(Date.now() - process.uptime() * 1000).toISOString() },
      diario: d.status === 'fulfilled' && d.value ? d.value : (anterior.diario || null),
      github: g.status === 'fulfilled' ? g.value : (anterior.github || null),
      avatares: Object.fromEntries(['zap', 'discord', 'tomoko'].map((n) => [n, versao(n)]).filter(([, v]) => v)),
    });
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
    if (req.method === 'GET' && /^\/bastidores(\?|$)/.test(req.url)) {
      try { return bastidores(req, res); }
      catch (e) { console.error('[site] bastidores:', e.message); res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('deu erro nos bastidores'); }
    }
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
  <text x="34" y="640" font-family="${FONTE_TEXTO}" font-size="18" fill="#555">*site agora &lt;texto&gt;   ·   *site recados [on|off]   ·   *site painel   ·   *site foto</text>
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
    '*site agora <texto> · *site recados [on|off] · *site painel (bastidores) · *site foto (fotos de perfil agora)',
  ].join('\n');
  return { buffer, legenda };
}

// ---------------------------------------------------------------- bastidores (analytics só do dono)
// O link com a chave vai pelo *site painel. Na 1ª visita a chave vira um cookie e some da barra de endereço.
// O nginx não grava /bastidores no log, então a chave nunca fica no access.log.
const COOKIE = 'toin_bastidores';

function chaveBastidores(nova = false) {
  if (nova || !estado.painelChave) { estado.painelChave = randomBytes(24).toString('base64url'); salvar(); }
  return estado.painelChave;
}

export function linkBastidores(nova = false) {
  const k = chaveBastidores(nova);
  return [
    `📊 *bastidores do site*${nova ? ' (link novo, o antigo parou de funcionar)' : ''}`,
    '',
    `https://${DOMINIO}/bastidores?k=${k}`,
    '',
    '_Só você vê. Não manda esse link pra ninguém. Abrindo nele, as suas visitas param de contar nesse aparelho._',
    '_Vazou? *site painel novo troca a chave._',
  ].join('\n');
}

function confere(dada) {
  const certa = estado.painelChave;
  if (!certa || !dada) return false;
  const a = Buffer.from(String(dada)), b = Buffer.from(certa);
  return a.length === b.length && timingSafeEqual(a, b);
}

function lerCookie(req, nome) {
  for (const parte of String(req.headers.cookie || '').split(';')) {
    const [k, ...v] = parte.trim().split('=');
    if (k === nome) return v.join('=');
  }
  return '';
}

function bastidores(req, res) {
  const url = new URL(req.url, `https://${DOMINIO}`);
  const seguro = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };
  const k = url.searchParams.get('k');
  if (k) {
    if (!confere(k)) { res.writeHead(404, { ...seguro, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('não achei'); }
    res.writeHead(302, {
      ...seguro,
      Location: '/bastidores',
      'Set-Cookie': `${COOKIE}=${k}; Path=/bastidores; Max-Age=${90 * 24 * 3600}; HttpOnly; Secure; SameSite=Lax`,
    });
    return res.end();
  }
  if (!confere(lerCookie(req, COOKIE))) { res.writeHead(404, { ...seguro, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('não achei'); }
  // guarda este aparelho como "do dono" para as visitas dele não contarem
  const quem = pessoa(String(req.headers['x-real-ip'] || req.socket.remoteAddress || ''), String(req.headers['user-agent'] || ''));
  const aparelhos = estado.donoAparelhos || [];
  if (!aparelhos.includes(quem)) { estado.donoAparelhos = [quem, ...aparelhos].slice(0, 12); salvar(); }
  try { contarVisitas(); salvar(); } catch (e) { console.error('[site] visitas:', e.message); }
  res.writeHead(200, { ...seguro, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline' 'self'; script-src 'none'; img-src 'self' data:" });
  res.end(paginaBastidores());
}

function paginaBastidores() {
  const hoje = diaBR();
  const dias = [];
  for (let i = 29; i >= 0; i--) {
    const dia = diaBR(new Date(Date.now() - i * UM_DIA));
    dias.push({ dia, ...{ u: 0, p: 0, z: 0, m: 0, s: 0, h: null, r: null }, ...(estado.visitas[dia] || {}) });
  }
  const soma = (lista, c) => lista.reduce((s, d) => s + (d[c] || 0), 0);
  const ult7 = dias.slice(-7);
  const total = Object.values(estado.visitas).reduce((s, v) => s + (v.u || 0), 0);
  const ddmm = (dia) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
  const semana = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const wd = (dia) => semana[new Date(`${dia}T12:00:00Z`).getUTCDay()];

  // ---- visitantes por dia (30 dias): barras finas, hoje em rosa
  const W = 920, H = 250, base = 210, topo = 28, esq = 8, dir = 40;
  const maxU = Math.max(1, ...dias.map((d) => d.u));
  const passo = (W - esq - dir) / dias.length;
  const larg = Math.max(6, passo - 6);
  let barras = '', alvos = '', rotulos = '';
  dias.forEach((d, i) => {
    const x = esq + i * passo + (passo - larg) / 2;
    const h = d.u ? Math.max(4, ((base - topo) * d.u) / maxU) : 0;
    const ehHoje = d.dia === hoje;
    if (h) barras += `<path d="M${x.toFixed(1)} ${base}V${(base - h + 4).toFixed(1)}q0 -4 4 -4h${(larg - 8).toFixed(1)}q4 0 4 4V${base}Z" fill="${ehHoje ? '#ff5aa5' : '#000'}"${ehHoje ? ' stroke="#000" stroke-width="2"' : ''}/>`;
    else barras += `<rect x="${(x + larg / 2 - 2).toFixed(1)}" y="${base - 4}" width="4" height="4" rx="2" fill="#b5b5b5"/>`;
    const dica = `${wd(d.dia)} ${ddmm(d.dia)}: ${d.u} ${d.u === 1 ? 'visitante' : 'visitantes'}, ${d.p} ${d.p === 1 ? 'página vista' : 'páginas vistas'}, ${d.z} ${d.z === 1 ? 'prévia' : 'prévias'} no zap`;
    alvos += `<rect class="alvo" x="${(esq + i * passo).toFixed(1)}" y="${topo - 10}" width="${passo.toFixed(1)}" height="${base - topo + 34}"><title>${esc(dica)}</title></rect>`;
    if (i % 7 === 2 || ehHoje) rotulos += `<text x="${(x + larg / 2).toFixed(1)}" y="${base + 22}" text-anchor="middle" class="eixo${ehHoje ? ' forte' : ''}">${ehHoje ? 'hoje' : ddmm(d.dia)}</text>`;
    if (d.u && (d.u === maxU || ehHoje)) rotulos += `<text x="${(x + larg / 2).toFixed(1)}" y="${(base - h - 8).toFixed(1)}" text-anchor="middle" class="valor">${d.u}</text>`;
  });
  const grade = [0.5, 1].map((f) => `<line x1="0" x2="${W - dir + 6}" y1="${(base - (base - topo) * f).toFixed(1)}" y2="${(base - (base - topo) * f).toFixed(1)}" class="grade"/><text x="${W}" y="${(base - (base - topo) * f + 4).toFixed(1)}" text-anchor="end" class="eixo">${Math.round(maxU * f)}</text>`).join('');
  const grafDias = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Visitantes por dia nos últimos 30 dias">${grade}<line x1="0" x2="${W}" y1="${base}" y2="${base}" class="base"/>${barras}${rotulos}${alvos}</svg>`;

  // ---- horário (30 dias)
  const horas = Array(24).fill(0);
  dias.forEach((d) => (d.h || []).forEach((n, i) => { horas[i] += n || 0; }));
  const maxH = Math.max(1, ...horas);
  const pico = horas.indexOf(Math.max(...horas));
  const HW = 920, HH = 170, hb = 130, hp = HW / 24, hl = hp - 8;
  let grafHoras = '';
  horas.forEach((n, i) => {
    const x = i * hp + 4;
    const h = n ? Math.max(4, ((hb - 20) * n) / maxH) : 0;
    grafHoras += h
      ? `<path d="M${x.toFixed(1)} ${hb}V${(hb - h + 4).toFixed(1)}q0 -4 4 -4h${(hl - 8).toFixed(1)}q4 0 4 4V${hb}Z" fill="#000"/>`
      : `<rect x="${(x + hl / 2 - 2).toFixed(1)}" y="${hb - 4}" width="4" height="4" rx="2" fill="#b5b5b5"/>`;
    if (i % 3 === 0) grafHoras += `<text x="${(x + hl / 2).toFixed(1)}" y="${hb + 22}" text-anchor="middle" class="eixo">${String(i).padStart(2, '0')}h</text>`;
    if (n && i === pico) grafHoras += `<text x="${(x + hl / 2).toFixed(1)}" y="${(hb - h - 8).toFixed(1)}" text-anchor="middle" class="valor">${n}</text>`;
    grafHoras += `<rect class="alvo" x="${(i * hp).toFixed(1)}" y="0" width="${hp.toFixed(1)}" height="${hb + 26}"><title>${String(i).padStart(2, '0')}h: ${n} ${n === 1 ? 'página vista' : 'páginas vistas'}</title></rect>`;
  });
  grafHoras = `<svg viewBox="0 0 ${HW} ${HH}" role="img" aria-label="Páginas vistas por hora do dia, últimos 30 dias">${grafHoras}<line x1="0" x2="${HW}" y1="${hb}" y2="${hb}" class="base"/></svg>`;

  // ---- de onde vêm (30 dias)
  const origens = new Map();
  dias.forEach((d) => Object.entries(d.r || {}).forEach(([o, n]) => origens.set(o, (origens.get(o) || 0) + n)));
  const listaOrig = [...origens].sort((a, b) => b[1] - a[1]);
  const top = listaOrig.slice(0, 7);
  const resto = listaOrig.slice(7).reduce((s, [, n]) => s + n, 0);
  if (resto) top.push(['Outros', resto]);
  const maxO = Math.max(1, ...top.map(([, n]) => n));
  const totO = top.reduce((s, [, n]) => s + n, 0) || 1;
  const htmlOrig = top.length
    ? `<ul class="barras">${top.map(([o, n]) => `<li><span class="rot">${esc(o)}</span><span class="trilho"><span class="enchimento" style="width:${Math.max(2, (n / maxO) * 100).toFixed(1)}%"></span></span><span class="num">${n} <small>${Math.round((n / totO) * 100)}%</small></span></li>`).join('')}</ul>`
    : '<p class="vazio">Ainda ninguém chegou por aqui.</p>';

  // ---- celular x computador (30 dias)
  const u30 = soma(dias, 'u'), m30 = soma(dias, 'm');
  const pc = u30 ? Math.round((m30 / u30) * 100) : 0;
  const htmlAparelho = u30
    ? `<div class="divisao" role="img" aria-label="${pc}% no celular e ${100 - pc}% no computador"><span class="cel" style="width:${pc}%"></span><span class="pc" style="width:${100 - pc}%"></span></div>
       <p class="legenda"><span class="chip cel"></span>Celular <b>${pc}%</b> <span class="sep">·</span> <span class="chip pc"></span>Computador <b>${100 - pc}%</b></p>`
    : '<p class="vazio">Sem visitas nos últimos 30 dias.</p>';

  // ---- recados
  const recs = estado.recados.slice(0, 5);
  const htmlRecados = recs.length
    ? `<ul class="recados">${recs.map((r) => `<li><p class="quem"><b>${esc(r.nome)}</b>${r.contato ? ` · ${esc(r.contato)}` : ''} <span>${esc(quandoBR(new Date(r.quando)))}</span></p><p>${esc(r.mensagem.length > 240 ? `${r.mensagem.slice(0, 239)}…` : r.mensagem)}</p></li>`).join('')}</ul>`
    : '<p class="vazio">Nenhum recado ainda.</p>';

  const tabela = dias.slice().reverse().map((d) => `<tr><td>${wd(d.dia)} ${ddmm(d.dia)}</td><td>${d.u}</td><td>${d.p}</td><td>${d.m}</td><td>${d.z}</td><td>${d.s}</td></tr>`).join('');
  const tile = (rot, val, extra = '') => `<div class="tile${extra}"><p class="tile-rot">${rot}</p><p class="tile-val">${esc(num(val))}</p></div>`;
  const st = statusAtual();

  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Bastidores · ${DOMINIO}</title>
<link rel="icon" type="image/png" href="/img/favicon-32.png">
<style>
@font-face { font-family: "Dela Gothic One"; src: url("/fontes/dela-gothic-one.woff2?v=2") format("woff2"); font-display: swap; }
@font-face { font-family: "Zen Kaku Gothic New"; font-weight: 400; src: url("/fontes/zen-kaku-400.woff2") format("woff2"); font-display: swap; }
@font-face { font-family: "Zen Kaku Gothic New"; font-weight: 700; src: url("/fontes/zen-kaku-700.woff2") format("woff2"); font-display: swap; }
:root { --tinta:#000; --papel:#fff; --grifo:#ff5aa5; --cinza:#555; --display:"Dela Gothic One","Arial Black",sans-serif; --texto:"Zen Kaku Gothic New","Segoe UI",system-ui,sans-serif; }
* { box-sizing: border-box; } html { background: var(--papel); color: var(--tinta); font: 400 17px/1.55 var(--texto); }
body { margin: 0; } main { max-width: 1040px; margin: 0 auto; padding: 24px clamp(12px, 3vw, 28px) 56px; }
h1, h2, p, ul { margin: 0; }
.narracao { display: inline-block; background: var(--tinta); color: var(--papel); font: 400 clamp(20px, 2.4vw, 28px)/1.2 var(--display); padding: .4em .75em .45em; transform: rotate(-1.2deg); }
.topo { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 22px; }
.topo p { color: var(--cinza); font-size: 15px; } .topo a { font-weight: 700; }
.tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 14px; }
.tile { border: 4px solid var(--tinta); padding: 12px 16px 10px; background: var(--papel); }
.tile-rot { font-size: 14px; font-weight: 700; color: var(--cinza); } .tile-val { font: 400 clamp(32px, 4vw, 46px)/1.1 var(--display); }
.tile.forte { background: var(--tinta); color: var(--papel); } .tile.forte .tile-rot { color: #d6d6d6; }
.tile.forte .tile-val { text-decoration: underline 5px var(--grifo); text-underline-offset: 6px; }
.quadro { border: 4px solid var(--tinta); padding: clamp(16px, 2.4vw, 26px); margin-top: 14px; background: var(--papel); }
.quadro h2 { font: 400 clamp(19px, 2vw, 24px)/1.2 var(--display); margin-bottom: 4px; } .sub { color: var(--cinza); font-size: 14px; margin-bottom: 14px; }
.duas { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; } .duas > .quadro { margin-top: 0; } .linha2 { margin-top: 14px; }
svg { width: 100%; height: auto; display: block; overflow: visible; }
svg .grade { stroke: #d9d9d9; stroke-width: 1; } svg .base { stroke: var(--tinta); stroke-width: 2; }
svg text { font: 400 13px var(--texto); fill: var(--cinza); } svg .forte { fill: var(--tinta); font-weight: 700; }
svg .valor { font: 400 15px var(--display); fill: var(--tinta); }
svg .alvo { fill: transparent; } svg .alvo:hover { fill: rgba(0,0,0,.06); }
.barras { list-style: none; padding: 0; display: grid; gap: 8px; }
.barras li { display: grid; grid-template-columns: minmax(90px, 9em) 1fr auto; align-items: center; gap: 10px; font-size: 15px; }
.rot { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; }
.trilho { height: 14px; background: #eee; border-radius: 0 4px 4px 0; }
.enchimento { display: block; height: 100%; background: var(--tinta); border-radius: 0 4px 4px 0; }
.num { font-variant-numeric: tabular-nums; } .num small { color: var(--cinza); }
.divisao { display: flex; height: 34px; border: 3px solid var(--tinta); gap: 2px; background: var(--papel); }
.divisao .cel { background: var(--tinta); } .divisao .pc { background: radial-gradient(circle, var(--tinta) 0 1.3px, transparent 1.8px) 0 0 / 7px 7px; }
.legenda { margin-top: 10px; font-size: 15px; } .sep { color: var(--cinza); margin: 0 6px; }
.chip { display: inline-block; width: 13px; height: 13px; border: 2px solid var(--tinta); margin-right: 6px; vertical-align: -1px; }
.chip.cel { background: var(--tinta); } .chip.pc { background: radial-gradient(circle, var(--tinta) 0 1px, transparent 1.5px) 0 0 / 5px 5px; }
.recados { list-style: none; padding: 0; display: grid; gap: 12px; }
.recados li { border: 3px solid var(--tinta); border-radius: 22px; padding: 10px 16px; }
.quem { font-size: 14px; } .quem span { color: var(--cinza); }
.vazio { color: var(--cinza); }
details { margin-top: 14px; } summary { cursor: pointer; font-weight: 700; }
table { border-collapse: collapse; width: 100%; margin-top: 10px; font-size: 15px; font-variant-numeric: tabular-nums; }
th, td { border-bottom: 1px solid #ddd; padding: 5px 8px; text-align: right; } th:first-child, td:first-child { text-align: left; }
th { font-weight: 700; border-bottom: 2px solid var(--tinta); }
.rodape { margin-top: 26px; color: var(--cinza); font-size: 14px; }
@media (max-width: 760px) { .duas { grid-template-columns: 1fr; } .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style></head>
<body><main>
<div class="topo"><h1 class="narracao">Bastidores</h1><p>Contado agora, ${esc(quandoBR())} · <a href="/">ver o site</a></p></div>

<div class="tiles">
${tile('visitantes hoje', estado.visitas[hoje]?.u || 0, ' forte')}
${tile('últimos 7 dias', soma(ult7, 'u'))}
${tile('últimos 30 dias', u30)}
${tile('desde o começo', total)}
${tile('páginas vistas (7 dias)', soma(ult7, 'p'))}
${tile('prévias no zap (7 dias)', soma(ult7, 'z'))}
${tile('recados', estado.recadosTotal || 0)}
${tile('acharam o segredo', totalSegredo())}
</div>

<section class="quadro"><h2>Visitantes por dia</h2><p class="sub">Últimos 30 dias. Passe o mouse numa barra para ver o dia.</p>${grafDias}
<details><summary>Ver em tabela</summary><table><thead><tr><th>Dia</th><th>Visitantes</th><th>Páginas</th><th>No celular</th><th>Prévias zap</th><th>Segredo</th></tr></thead><tbody>${tabela}</tbody></table></details></section>

<div class="duas linha2">
<section class="quadro"><h2>De onde vêm</h2><p class="sub">Primeira visita de cada pessoa no dia, últimos 30 dias.</p>${htmlOrig}</section>
<section class="quadro"><h2>Celular ou computador</h2><p class="sub">Visitantes dos últimos 30 dias.</p>${htmlAparelho}</section>
</div>

<section class="quadro"><h2>Que horas o pessoal aparece</h2><p class="sub">Páginas vistas por hora (horário de Brasília), últimos 30 dias.${horas.some(Boolean) ? ` O pico é às ${String(pico).padStart(2, '0')}h.` : ''}</p>${grafHoras}</section>

<section class="quadro"><h2>Últimos recados</h2><p class="sub">${num(estado.recadosTotal || 0)} no total · ${estado.recadosOff ? 'pausados' : 'abertos'}</p>${htmlRecados}</section>

<p class="rodape">Robôs e prévias de link não contam como visita, e as suas visitas também não, nos aparelhos onde você abriu esta página. O log do nginx guarda 14 dias, e a Tomoko guarda os totais por dia. Dados do site atualizados ${st.atualizado ? esc(quandoBR(new Date(st.atualizado))) : '—'}.</p>
</main></body></html>`;
}

// ---------------------------------------------------------------- presença (Discord + zap) no contato do site
// /api/presenca.json a cada 30 s: status e atividades do Discord (gravados pelo bot em dados/presenca_discord.json)
// e se o dono está online no zap ou quando foi visto por último.
const PRESENCA = join(PASTA, 'api', 'presenca.json');
const PRESENCA_DISCORD = join(RAIZ, 'dados', 'presenca_discord.json');
const zapPresenca = { online: false, desde: null, vistoEm: null };
let sockOuvido = null;

function ouvirZap(getSock, alvos) {
  const sock = getSock?.();
  if (!sock?.ev) return null;
  if (sock !== sockOuvido) {
    sockOuvido = sock;
    const bases = alvos.map((a) => a.split('@')[0].split(':')[0]);
    sock.ev.on('presence.update', ({ presences }) => {
      for (const [jid, p] of Object.entries(presences || {})) {
        if (!bases.includes(String(jid).split('@')[0].split(':')[0])) continue;
        const agora = Date.now();
        const on = ['available', 'composing', 'recording'].includes(p?.lastKnownPresence);
        if (on) {
          if (!zapPresenca.online) zapPresenca.desde = agora;
          zapPresenca.online = true;
        } else {
          if (zapPresenca.online) zapPresenca.vistoEm = agora;
          zapPresenca.online = false;
          if (p?.lastSeen) zapPresenca.vistoEm = p.lastSeen * 1000;
        }
      }
    });
  }
  return sock;
}

function escreverPresenca(getSock, alvos) {
  const sock = ouvirZap(getSock, alvos);
  if (sock?.presenceSubscribe) for (const j of alvos) sock.presenceSubscribe(j).catch(() => {});
  let discord = null;
  try {
    const d = JSON.parse(readFileSync(PRESENCA_DISCORD, 'utf8'));
    discord = { status: d.status || 'offline', atividades: Array.isArray(d.atividades) ? d.atividades : [] };
  } catch {}
  if (zapPresenca.vistoEm && zapPresenca.vistoEm !== estado.zapVisto) { estado.zapVisto = zapPresenca.vistoEm; salvar(); }
  const zap = {
    online: zapPresenca.online,
    desde: zapPresenca.online ? zapPresenca.desde : null,
    vistoEm: zapPresenca.online ? null : (zapPresenca.vistoEm || estado.zapVisto || null),
  };
  gravar(PRESENCA, JSON.stringify({ discord, zap, atualizado: Date.now() }));
}

// ---------------------------------------------------------------- liga tudo
let ligacao = null;
export function iniciarSiteToin(getSock, donoJid, telefone) {
  if (iniciado) return;
  iniciado = true;
  ligacao = { getSock, donoJid, telefone };
  ligarServidor(getSock, donoJid);
  const rodar = () => atualizarSiteToin(getSock, { donoJid, telefone }).catch((e) => console.error('[site] erro:', e.message));
  setTimeout(rodar, 60 * 1000);
  setInterval(rodar, INTERVALO);
  const alvosZap = [...new Set([telefone && `${telefone}@s.whatsapp.net`, donoJid].filter(Boolean))];
  const presenca = () => { try { escreverPresenca(getSock, alvosZap); } catch (e) { console.error('[site] presença:', e.message); } };
  setTimeout(presenca, 20 * 1000);
  setInterval(presenca, 30 * 1000);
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

// *site foto: busca agora as fotos de perfil (Discord, zap, Tomoko) e já atualiza o site
export async function atualizarFotosAgora() {
  if (!ligacao) throw new Error('o site ainda não foi ligado');
  if (rodando) await rodando.catch(() => {}); // espera a rodada normal acabar pra não pular as fotos
  const antes = { ...estado.versoes };
  await atualizarSiteToin(ligacao.getSock, { donoJid: ligacao.donoJid, telefone: ligacao.telefone, fotos: true });
  const NOMES = { discord: 'Discord', zap: 'WhatsApp', tomoko: 'Tomoko' };
  const linhas = Object.entries(NOMES).map(([n, rotulo]) => {
    if (ultimasFalhas[n]) return `⚠️ ${rotulo}: não consegui (${String(ultimasFalhas[n]).slice(0, 60)})`;
    return estado.versoes[n] !== antes[n] ? `✅ ${rotulo}: foto nova` : `▫️ ${rotulo}: igual`;
  });
  return `📸 *fotos do site*\n${linhas.join('\n')}\n\nO site já está com elas. Se a página estiver aberta, é só recarregar.`;
}
