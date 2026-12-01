"""Baixa a base de cidades por IP (DB-IP City Lite, grátis, CC BY 4.0) para o globo do site.

  python3 scripts/site_geo.py       baixa a base do mês, troca a antiga e recarrega o nginx

O nginx usa a base para responder /api/onde com a cidade aproximada de quem visita.
Nada é gravado: o nginx responde na hora e esquece. A base sai todo mês; rode 1x por mês.
Se algo der errado, mantém a base anterior.
"""
import datetime, gzip, os, shutil, subprocess, sys, tempfile, urllib.request

PASTA = '/var/lib/toin-geo'
BASE = os.path.join(PASTA, 'dbip-city-lite.mmdb')
URL = 'https://download.db-ip.com/free/dbip-city-lite-{}.mmdb.gz'
MINIMO = 30 * 1024 * 1024  # base menor que isso veio quebrada


def sh(cmd):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def baixar():
    hoje = datetime.date.today()
    mes_passado = (hoje.replace(day=1) - datetime.timedelta(days=1))
    for d in (hoje, mes_passado):  # no começo do mês a base nova pode não ter saído
        url = URL.format(d.strftime('%Y-%m'))
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'toinnetuh-site'})
            return url, urllib.request.urlopen(req, timeout=300)
        except Exception as e:
            print(f'{url}: {e}')
    sys.exit('não consegui baixar a base; mantive a anterior')


def main():
    os.makedirs(PASTA, exist_ok=True)
    url, resp = baixar()
    fd, tmp = tempfile.mkstemp(dir=PASTA, suffix='.mmdb')
    with os.fdopen(fd, 'wb') as saida, gzip.GzipFile(fileobj=resp) as entrada:
        shutil.copyfileobj(entrada, saida)
    if os.path.getsize(tmp) < MINIMO:
        os.remove(tmp)
        sys.exit('a base veio pequena demais; mantive a anterior')
    antiga = BASE + '.antiga'
    if os.path.exists(BASE):
        shutil.copy2(BASE, antiga)
    os.chmod(tmp, 0o644)
    os.replace(tmp, BASE)
    cod, saida = sh('nginx -t')
    if cod != 0:
        if os.path.exists(antiga):
            os.replace(antiga, BASE)
        sys.exit('nginx -t falhou com a base nova, voltei a anterior:\n' + saida)
    sh('systemctl reload nginx')
    if os.path.exists(antiga):
        os.remove(antiga)
    print(f'geo ok: {url} ({os.path.getsize(BASE) // 1024 // 1024} MB)')


if __name__ == '__main__':
    main()
