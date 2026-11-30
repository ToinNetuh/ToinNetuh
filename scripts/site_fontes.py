"""Instala as fontes do site (Dela Gothic One e Zen Kaku Gothic New) na VPS, pro card do *site sair igual ao site."""
import os, subprocess, urllib.request

PASTA = '/usr/local/share/fonts/toin'
BASE = 'https://raw.githubusercontent.com/google/fonts/main/ofl/'
FONTES = [
    'delagothicone/DelaGothicOne-Regular.ttf',
    'zenkakugothicnew/ZenKakuGothicNew-Regular.ttf',
    'zenkakugothicnew/ZenKakuGothicNew-Medium.ttf',
    'zenkakugothicnew/ZenKakuGothicNew-Bold.ttf',
]
os.makedirs(PASTA, exist_ok=True)
for f in FONTES:
    destino = os.path.join(PASTA, os.path.basename(f))
    if os.path.exists(destino) and os.path.getsize(destino) > 10000:
        print('já tem', destino); continue
    req = urllib.request.Request(BASE + f, headers={'User-Agent': 'tomoko'})
    open(destino, 'wb').write(urllib.request.urlopen(req, timeout=60).read())
    print('baixei', destino, os.path.getsize(destino), 'bytes')
subprocess.run(['fc-cache', '-f', PASTA])
r = subprocess.run('fc-list', shell=True, capture_output=True, text=True).stdout
print('Dela Gothic One' in r and 'Zen Kaku Gothic New' in r and 'fontes ok' or 'fontes NÃO apareceram no fc-list')
