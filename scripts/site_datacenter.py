"""Atualiza a lista de IPs de servidores alugados (datacenter) que o toinnetuh.com.br barra.

  python3 scripts/site_datacenter.py        baixa as listas, grava /etc/nginx/toin/datacenter.conf e recarrega o nginx

Roda pelo cron 1x por semana. Ferramentas de IA que se disfarçam de navegador quase sempre
rodam em servidores alugados (Hetzner, AWS, Google Cloud, OVH...); gente de verdade não.
Google (Googlebot) e Bing ficam liberados pelas listas oficiais deles.
Se algo der errado, mantém a lista anterior.
"""
import ipaddress, json, os, subprocess, sys, urllib.request

ARQ = '/etc/nginx/toin/datacenter.conf'
DATACENTER = 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt'
LIBERADOS_JSON = [
    'https://developers.google.com/static/search/apis/ipranges/googlebot.json',
    'https://www.bing.com/toolbox/bingbot.json',
]
# a própria VPS (a Tomoko confere o site daqui) e o loopback
LIBERADOS_FIXOS = ['127.0.0.0/8', '37.60.248.120/32']
MINIMO = 10000  # menos que isso = download quebrado


def baixar(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'toinnetuh-site'})
    return urllib.request.urlopen(req, timeout=60).read().decode('utf-8', 'replace')


def rede(texto):
    try:
        n = ipaddress.ip_network(texto.strip(), strict=False)
        return n if n.version == 4 else None
    except ValueError:
        return None


def sh(cmd):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def main():
    barrar = {n for n in map(rede, baixar(DATACENTER).splitlines()) if n}
    if len(barrar) < MINIMO:
        sys.exit(f'lista de datacenter veio com {len(barrar)} redes, parece quebrada; mantive a anterior')

    liberar = {rede(x) for x in LIBERADOS_FIXOS}
    for url in LIBERADOS_JSON:
        try:
            for p in json.loads(baixar(url)).get('prefixes', []):
                n = rede(p.get('ipv4Prefix', ''))
                if n:
                    liberar.add(n)
        except Exception as e:
            sys.exit(f'não consegui baixar {url} ({e}); mantive a anterior para não barrar buscador')
    barrar -= liberar  # rede repetida no geo dá aviso; a liberada vence

    linhas = ['# gerado por scripts/site_datacenter.py: 1 = servidor alugado (barra), 0 = liberado']
    linhas += [f'{n} 1;' for n in sorted(barrar)]
    linhas += [f'{n} 0;' for n in sorted(liberar)]  # no geo, a rede mais específica vence

    os.makedirs(os.path.dirname(ARQ), exist_ok=True)
    antigo = open(ARQ).read() if os.path.exists(ARQ) else ''
    open(ARQ, 'w').write('\n'.join(linhas) + '\n')
    cod, saida = sh('nginx -t')
    if cod != 0:
        open(ARQ, 'w').write(antigo)
        sys.exit('nginx -t falhou, voltei a lista anterior:\n' + saida)
    sh('systemctl reload nginx')
    print(f'datacenter ok: {len(barrar)} redes barradas, {len(liberar)} liberadas (Google, Bing, VPS)')


if __name__ == '__main__':
    main()
