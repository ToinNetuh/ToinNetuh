import os, shutil, subprocess, sys, time

# Liga a presença do dono no bot do Discord (discordindex.js): intent GuildPresences + services/presenca_discord.js.
# O services/presenca_discord.js já precisa estar gravado.
os.chdir('/root/tomoko')
ARQ = 'discordindex.js'
TROCAS = [
    ("import 'dotenv/config';\n",
     "import 'dotenv/config';\n"
     "import { ligarPresencaDiscord } from './services/presenca_discord.js';\n"),
    ("    GatewayIntentBits.GuildMembers,\n  ],\n  partials: [Partials.Channel, Partials.Message],\n});\n",
     "    GatewayIntentBits.GuildMembers,\n    GatewayIntentBits.GuildPresences,\n  ],\n  partials: [Partials.Channel, Partials.Message],\n});\n"
     "ligarPresencaDiscord(client); // presença do dono para o site toinnetuh.com.br\n"),
]
MARCAS = ["ligarPresencaDiscord } from", "ligarPresencaDiscord(client);"]

s = open(ARQ, encoding='utf-8').read()
original = s
for (velho, novo), marca in zip(TROCAS, MARCAS):
    if marca in s:
        continue
    n = s.count(velho)
    if n != 1:
        sys.exit(f'âncora apareceu {n} vezes: {velho[:80]!r}')
    s = s.replace(velho, novo)
if s == original:
    print('já estava aplicado'); sys.exit(0)
bak = ARQ + time.strftime('.antes-presenca-%Y%m%d%H%M.bak')
shutil.copy(ARQ, bak)
open(ARQ, 'w', encoding='utf-8').write(s)
for arq in [ARQ, 'services/presenca_discord.js']:
    r = subprocess.run(['node', '--check', arq], capture_output=True, text=True)
    if r.returncode:
        shutil.copy(bak, ARQ)
        sys.exit(f'node --check falhou em {arq}, voltei o {ARQ}:\n{r.stderr[-1500:]}')
print(f'ok: presença ligada no bot do Discord e node --check passou · backup em {bak}')
