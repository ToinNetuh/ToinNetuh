import shutil, subprocess, sys, os, time

# Liga o comando *site na Tomoko (index.js). O services/site_toin.js novo já precisa estar gravado.
os.chdir('/root/tomoko')
ARQ = 'index.js'
TROCAS = [
    ("  import { iniciarSiteToin } from './services/site_toin.js';\n",
     "  import { iniciarSiteToin, cardSite, definirAgora, alternarRecados, listarRecados, ogSite } from './services/site_toin.js';\n"),
    ("if (/^\\*diario(?:\\s|$)/i.test(t))   return 'diario';\n",
     "if (/^\\*diario(?:\\s|$)/i.test(t))   return 'diario';\n"
     "if (/^\\*site(?:\\s|$)/i.test(t))     return 'site';\n"),
    ("// ── *githubicon: troca agora o ícone do README do GitHub pela foto do zap (só o dono) ──\n",
     "// ── *site [agora <texto> | recados [on|off]]: site toinnetuh.com.br (painel e controles só pro dono) ──\n"
     "if (comando === 'site') {\n"
     "  const _siteDono = eCriador || ehDono(senderPhone || senderNum);\n"
     "  const _siteArg = textoLimpo.replace(/^\\*site\\s*/i, '').trim();\n"
     "  try {\n"
     "    if (!_siteDono) {\n"
     "      const _og = ogSite();\n"
     "      if (_og) await sock.sendMessage(from, { image: _og, caption: '🌐 site do Toin: https://toinnetuh.com.br' }, { quoted: msg });\n"
     "      else await enviarResposta(sock, from, msg, '🌐 site do Toin: https://toinnetuh.com.br');\n"
     "      return true;\n"
     "    }\n"
     "    const _siteAgora = _siteArg.match(/^agora\\b\\s*([\\s\\S]*)$/i);\n"
     "    if (_siteAgora) { await enviarResposta(sock, from, msg, definirAgora(_siteAgora[1])); return true; }\n"
     "    const _siteRec = _siteArg.match(/^recados?\\b\\s*(on|off)?\\s*$/i);\n"
     "    if (_siteRec) { await enviarResposta(sock, from, msg, _siteRec[1] ? alternarRecados(_siteRec[1].toLowerCase() === 'on') : listarRecados()); return true; }\n"
     "    const { buffer: _siteImg, legenda: _siteLeg } = await cardSite();\n"
     "    await sock.sendMessage(from, { image: _siteImg, caption: _siteLeg }, { quoted: msg });\n"
     "  } catch (e) {\n"
     "    await enviarResposta(sock, from, msg, `⚠️ ${e.message}`);\n"
     "  }\n"
     "  return true;\n"
     "}\n"
     "\n"
     "// ── *githubicon: troca agora o ícone do README do GitHub pela foto do zap (só o dono) ──\n"),
    # v2: *site painel manda o link privado dos bastidores (analytics), só no privado
    ("  import { iniciarSiteToin, cardSite, definirAgora, alternarRecados, listarRecados, ogSite } from './services/site_toin.js';\n",
     "  import { iniciarSiteToin, cardSite, definirAgora, alternarRecados, listarRecados, ogSite, linkBastidores } from './services/site_toin.js';\n"),
    ("    const _siteAgora = _siteArg.match(/^agora\\b\\s*([\\s\\S]*)$/i);\n",
     "    if (/^(painel|bastidores)\\b/i.test(_siteArg)) {\n"
     "      if (String(from).endsWith('@g.us')) { await enviarResposta(sock, from, msg, '🔒 o link dos bastidores só vai no privado. Me manda *site painel lá.'); return true; }\n"
     "      await enviarResposta(sock, from, msg, linkBastidores(/\\bnov[oa]\\b/i.test(_siteArg)));\n"
     "      return true;\n"
     "    }\n"
     "    const _siteAgora = _siteArg.match(/^agora\\b\\s*([\\s\\S]*)$/i);\n"),
    # v3: *site foto busca as fotos de perfil na hora
    ("  import { iniciarSiteToin, cardSite, definirAgora, alternarRecados, listarRecados, ogSite, linkBastidores } from './services/site_toin.js';\n",
     "  import { iniciarSiteToin, cardSite, definirAgora, alternarRecados, listarRecados, ogSite, linkBastidores, atualizarFotosAgora } from './services/site_toin.js';\n"),
    ("    const _siteAgora = _siteArg.match(/^agora\\b\\s*([\\s\\S]*)$/i);\n",
     "    if (/^fotos?\\b/i.test(_siteArg)) { await enviarResposta(sock, from, msg, await atualizarFotosAgora()); return true; }\n"
     "    const _siteAgora = _siteArg.match(/^agora\\b\\s*([\\s\\S]*)$/i);\n"),
]

# o que prova que cada troca já foi feita (ou foi superada por uma troca de versão mais nova)
MARCAS = [
    "listarRecados, ogSite",
    "return 'site';",
    "if (comando === 'site') {",
    "linkBastidores } from './services/site_toin.js'",
    "linkBastidores(/",
    "linkBastidores, atualizarFotosAgora }",
    "await atualizarFotosAgora()",
]
assert len(MARCAS) == len(TROCAS)

s = open(ARQ, encoding='utf-8').read()
original = s
for (velho, novo), marca in zip(TROCAS, MARCAS):
    if marca in s:
        continue  # já aplicado
    n = s.count(velho)
    if n != 1:
        sys.exit(f'âncora apareceu {n} vezes: {velho[:80]!r}')
    s = s.replace(velho, novo)
if s == original:
    print('já estava aplicado')
    sys.exit(0)
bak = ARQ + '.antes-sitecmd.bak'
if os.path.exists(bak):  # não apaga o backup de antes do *site existir
    bak = ARQ + time.strftime('.antes-sitecmd-%Y%m%d%H%M.bak')
shutil.copy(ARQ, bak)
open(ARQ, 'w', encoding='utf-8').write(s)
for arq in [ARQ, 'services/site_toin.js']:
    r = subprocess.run(['node', '--check', arq], capture_output=True, text=True)
    if r.returncode:
        shutil.copy(bak, ARQ)
        sys.exit(f'node --check falhou em {arq}, voltei o index.js:\n{r.stderr[-1500:]}')
print(f'ok: *site ligado (com *site painel e *site foto) e node --check passou · backup em {bak}')
