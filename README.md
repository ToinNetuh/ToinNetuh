# tomoko-site

Arquivos da Tomoko (bot do WhatsApp) que ligam o site toinnetuh.com.br. Vão para `/root/tomoko` na VPS.

| Arquivo | O que faz |
|---|---|
| `services/site_toin.js` | grava `/var/www/toinnetuh/api/status.json` a cada 15 min, fotos de perfil 1x por dia, recebe os recados do site (127.0.0.1:3013), conta visitas pelo log do nginx, gera o card do `*site` e serve os bastidores (`/bastidores`, analytics só do dono, link pelo `*site painel`); `*site foto` busca as fotos de perfil na hora |
| `scripts/patch_site_cmd.py` | liga o comando `*site` no `index.js` (com backup `index.js.antes-sitecmd.bak` e `node --check`) |
| `scripts/site_publicar.py` | baixa a branch `site` deste repo para `/var/www/toinnetuh` e escreve a config do nginx (HTTPS, recados, log de acesso) |
| `scripts/site_fontes.py` | instala Dela Gothic One e Zen Kaku Gothic New na VPS, para o card do `*site` |

O site em si (HTML/CSS/JS) fica na branch `site`.
