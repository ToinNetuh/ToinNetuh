// Dados ao vivo do site: a Tomoko grava /api/status.json a cada 15 minutos na VPS.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const num = (n) => new Intl.NumberFormat('pt-BR').format(n || 0);
  const plural = (n, um, varios) => `${num(n)} ${n === 1 ? um : varios}`;
  const rtf = new Intl.RelativeTimeFormat('pt-BR', { numeric: 'auto' });
  const UNIDADES = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  function relativo(iso) {
    const s = (Date.parse(iso) - Date.now()) / 1000;
    for (const [u, t] of UNIDADES) if (Math.abs(s) >= t) return rtf.format(Math.round(s / t), u);
    return 'agora mesmo';
  }
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // fotos que ainda não existem somem em vez de mostrar ícone quebrado
  $$('img[data-avatar]').forEach((img) => img.addEventListener('error', () => {
    if (img.dataset.avatar !== 'github' && img.closest('.balao-contato')) img.src = 'https://avatars.githubusercontent.com/u/76411159?v=4&s=144';
    else img.style.visibility = 'hidden';
  }, { once: true }));

  function tomoko(d) {
    const online = d.atualizado && Date.now() - Date.parse(d.atualizado) < 25 * 60 * 1000;
    const di = d.diario || {};
    const hojeUTC = new Date().toISOString().slice(0, 10);
    const feitoHoje = di.ultimoDiaUTC === hojeUTC;

    const linha = $('[data-aovivo]');
    if (linha) {
      linha.hidden = false;
      linha.classList.toggle('fora', !online);
      $('[data-aovivo-texto]', linha).textContent = online
        ? 'A Tomoko, minha bot, está online agora.'
        : 'A Tomoko, minha bot, está fora do ar agora.';
    }

    if (di.ultimoQuando) $('[data-ultimo-commit]').textContent = `Último commit da Tomoko: ${di.ultimoQuando}`;

    const fala = $('[data-tomoko-fala]');
    if (fala) {
      if (!online) fala.textContent = 'Tô fora do ar agora, mas já volto. Enquanto isso, o Toin responde no zap.';
      else if (di.total) {
        const seq = plural(di.sequencia || 1, 'dia', 'dias');
        fala.textContent = feitoHoje
          ? `Tô online. O commit de hoje já saiu, é o #${num(di.total)}, e a sequência está em ${seq}.`
          : `Tô online. Já são ${plural(di.total, 'commit', 'commits')} no meu diário, e o de hoje sai depois das 23h.`;
      } else fala.textContent = 'Tô online, cuidando do zap do Toin. Meu diário de commits começou agora.';
    }
  }

  function pontos(c) {
    const grade = $('[data-gh-pontos]');
    if (!grade || !c?.dias?.length) return;
    const dias = c.dias.slice(-371);
    const primeiro = new Date(`${dias[0].d}T12:00:00Z`).getUTCDay(); // 0 = domingo, como no GitHub
    let html = '<span class="vazio"></span>'.repeat(primeiro);
    dias.forEach((x, i) => {
      const q = x.q || 0;
      const titulo = `${new Date(`${x.d}T12:00:00Z`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', timeZone: 'UTC' })}: ${q ? plural(q, 'contribuição', 'contribuições') : 'nada'}`;
      html += `<span data-n="${Math.max(0, Math.min(4, x.n || 0))}" title="${esc(titulo)}"${i === dias.length - 1 ? ' class="hoje"' : ''}></span>`;
    });
    grade.innerHTML = html;
    grade.setAttribute('aria-label', `${plural(c.total, 'contribuição', 'contribuições')} no GitHub no último ano`);
    const rolagem = grade.parentElement;
    rolagem.scrollLeft = rolagem.scrollWidth;

    const partes = [`${plural(c.total, 'contribuição', 'contribuições')} no último ano.`];
    if (c.atual) partes.push(`Estou numa sequência de ${plural(c.atual, 'dia', 'dias')}${c.maior > c.atual ? `, e a maior foi de ${plural(c.maior, 'dia', 'dias')}` : ''}.`);
    $('[data-gh-resumo]').textContent = partes.join(' ');
  }

  function repos(lista) {
    const ul = $('[data-repos]');
    if (!ul || !lista?.length) return;
    ul.innerHTML = lista.slice(0, 9).map((r) => {
      const info = [r.linguagem, r.estrelas ? plural(r.estrelas, 'estrela', 'estrelas') : null, r.atualizado ? `atualizado ${relativo(r.atualizado)}` : null].filter(Boolean).join(', ');
      return `<li><a href="${esc(r.url)}"><span class="repo-nome">${esc(r.nome)}</span>${r.descricao ? `<span class="repo-desc">${esc(r.descricao)}</span>` : ''}${info ? `<span class="repo-info">${esc(info.charAt(0).toUpperCase() + info.slice(1))}</span>` : ''}</a></li>`;
    }).join('');
    lista.forEach((r) => { const el = $(`[data-estrelas="${CSS.escape(r.nome)}"]`); if (el) el.textContent = num(r.estrelas); });
  }

  async function carregar() {
    let d;
    try {
      const r = await fetch('/api/status.json', { cache: 'no-store' });
      if (!r.ok) return;
      d = await r.json();
    } catch { return; }
    tomoko(d);
    pontos(d.github?.contribuicoes);
    repos(d.github?.repos);
    for (const [qual, url] of Object.entries(d.avatares || {})) {
      $$(`img[data-avatar="${qual}"]`).forEach((img) => { img.style.visibility = ''; img.src = url; });
    }
    const quando = $('[data-gh-atualizado]');
    if (quando && d.atualizado) { quando.hidden = false; quando.textContent = `Dados do GitHub atualizados ${relativo(d.atualizado)}.`; }
  }

  carregar();
})();
