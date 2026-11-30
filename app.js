// toinnetuh.com.br: dados ao vivo (a Tomoko grava /api/status.json a cada 15 min), recados e efeitos.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const calmo = matchMedia('(prefers-reduced-motion: reduce)').matches;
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

  // ---------- quadros se desenhando ao rolar ----------
  const revelar = (el) => {
    if (el.classList.contains('visto')) return;
    el.classList.add('visto');
    setTimeout(() => el.classList.add('pronto'), 1500);
  };
  if ('IntersectionObserver' in window && !calmo) {
    const obs = new IntersectionObserver((itens) => itens.forEach((i) => {
      if (i.isIntersecting) { (alvos.get(i.target) || [i.target]).forEach(revelar); obs.unobserve(i.target); }
    }), { threshold: 0.18, rootMargin: '0px 0px -6% 0px' });
    // um quadro escondido pelo clip-path não "aparece" pro observer, então quem é observado é o pai dele
    const alvos = new Map();
    $$('[data-revelar]').forEach((el) => {
      const alvo = el.matches('.quadro') ? el.parentElement : el;
      if (!alvos.has(alvo)) { alvos.set(alvo, []); obs.observe(alvo); }
      alvos.get(alvo).push(el);
    });
    // pausa os efeitos da capa quando ela sai da tela
    const capa = $('.capa');
    new IntersectionObserver(([i]) => capa.classList.toggle('parado', !i.isIntersecting)).observe(capa);
  } else {
    $$('[data-revelar]').forEach((el) => el.classList.add('visto', 'pronto'));
  }
  // o grifo da capa é passado depois da pancada do nome
  setTimeout(() => $('.capa .grifo')?.classList.add('visto'), calmo ? 0 : 1250);

  // ---------- monitores acompanham o mouse ----------
  const capa = $('.capa');
  if (!calmo && matchMedia('(pointer: fine)').matches) {
    let pedido = 0;
    capa.addEventListener('pointermove', (e) => {
      const r = capa.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 2 - 1;
      const y = ((e.clientY - r.top) / r.height) * 2 - 1;
      cancelAnimationFrame(pedido);
      pedido = requestAnimationFrame(() => { capa.style.setProperty('--px', x.toFixed(3)); capa.style.setProperty('--py', y.toFixed(3)); });
    });
    capa.addEventListener('pointerleave', () => { capa.style.setProperty('--px', 0); capa.style.setProperty('--py', 0); });
  }

  // ---------- estouro de mangá no clique ----------
  if (!calmo) {
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.botao, .balao-contato, .trab .link, .repos a')) return;
      const b = document.createElement('span');
      b.className = 'estouro';
      b.innerHTML = `<span>${Math.random() < 0.5 ? 'ドン!' : 'ポチ!'}</span>`;
      b.style.left = `${e.clientX}px`;
      b.style.top = `${e.clientY}px`;
      document.body.append(b);
      setTimeout(() => b.remove(), 600);
    });
  }

  // ---------- fala da Tomoko digitando ----------
  let digitacao = 0;
  function falar(el, texto) {
    clearInterval(digitacao);
    if (calmo) { el.textContent = texto; return; }
    const cursor = document.createElement('span');
    cursor.className = 'cursor';
    el.textContent = '';
    const alvo = document.createTextNode('');
    el.append(alvo, cursor);
    let i = 0;
    const comecar = () => {
      digitacao = setInterval(() => {
        alvo.data = texto.slice(0, ++i);
        if (i >= texto.length) { clearInterval(digitacao); setTimeout(() => cursor.remove(), 1400); }
      }, 28);
    };
    const quadro = el.closest('[data-revelar]');
    if (!quadro || quadro.classList.contains('visto')) setTimeout(comecar, 400);
    else new MutationObserver((m, o) => { if (quadro.classList.contains('visto')) { o.disconnect(); setTimeout(comecar, 700); } })
      .observe(quadro, { attributes: true, attributeFilter: ['class'] });
  }

  // ---------- fotos que ainda não existem ----------
  $$('img[data-avatar]').forEach((img) => img.addEventListener('error', () => {
    if (img.dataset.avatar !== 'github' && img.closest('.balao-contato')) img.src = 'https://avatars.githubusercontent.com/u/76411159?v=4&s=144';
    else img.style.visibility = 'hidden';
  }, { once: true }));

  // ---------- dados ao vivo ----------
  function tomoko(d) {
    const online = d.atualizado && Date.now() - Date.parse(d.atualizado) < 25 * 60 * 1000;
    const di = d.diario || {};
    const feitoHoje = di.ultimoDiaUTC === new Date().toISOString().slice(0, 10);

    const linha = $('[data-aovivo]');
    linha.hidden = false;
    linha.classList.toggle('fora', !online);
    $('[data-aovivo-texto]', linha).textContent = online ? 'A Tomoko, minha bot, está online agora.' : 'A Tomoko, minha bot, está fora do ar agora.';

    if (di.ultimoQuando) $('[data-ultimo-commit]').textContent = `Último commit da Tomoko: ${di.ultimoQuando}`;
    $('.trab-tomoko').classList.toggle('dormindo', !online);

    let fala;
    if (!online) fala = 'Zzz… tô fora do ar agora, mas já volto. Enquanto isso, o Toin responde no zap.';
    else if (di.total) {
      const seq = plural(di.sequencia || 1, 'dia', 'dias');
      fala = feitoHoje
        ? `Tô online. O commit de hoje já saiu, é o #${num(di.total)}, e a sequência está em ${seq}.`
        : `Tô online. Já são ${plural(di.total, 'commit', 'commits')} no meu diário, e o de hoje sai depois das 23h.`;
    } else fala = 'Tô online, cuidando do zap do Toin. Meu diário de commits começou agora.';
    falar($('[data-tomoko-fala]'), fala);

    // último capítulo da linha do tempo
    if (di.total) {
      $('[data-tl-agora]').textContent = `A Tomoko já fez ${plural(di.total, 'commit', 'commits')} no diário${(di.sequencia || 0) > 1 ? `, ${plural(di.sequencia, 'dia', 'dias')} seguidos` : ''}. E eu sigo automatizando o que dá.`;
    }

    const agora = d.agora?.texto ? d.agora : null;
    const caixa = $('[data-agora]');
    caixa.hidden = !agora;
    if (agora) {
      $('[data-agora-texto]', caixa).textContent = agora.texto;
      caixa.title = `Atualizado ${relativo(agora.quando)}`;
    }

    const form = $('[data-recado]');
    if (d.recados && d.recados.ativo === false) {
      form.classList.add('fechado');
      $('.recado-dica', form).textContent = 'Os recados estão pausados agora. Me chama direto no WhatsApp.';
    }
  }

  function pontos(c) {
    const grade = $('[data-gh-pontos]');
    if (!grade || !c?.dias?.length) return;
    const dias = c.dias.slice(-371);
    const primeiro = new Date(`${dias[0].d}T12:00:00Z`).getUTCDay(); // 0 = domingo, como no GitHub
    let html = '<span class="vazio" style="--c:0"></span>'.repeat(primeiro);
    dias.forEach((x, i) => {
      const q = x.q || 0;
      const col = Math.floor((i + primeiro) / 7);
      const titulo = `${new Date(`${x.d}T12:00:00Z`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', timeZone: 'UTC' })}: ${q ? plural(q, 'contribuição', 'contribuições') : 'nada'}`;
      html += `<span data-n="${Math.max(0, Math.min(4, x.n || 0))}" style="--c:${col}" title="${esc(titulo)}"${i === dias.length - 1 ? ' class="hoje"' : ''}></span>`;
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
    ul.innerHTML = lista.slice(0, 9).map((r, i) => {
      const info = [r.linguagem, r.estrelas ? plural(r.estrelas, 'estrela', 'estrelas') : null, r.atualizado ? `atualizado ${relativo(r.atualizado)}` : null].filter(Boolean).join(', ');
      return `<li style="--atraso:${(i * 0.08).toFixed(2)}s"><a href="${esc(r.url)}" target="_blank" rel="noopener"><span class="repo-nome">${esc(r.nome)}</span>${r.descricao ? `<span class="repo-desc">${esc(r.descricao)}</span>` : ''}${info ? `<span class="repo-info">${esc(info.charAt(0).toUpperCase() + info.slice(1))}</span>` : ''}</a></li>`;
    }).join('');
    lista.forEach((r) => $$(`[data-estrelas="${CSS.escape(r.nome)}"]`).forEach((el) => { el.textContent = num(r.estrelas); }));
  }

  async function carregar() {
    let d;
    try {
      const r = await fetch('/api/status.json', { cache: 'no-store' });
      if (!r.ok) return;
      d = await r.json();
    } catch { return; }
    tomoko(d);
    segredoAntes = d.segredo || 0;
    pontos(d.github?.contribuicoes);
    repos(d.github?.repos);
    for (const [qual, url] of Object.entries(d.avatares || {})) {
      $$(`img[data-avatar="${qual}"]`).forEach((img) => { img.style.visibility = ''; img.src = url; });
    }
    const quando = $('[data-gh-atualizado]');
    if (quando && d.atualizado) { quando.hidden = false; quando.textContent = `Dados do GitHub atualizados ${relativo(d.atualizado)}.`; }
  }
  carregar();

  // ---------- segredo: 5 cliques seguidos na Albedo ----------
  let segredoAntes = 0;
  const albedo = $('[data-segredo]');
  if (albedo) {
    const palco = albedo.parentElement;
    const sfx = $('.sfx-segredo', palco);
    const fala = $('[data-segredo-fala]', palco);
    const impacto = $('.impacto');
    const FALAS = [
      () => `ドン！ Achou o segredo! ${segredoAntes ? `Antes de você, ${plural(segredoAntes, 'pessoa achou', 'pessoas acharam')} isso.` : 'Que eu saiba, ninguém tinha achado ainda.'}`,
      () => 'Cinco cliques de novo? Você é persistente. Gostei.',
      () => 'Já que você está aqui, deixa um recado do lado. A Tomoko entrega pro Toin.',
      () => 'Pode parar, eu não tenho mais segredos. …Ou tenho?',
    ];
    let cliques = 0, ultimo = 0, vez = 0, contou = false, esconder = 0;
    const reiniciar = (el, classe) => { el.classList.remove(classe); void el.offsetWidth; el.classList.add(classe); };
    albedo.addEventListener('click', () => {
      const t = performance.now();
      cliques = t - ultimo < 650 ? cliques + 1 : 1;
      ultimo = t;
      if (cliques < 5) { if (cliques >= 3 && !calmo) reiniciar(albedo, 'cutucado'); return; }
      cliques = 0;
      fala.textContent = FALAS[Math.min(vez++, FALAS.length - 1)]();
      sfx.hidden = true; fala.hidden = true; void palco.offsetWidth;
      sfx.hidden = false; fala.hidden = false;
      if (!calmo) {
        reiniciar(impacto, 'de-novo');
        reiniciar(albedo, 'tremendo');
        albedo.classList.add('negativo');
        setTimeout(() => albedo.classList.remove('negativo'), 900);
      }
      clearTimeout(esconder);
      esconder = setTimeout(() => { sfx.hidden = true; fala.hidden = true; }, 8000);
      if (!contou) { contou = true; fetch('/api/evento?e=albedo', { cache: 'no-store', keepalive: true }).catch(() => {}); }
    });
  }

  // ---------- recado pela Tomoko ----------
  const form = $('[data-recado]');
  const status = $('[data-recado-status]');
  const conta = $('[data-recado-conta]');
  const msg = form.elements.mensagem;
  msg.addEventListener('input', () => { conta.textContent = `${msg.value.length}/600`; });
  const avisar = (texto, tipo) => { status.textContent = texto; status.className = `recado-status ${tipo || ''}`; };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const dados = Object.fromEntries(new FormData(form));
    if ((dados.nome || '').trim().length < 2) { avisar('Escreve o seu nome.', 'erro'); form.elements.nome.focus(); return; }
    if ((dados.mensagem || '').trim().length < 3) { avisar('Escreve o recado.', 'erro'); msg.focus(); return; }
    const botao = form.querySelector('button[type="submit"]');
    botao.disabled = true;
    botao.textContent = 'Mandando…';
    avisar('');
    try {
      const r = await fetch('/api/recado', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) {
        form.reset();
        conta.textContent = '0/600';
        avisar('Entreguei! O Toin vai ver no WhatsApp.', 'ok');
      } else if (r.status === 429) avisar(j.erro || 'Você já mandou vários recados. Tenta de novo mais tarde.', 'erro');
      else avisar(j.erro || 'Não consegui entregar agora. Me chama direto no WhatsApp.', 'erro');
    } catch {
      avisar('Sem conexão com a Tomoko agora. Me chama direto no WhatsApp.', 'erro');
    } finally {
      botao.disabled = false;
      botao.textContent = 'Mandar recado';
    }
  });
})();
