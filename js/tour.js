// Tour guiado: um pop-up ao lado de cada ferramenta, seguindo o fluxo real.
const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle() { await wait(120); while ($('busy')?.classList.contains('show')) await wait(120); }
async function loadExample() {
  while (!window.__openFile) await wait(100);
  if (window.__S?.src) return;
  const b = await (await fetch('exemplos/diabinho.glb')).blob();
  await window.__openFile(new File([b], 'diabinho.glb'));
  await idle();
}

const STEPS = [
  { sel: '#btnOpen', title: 'Abrir e checar', text: 'Abra um GLB, GLTF ou 3MF (ou arraste o arquivo para a tela). A malha é checada e reparada sozinha, e modelos pesados podem ser simplificados sem perder as bordas entre cores. Para o tour, carreguei um boneco de exemplo.', before: loadExample },
  { sel: '#view', title: 'Navegar no 3D', text: 'Arraste para girar, use a roda para zoom e o botão direito para mover. <kbd>F</kbd> enquadra o modelo. <kbd>⌘Z</kbd> desfaz e <kbd>⌘⇧Z</kbd> refaz.', side: 'left' },
  { sel: '#secColors', title: 'Cores e pintura', text: 'Cada cor do arquivo vira uma linha da paleta. Pinte com o pincel ou com o <b>preencher inteligente</b>, que segue a geometria e a cor. O 🩹 corretor limpa manchas e “Bordas suaves” arredonda a transição.' },
  { sel: '#secSplit', title: 'Separar em peças', text: '“Analisar” confere se cada cor dá uma peça imprimível. “Gerar peças” transforma cada cor marcada com ✂ numa peça encaixada no corpo.', doIt: async () => { $('btnAnalyze').click(); await idle(); $('btnSplit').click(); await idle(); } },
  { sel: '#secParts', title: 'Peças, inspetor e base', text: 'As peças geradas ficam aqui. O 🩺 inspetor aponta fragmentos e peças finas demais, com correção em um clique. Logo abaixo, a base plana automática garante apoio firme na mesa.' },
  { sel: '#secCut', title: 'Corte', text: 'Corte em X, Y, Z ou pela face clicada, com inclinação. Os conectores entram sozinhos no corte, e o interlock faz a própria forma encaixar.', doIt: async () => { $('btnCut').click(); await idle(); } },
  { sel: '#secConn', title: 'Conectores e folgas', text: 'Pino, rosca, encaixe snap, ímã, junta de bola e bobble head. Em “Tolerâncias”, escolha impressora, material e ajuste: as folgas de todos os conectores se recalculam.' },
  { sel: '#secExport', title: 'Exportar', text: 'Um 3MF com cada peça na sua cor, pronto para o fatiador, ou um ZIP de STLs. Pronto: é só imprimir.' },
];

let i = 0, ring, pop, onKey;

function css() {
  if ($('tourCss')) return;
  const s = document.createElement('style'); s.id = 'tourCss';
  s.textContent = `
  .t-ring{position:fixed;z-index:90;border-radius:8px;box-shadow:0 0 0 2px #2557E6,0 0 0 9999px rgba(4,5,7,.74);pointer-events:none;transition:all .28s cubic-bezier(.2,.8,.2,1)}
  .t-pop{position:fixed;z-index:91;width:320px;background:#171A20;color:#F4F1EA;border:1px solid #272C35;border-radius:10px;padding:18px 18px 14px;box-shadow:0 18px 50px rgba(0,0,0,.45);font:14px/1.5 'IBM Plex Sans',-apple-system,sans-serif;transition:top .28s cubic-bezier(.2,.8,.2,1),left .28s cubic-bezier(.2,.8,.2,1)}
  .t-pop h4{margin:4px 0 8px;font:800 22px/1 'Barlow Condensed','Arial Narrow',sans-serif;text-transform:uppercase;letter-spacing:.01em}
  .t-pop .k{font:500 11px 'IBM Plex Mono',monospace;letter-spacing:.08em;color:#9BA1AB;text-transform:uppercase}
  .t-pop p{margin:0 0 14px;color:#C9CDD4} .t-pop kbd{font:500 12px 'IBM Plex Mono',monospace;background:#0E1014;border:1px solid #272C35;border-radius:4px;padding:0 5px}
  .t-pop .row{display:flex;gap:8px;align-items:center}
  .t-pop button{height:34px;padding:0 12px;border-radius:6px;border:1px solid #272C35;background:transparent;color:#F4F1EA;font:500 13px inherit;cursor:pointer;transition:transform .15s}
  .t-pop button:hover{transform:translateY(-1px);border-color:#9BA1AB} .t-pop button:active{transform:scale(.97)}
  .t-pop .pri{background:#C8291D;border-color:#C8291D;margin-left:auto} .t-pop .do{border-color:#2557E6;color:#BFD0FF}
  .t-pop .bar{height:2px;background:#272C35;border-radius:2px;margin:12px 0 0;overflow:hidden} .t-pop .bar i{display:block;height:100%;background:#E5372A;transition:width .28s}
  .t-pop::before{content:'';position:absolute;width:10px;height:10px;background:#171A20;border-left:1px solid #272C35;border-bottom:1px solid #272C35;top:var(--ay,24px)}
  .t-pop.r::before{left:-6px;transform:rotate(45deg)} .t-pop.l::before{right:-6px;transform:rotate(225deg)}
  .t-offer{position:fixed;right:20px;bottom:20px;z-index:80;background:#171A20;border:1px solid #272C35;border-radius:10px;padding:14px 16px;display:flex;gap:10px;align-items:center;color:#F4F1EA;font:14px 'IBM Plex Sans',sans-serif;box-shadow:0 12px 30px rgba(0,0,0,.4)}
  .t-offer button{height:32px;padding:0 12px;border-radius:6px;border:1px solid #272C35;background:transparent;color:inherit;cursor:pointer}.t-offer .pri{background:#C8291D;border-color:#C8291D}
  @media (prefers-reduced-motion: reduce){.t-ring,.t-pop{transition:none}}`;
  document.head.appendChild(s);
}

function place() {
  const st = STEPS[i], el = document.querySelector(st.sel);
  if (!el) return;
  const r = el.getBoundingClientRect(), pad = 6;
  Object.assign(ring.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: Math.min(r.height, innerHeight - 20) + pad * 2 + 'px' });
  const pw = 320, ph = pop.offsetHeight;
  const left = st.side === 'left' ? r.left + 24 : r.right + 18;
  const x = Math.min(innerWidth - pw - 16, Math.max(16, left));
  const y = Math.min(innerHeight - ph - 16, Math.max(16, r.top));
  pop.classList.toggle('r', x >= r.right); pop.classList.toggle('l', false);
  pop.style.left = x + 'px'; pop.style.top = y + 'px';
  pop.style.setProperty('--ay', Math.max(14, Math.min(ph - 24, r.top + 16 - y)) + 'px');
}

async function show(n) {
  i = Math.max(0, Math.min(STEPS.length - 1, n));
  const st = STEPS[i];
  if (st.before) await st.before();
  const el = document.querySelector(st.sel);
  if (el?.tagName === 'DETAILS') el.open = true;
  el?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  pop.innerHTML = `<span class="k">Passo ${i + 1} de ${STEPS.length}</span><h4>${st.title}</h4><p>${st.text}</p>
    <div class="row"><button data-a="x">Sair</button>${i ? '<button data-a="b">Voltar</button>' : ''}${st.doIt ? '<button class="do" data-a="d">Fazer por mim</button>' : ''}<button class="pri" data-a="n">${i === STEPS.length - 1 ? 'Concluir' : 'Próximo'}</button></div>
    <div class="bar"><i style="width:${((i + 1) / STEPS.length) * 100}%"></i></div>`;
  place(); setTimeout(place, 350);
  pop.querySelector('.pri').focus({ preventScroll: true });
}

export function startTour() {
  css(); stopTour();
  document.querySelector('.t-offer')?.remove();
  ring = Object.assign(document.createElement('div'), { className: 't-ring' });
  pop = Object.assign(document.createElement('div'), { className: 't-pop', role: 'dialog' });
  pop.setAttribute('aria-label', 'Tour guiado');
  document.body.append(ring, pop);
  pop.addEventListener('click', async (e) => {
    const a = e.target.closest('button')?.dataset.a; if (!a) return;
    if (a === 'x') return stopTour();
    if (a === 'b') return show(i - 1);
    if (a === 'd') { e.target.disabled = true; await STEPS[i].doIt(); return show(i); }
    if (a === 'n') { if (i === STEPS.length - 1) { localStorage.setItem('pt-tour', 'done'); return stopTour(); } return show(i + 1); }
  });
  onKey = (e) => { if (e.key === 'Escape') stopTour(); else if (e.key === 'ArrowRight') show(i + 1); else if (e.key === 'ArrowLeft') show(i - 1); };
  addEventListener('keydown', onKey, true);
  addEventListener('resize', place); document.getElementById('side')?.addEventListener('scroll', place);
  localStorage.setItem('pt-tour', 'seen');
  show(0);
}

export function stopTour() {
  ring?.remove(); pop?.remove(); ring = pop = null;
  if (onKey) removeEventListener('keydown', onKey, true);
  removeEventListener('resize', place); document.getElementById('side')?.removeEventListener('scroll', place);
}

function offer() {
  css();
  const o = document.createElement('div'); o.className = 't-offer';
  o.innerHTML = '<span>Primeira vez aqui?</span><button class="pri">Fazer o tour (2 min)</button><button aria-label="Fechar">Agora não</button>';
  o.querySelector('.pri').onclick = startTour;
  o.querySelector('[aria-label]').onclick = () => { localStorage.setItem('pt-tour', 'seen'); o.remove(); };
  document.body.appendChild(o);
}

// ligação com a página
$('btnTour')?.addEventListener('click', startTour);
const q = new URLSearchParams(location.search);
if (q.has('demo')) loadExample();
if (q.has('tour')) startTour();
else if (!q.has('demo') && !localStorage.getItem('pt-tour')) offer();
