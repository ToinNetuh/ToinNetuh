"""Publica o toinnetuh.com.br na VPS.

  python3 scripts/site_publicar.py           baixa a branch "site" do GitHub e atualiza /var/www/toinnetuh + nginx
  python3 scripts/site_publicar.py cert      também tira o certificado HTTPS (precisa do DNS já apontado pra cá)
  python3 scripts/site_publicar.py teste     só mostra o que o nginx responde para o domínio
"""
import io, os, shutil, subprocess, sys, tarfile, tempfile, urllib.request, json

DOMINIO = 'toinnetuh.com.br'
WWW = 'www.' + DOMINIO
PASTA = '/var/www/toinnetuh'
TARBALL = 'https://codeload.github.com/ToinNetuh/ToinNetuh/tar.gz/refs/heads/site'
CONF = '/etc/nginx/sites-available/toinnetuh'
LINK = '/etc/nginx/sites-enabled/toinnetuh'
CERT = f'/etc/letsencrypt/live/{DOMINIO}/fullchain.pem'
# o que a Tomoko grava e não pode ser apagado ao publicar
GERADOS = {'api', 'img/zap.jpg', 'img/discord.jpg', 'img/tomoko.jpg'}

TOPO = """# toinnetuh.com.br (gerado por scripts/site_publicar.py)
limit_req_zone $binary_remote_addr zone=toin_recado:1m rate=6r/m;
limit_req_zone $binary_remote_addr zone=toin_bastidores:1m rate=20r/m;
# contra cópia do site inteiro: visitante normal pede ~15 arquivos de uma vez
limit_req_zone $binary_remote_addr zone=toin_geral:2m rate=10r/s;
# robôs de IA (treino, busca com IA, agentes) e copiadores de site.
# Prévia de link (WhatsApp, facebookexternalhit, Telegram, Discord) e buscadores normais passam.
map $http_user_agent $toin_robo_ia {
    default 0;
    "~*(GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-Web|Claude-User|Claude-SearchBot|anthropic-ai|CCBot|GoogleOther|Google-CloudVertexBot|PerplexityBot|Perplexity-User|Bytespider|Applebot-Extended|meta-externalagent|meta-externalfetcher|FacebookBot|Amazonbot|cohere-ai|cohere-training|Diffbot|ImagesiftBot|Omgili|YouBot|AI2Bot|Ai2Bot-Dolma|DuckAssistBot|MistralAI|Timpibot|Webzio|img2dataset|PanguBot|Kangaroo Bot|Novellum|bedrockbot|LinerBot|Andibot|TikTokSpider|Brightbot|Crawlspace|Scrapy|ia_archiver|HTTrack|SiteSucker|Firecrawl|Jina|Scrapingbee|Apify)" 1;
}
# servidores alugados (Hetzner, AWS, Google Cloud...): IA disfarçada de navegador roda neles.
# A lista vem de scripts/site_datacenter.py (Google e Bing liberados lá).
geo $toin_dc {
    default 0;
    include /etc/nginx/toin/datacenter.conf;
}
# prévias de link que rodam em servidor: estas passam mesmo vindo de datacenter
map $http_user_agent $toin_previa {
    default 0;
    "~*(facebookexternalhit|WhatsApp|TelegramBot|Discordbot|Twitterbot|Slackbot|LinkedInBot)" 1;
}
# chave = robô de IA, datacenter, prévia. Barra robô de IA sempre e datacenter que não é prévia.
# Os avisos (robots.txt, ai.txt, tdmrep) e o desafio do certbot continuam abertos.
map "$toin_robo_ia$toin_dc$toin_previa:$uri" $toin_barrar {
    default 0;
    "~^(1..|010):/(?!robots\\.txt$|ai\\.txt$|\\.well-known/(tdmrep\\.json$|acme-challenge/))" 1;
}
"""
LISTA_DC = '/etc/nginx/toin/datacenter.conf'

# globo "você tá aqui": cidade aproximada pelo IP (base de scripts/site_geo.py).
# Só entra na config se o módulo geoip2 e a base existirem; nada é gravado.
GEO_BASE = '/var/lib/toin-geo/dbip-city-lite.mmdb'
GEO_TOPO = f"""geoip2 {GEO_BASE} {{
    auto_reload 6h;
    $toin_geo_lat location latitude;
    $toin_geo_lon location longitude;
    $toin_geo_cidade city names en;
    $toin_geo_uf subdivisions 0 names en;
    $toin_geo_pais country iso_code;
}}
"""
GEO_LOC = """    location = /api/onde {
        default_type application/json;
        access_log off;
        add_header Cache-Control "no-store, private" always;
        add_header X-Robots-Tag "noindex" always;
        return 200 '{"lat":"$toin_geo_lat","lon":"$toin_geo_lon","cidade":"$toin_geo_cidade","uf":"$toin_geo_uf","pais":"$toin_geo_pais"}';
    }
"""


def geo_ok():
    import glob
    return os.path.exists(GEO_BASE) and bool(glob.glob('/etc/nginx/modules-enabled/*geoip2*'))


def topo():
    return TOPO + (GEO_TOPO if geo_ok() else '')


def comum():
    return COMUM.replace('    location /fontes/', (GEO_LOC if geo_ok() else '    location = /api/onde { return 204; }\n') + '    location /fontes/', 1)

COMUM = """
    root /var/www/toinnetuh;
    index index.html;
    charset utf-8;
    access_log /var/log/nginx/toinnetuh.access.log;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header X-Robots-Tag "noai, noimageai" always;
    add_header tdm-reservation "1" always;
    if ($toin_barrar) { return 403; }
    limit_req zone=toin_geral burst=40 nodelay;
    limit_req_status 429;
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;
    location = /api/status.json { expires -1; }
    location = /api/recado {
        limit_req zone=toin_recado burst=3 nodelay;
        limit_req_status 429;
        client_max_body_size 8k;
        proxy_pass http://127.0.0.1:3013/recado;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Host $host;
        proxy_read_timeout 25s;
    }
    # o segredo da Albedo: só serve para aparecer no log e a Tomoko contar
    location = /api/evento { add_header Cache-Control "no-store" always; return 204; }
    # analytics só do dono: a chave não pode cair no log
    location = /bastidores {
        access_log off;
        limit_req zone=toin_bastidores burst=5 nodelay;
        limit_req_status 429;
        proxy_pass http://127.0.0.1:3013;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header Host $host;
        proxy_read_timeout 25s;
    }
    location /fontes/ { expires 30d; }
    location /img/ { expires 1d; }
    location ~ \\.(css|js)$ { expires 1h; }
    location / { try_files $uri $uri/ =404; }
"""

def sh(cmd):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()

def conf_http():
    return f"""{topo()}server {{
    listen 80;
    server_name {DOMINIO} {WWW};
    location /.well-known/acme-challenge/ {{ root /var/www/certbot; }}
{comum()}}}
"""

def conf_https():
    ssl = f"""    ssl_certificate     /etc/letsencrypt/live/{DOMINIO}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/{DOMINIO}/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
"""
    return f"""{topo()}server {{
    listen 80;
    server_name {DOMINIO} {WWW};
    location /.well-known/acme-challenge/ {{ root /var/www/certbot; }}
    location / {{ return 301 https://{DOMINIO}$request_uri; }}
}}
server {{
    listen 443 ssl http2;
    server_name {WWW};
{ssl}    return 301 https://{DOMINIO}$request_uri;
}}
server {{
    listen 443 ssl http2;
    server_name {DOMINIO};
{ssl}    add_header Strict-Transport-Security "max-age=31536000" always;
{comum()}}}
"""

def publicar_arquivos():
    print('baixando a branch site do GitHub...')
    req = urllib.request.Request(TARBALL, headers={'User-Agent': 'tomoko'})
    dados = urllib.request.urlopen(req, timeout=60).read()
    tmp = tempfile.mkdtemp(prefix='site-')
    with tarfile.open(fileobj=io.BytesIO(dados), mode='r:gz') as t:
        t.extractall(tmp, filter='data')
    raiz = os.path.join(tmp, os.listdir(tmp)[0])
    os.makedirs(PASTA, exist_ok=True)
    # apaga o que não é gerado pela Tomoko e copia a versão nova
    for nome in os.listdir(PASTA):
        if nome in GERADOS:
            continue
        caminho = os.path.join(PASTA, nome)
        if nome == 'img':
            for f in os.listdir(caminho):
                if f'img/{f}' not in GERADOS:
                    os.remove(os.path.join(caminho, f))
            continue
        shutil.rmtree(caminho) if os.path.isdir(caminho) else os.remove(caminho)
    n = 0
    for pasta, _, arquivos in os.walk(raiz):
        rel = os.path.relpath(pasta, raiz)
        for f in arquivos:
            if rel == '.' and f in ('README.md', '.gitignore'):
                continue
            destino = os.path.join(PASTA, rel, f) if rel != '.' else os.path.join(PASTA, f)
            os.makedirs(os.path.dirname(destino), exist_ok=True)
            shutil.copy2(os.path.join(pasta, f), destino)
            n += 1
    shutil.rmtree(tmp)
    os.makedirs(os.path.join(PASTA, 'api'), exist_ok=True)
    sh(f'chmod -R a+rX {PASTA}')
    print(f'{n} arquivos publicados em {PASTA}')

def escrever_nginx():
    if not os.path.exists(LISTA_DC):  # lista vazia até rodar scripts/site_datacenter.py
        os.makedirs(os.path.dirname(LISTA_DC), exist_ok=True)
        open(LISTA_DC, 'w').write('# vazio: rode python3 scripts/site_datacenter.py\n')
    texto = conf_https() if os.path.exists(CERT) else conf_http()
    antigo = open(CONF).read() if os.path.exists(CONF) else None
    open(CONF, 'w').write(texto)
    if not os.path.islink(LINK):
        os.symlink(CONF, LINK)
    cod, saida = sh('nginx -t')
    if cod != 0:
        if antigo is None:
            os.remove(LINK); os.remove(CONF)
        else:
            open(CONF, 'w').write(antigo)
        print('nginx -t falhou, voltei a config anterior:\n' + saida)
        sys.exit(1)
    cod, saida = sh('systemctl reload nginx')
    print('nginx recarregado' + (' com HTTPS' if os.path.exists(CERT) else ' (só HTTP, ainda sem certificado)') + (f'\n{saida}' if cod else ''))

def tirar_cert():
    cod, saida = sh(f'certbot certonly --webroot -w /var/www/certbot -d {DOMINIO} -d {WWW} '
                    '--non-interactive --agree-tos --keep-until-expiring')
    print(saida[-2500:])
    if cod != 0:
        print('certbot falhou (o DNS já aponta pra 37.60.248.120?)')
        sys.exit(1)

def teste():
    import time
    time.sleep(1)
    for url in [f'http://127.0.0.1/', f'http://127.0.0.1/api/status.json']:
        cod, saida = sh(f'curl -s -o /dev/null -w "%{{http_code}} %{{size_download}}B" -H "Host: {DOMINIO}" {url}')
        print(url, '->', saida)
    if os.path.exists(CERT):
        base = f'--resolve {DOMINIO}:443:127.0.0.1 https://{DOMINIO}'
        print('https ->', sh(f'curl -s -o /dev/null -w "%{{http_code}} %{{size_download}}B" {base}/')[1])
        # recado inválido de propósito: tem que voltar 400 da Tomoko (prova que o proxy chega nela)
        print('recado (teste vazio) ->', sh(f"curl -s -w ' %{{http_code}}' -X POST -H 'Content-Type: application/json' -d '{{}}' {base}/api/recado")[1])
        print('bastidores sem chave ->', sh(f'curl -s -o /dev/null -w "%{{http_code}}" {base}/bastidores')[1], '(tem que ser 404)')
        print('evento ->', sh(f"curl -s -o /dev/null -w '%{{http_code}}' --resolve {DOMINIO}:443:127.0.0.1 'https://{DOMINIO}/api/evento?e=teste'")[1], '(tem que ser 204)')
        print('robô de IA na página ->', sh(f'curl -s -o /dev/null -w "%{{http_code}}" -A "GPTBot/1.2" {base}/')[1], '(tem que ser 403)')
        print('robô de IA no robots.txt ->', sh(f'curl -s -o /dev/null -w "%{{http_code}}" -A "GPTBot/1.2" {base}/robots.txt')[1], '(tem que ser 200)')
        print('prévia do zap ->', sh(f'curl -s -o /dev/null -w "%{{http_code}}" -A "WhatsApp/2.24" {base}/')[1], '(tem que ser 200)')
        print('onde (globo) ->', sh(f"curl -s --resolve {DOMINIO}:443:127.0.0.1 https://{DOMINIO}/api/onde -w ' %{{http_code}}'")[1], '(da VPS vem vazio, normal)')
        print('lista de datacenter ->', sh(f'grep -c " 1;" {LISTA_DC}')[1], 'redes barradas')
        print('aviso noai ->', sh(f'curl -sI {base}/ | grep -i x-robots-tag')[1] or 'faltando')
    print(sh(f'getent hosts {DOMINIO}')[1] or 'DNS: o domínio ainda não resolve')

if __name__ == '__main__':
    modo = sys.argv[1] if len(sys.argv) > 1 else ''
    if modo == 'teste':
        teste(); sys.exit(0)
    publicar_arquivos()
    if modo == 'cert':
        escrever_nginx()  # garante o bloco da porta 80 com o desafio do certbot
        tirar_cert()
    escrever_nginx()
    teste()
