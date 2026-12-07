'use strict';

const VERSION = '1.13.0';
const SUPA_URL = 'https://phascfbkngcliuafraqj.supabase.co';
const SUPA_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InBoYXNjZmJrbmdjbGl1YWZyYXFqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY2NDc5NzksImV4cCI6MjExMjIyMzk3OX0.6eKahsMs6j86vWxP1GStdwyXtM-1DSUiqWy6Ns3ibIw';
const sb = window.supabase.createClient(SUPA_URL, SUPA_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const K_ANF = 'pv:anfitrion';   // { codigo, token } de la sala que manejo
const K_YO = 'pv:yo';           // { codigo, token, nombre } de la sala donde voto
const K_BORRADOR = 'pv:borrador';
const K_NOMBRE = 'pv:nombre';
const K_MIS = 'pv:encuestas';   // [{ codigo, titulo, n }] encuestas guardadas desde este dispositivo

const app = document.getElementById('app');
document.getElementById('version').textContent = 'v' + VERSION;

/* ───────── utilidades ───────── */

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const leer = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };
const borrar = k => { try { localStorage.removeItem(k); } catch { /* nada */ } };
const tarda = ms => new Promise(r => setTimeout(r, ms));
const sinMovimiento = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const SIN_RED = 'Sin conexión. Revisa tu internet e intenta otra vez.';

async function rpc(fn, args = {}) {
  let res;
  try { res = await sb.rpc(fn, args); } catch { throw new Error(SIN_RED); }
  if (res.error) {
    const m = res.error.message || '';
    if (!res.error.code && /fetch|network|load failed/i.test(m)) throw new Error(SIN_RED);
    throw new Error(m || 'Algo falló. Intenta otra vez.');
  }
  return res.data;
}

function aviso(msg) {
  const d = document.createElement('div');
  d.textContent = msg;
  document.getElementById('avisos').append(d);
  setTimeout(() => d.remove(), 4000);
}

function confirmar(texto, si = 'Sí', no = 'Cancelar') {
  return new Promise(res => {
    const quien = document.activeElement;
    const d = document.createElement('div');
    d.className = 'modal-fondo';
    d.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><p>${esc(texto)}</p>
      <div class="fila"><button class="btn sec" data-r="0">${esc(no)}</button><button class="btn" data-r="1">${esc(si)}</button></div></div>`;
    const cerrar = v => { d.remove(); document.removeEventListener('keydown', tecla); quien?.focus?.(); res(v); };
    const tecla = e => { if (e.key === 'Escape') cerrar(false); };
    d.addEventListener('click', e => {
      const b = e.target.closest('[data-r]');
      if (b) cerrar(b.dataset.r === '1'); else if (e.target === d) cerrar(false);
    });
    document.addEventListener('keydown', tecla);
    document.body.append(d);
    d.querySelector('[data-r="1"]').focus();
  });
}

function cargando(texto = 'Cargando', boleta = '') {
  const colores = ['#D81E28', '#1E4FD8', '#FFFFFF', '#0E7C44', '#FF5FA2'];
  const banderas = colores.map((c, i) => {
    const x = 18 + i * 31, t = (x + 4) / 168, y = 6 + 2 * 22 * t * (1 - t);
    return `<g class="mb" style="animation-delay:${(i * 0.12).toFixed(2)}s"><polygon points="${x - 12},${y.toFixed(1)} ${x + 12},${y.toFixed(1)} ${x},${(y + 30).toFixed(1)}" fill="${c}" stroke="#1B1B3A" stroke-width="2.5" stroke-linejoin="round"/></g>`;
  }).join('');
  return `<div class="cargando" role="status" aria-live="polite">
    <svg class="mini-banderines" viewBox="0 0 160 64" aria-hidden="true"><path d="M-4 6 Q 80 50 164 6" fill="none" stroke="#1B1B3A" stroke-width="2.5"/>${banderas}</svg>
    <p class="cargando-t">${esc(texto)}</p>
    ${boleta ? `<div class="mi-voto"><span class="talon" aria-hidden="true"></span><span>${boleta}</span></div>` : ''}
    <p class="cargando-lento" hidden>Está tardando más de lo normal. Revisa tu conexión, seguimos intentando.</p>
  </div>`;
}
// Muestra la carga solo si demora (para que no parpadee) y avisa si tarda mucho. Devuelve con qué cancelarla.
function cargaDemorada(gen, texto, boleta) {
  const t1 = setTimeout(() => { if (gen === generacion) app.innerHTML = cargando(texto, boleta); }, 180);
  const t2 = setTimeout(() => { const el = gen === generacion && app.querySelector('.cargando-lento'); if (el) el.hidden = false; }, 8000);
  return () => { clearTimeout(t1); clearTimeout(t2); };
}

function mensaje(titulo, texto, boton, alTocar) {
  app.innerHTML = `<div class="espera pila"><h2>${esc(titulo)}</h2><p>${esc(texto)}</p>
    ${boton ? `<p style="margin-top:26px"><button class="btn" id="msg-btn">${esc(boton)}</button></p>` : ''}</div>`;
  if (boton) app.querySelector('#msg-btn').onclick = alTocar;
}

function confeti() {
  if (sinMovimiento()) return;
  const c = document.createElement('canvas');
  c.className = 'confeti';
  document.body.append(c);
  const ctx = c.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = c.width = innerWidth * dpr, H = c.height = innerHeight * dpr;
  const colores = ['#D81E28', '#1E4FD8', '#0E7C44', '#FF5FA2', '#FFFFFF', '#1B1B3A'];
  const ps = Array.from({ length: 150 }, (_, i) => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.25, y: H * 0.4,
    vx: (Math.random() - 0.5) * 16 * dpr, vy: (-Math.random() * 15 - 7) * dpr,
    w: (6 + Math.random() * 6) * dpr, h: (3 + Math.random() * 4) * dpr,
    a: Math.random() * 6, va: (Math.random() - 0.5) * 0.35, col: colores[i % colores.length],
  }));
  const t0 = performance.now();
  (function paso(t) {
    ctx.clearRect(0, 0, W, H);
    for (const p of ps) {
      p.vy += 0.42 * dpr; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.a += p.va;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
      ctx.fillStyle = p.col; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (t - t0 < 3500) requestAnimationFrame(paso); else c.remove();
  })(t0);
}

// Sello de lacre con borde irregular; id distinto por copia porque el degradado va dentro del SVG
// Las partes del sobre (bolsillo con franja de correo aéreo, solapa y sello): el mismo sobre para el anfitrión y los participantes
function partesSobre() {
  return `<span class="bolsillo"><svg viewBox="0 0 300 200" preserveAspectRatio="none">
    <path class="b-lado" d="M1.5 1.5 L162 116 L1.5 198.5 Z"/><path class="b-lado" d="M298.5 1.5 L138 116 L298.5 198.5 Z"/>
    <path class="b-fondo" d="M1.5 198.5 L150 84 L298.5 198.5 Z"/><path d="M14 194 L23 183 L32 183 L23 194 Z" fill="#D81E28" stroke="none"/><path d="M32 194 L41 183 L50 183 L41 194 Z" fill="#1E4FD8" stroke="none"/><path d="M50 194 L59 183 L68 183 L59 194 Z" fill="#D81E28" stroke="none"/><path d="M68 194 L77 183 L86 183 L77 194 Z" fill="#1E4FD8" stroke="none"/><path d="M86 194 L95 183 L104 183 L95 194 Z" fill="#D81E28" stroke="none"/><path d="M104 194 L113 183 L122 183 L113 194 Z" fill="#1E4FD8" stroke="none"/><path d="M122 194 L131 183 L140 183 L131 194 Z" fill="#D81E28" stroke="none"/><path d="M140 194 L149 183 L158 183 L149 194 Z" fill="#1E4FD8" stroke="none"/><path d="M158 194 L167 183 L176 183 L167 194 Z" fill="#D81E28" stroke="none"/><path d="M176 194 L185 183 L194 183 L185 194 Z" fill="#1E4FD8" stroke="none"/><path d="M194 194 L203 183 L212 183 L203 194 Z" fill="#D81E28" stroke="none"/><path d="M212 194 L221 183 L230 183 L221 194 Z" fill="#1E4FD8" stroke="none"/><path d="M230 194 L239 183 L248 183 L239 194 Z" fill="#D81E28" stroke="none"/><path d="M248 194 L257 183 L266 183 L257 194 Z" fill="#1E4FD8" stroke="none"/><path d="M266 194 L275 183 L284 183 L275 194 Z" fill="#D81E28" stroke="none"/>
    </svg></span>
    <span class="solapa-sombra"></span>
    <span class="solapa"><span class="cara fuera"><svg viewBox="0 0 300 116" preserveAspectRatio="none"><path d="M1.5 1.5 L298.5 1.5 L150 114.5 Z" fill="#FFFFFF"/></svg></span><span class="cara dentro"><svg viewBox="0 0 300 116" preserveAspectRatio="none"><defs><pattern id="pv-forro" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="2.4" fill="#FFFFFF" opacity=".9"/></pattern></defs><path d="M150 1.5 L298.5 114.5 L1.5 114.5 Z" fill="#1E4FD8"/><path d="M150 1.5 L298.5 114.5 L1.5 114.5 Z" fill="url(#pv-forro)" style="stroke:none"/></svg></span></span>
    <span class="sello" aria-hidden="true"><span class="mitad izq">${selloSVG()}</span><span class="mitad der">${selloSVG()}</span></span>`;
}

function selloSVG() {
  const borde = [], estrella = [];
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    const r = 41 + Math.cos(a * 12) * 4;
    borde.push(`${(50 + Math.cos(a) * r).toFixed(1)},${(50 + Math.sin(a) * r).toFixed(1)}`);
  }
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 7.5 : 17;
    estrella.push(`${(50 + Math.cos(a) * r).toFixed(1)},${(51 + Math.sin(a) * r).toFixed(1)}`);
  }
  const b = borde.join(' ');
  return `<svg viewBox="0 0 100 100" style="overflow:visible">
    <polygon points="${b}" fill="#1B1B3A" transform="translate(4 4)"/>
    <polygon points="${b}" fill="#D81E28" stroke="#1B1B3A" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="50" cy="50" r="27" fill="#FFCC29" stroke="#1B1B3A" stroke-width="3"/>
    <polygon points="${estrella.join(' ')}" fill="#D81E28" stroke="#1B1B3A" stroke-width="2.5" stroke-linejoin="round"/>
  </svg>`;
}

// Banderines de fiesta: dos cordeles (uno atrás, más pequeño) con banderas que se mecen.
// Se generan según el ancho de la pantalla y se vuelven a pintar si cambia.
function pintarBanderines() {
  const el = document.getElementById('banderines');
  if (!el) return;
  const w = Math.round(el.clientWidth || innerWidth);
  if (el.dataset.ancho === String(w)) return;
  el.dataset.ancho = String(w);
  const colores = ['#D81E28', '#1E4FD8', '#FFFFFF', '#0E7C44', '#FF5FA2'];
  const telas = ['', 'url(#pv-lunares)', '', 'url(#pv-rayas)', ''];
  let n = 0;
  const cordel = (y0, caida, paso, fw, fh, desfase, atras) => {
    const total = Math.max(4, Math.round(w / paso));
    const real = w / total;
    const curva = t => y0 + 2 * caida * t * (1 - t);
    let out = `<path d="M-10 ${y0} Q ${w / 2} ${y0 + caida} ${w + 10} ${y0}" fill="none" stroke="#1B1B3A" stroke-width="${atras ? 2 : 2.5}"/>`;
    for (let i = 0; i < total; i++) {
      const x = real / 2 + i * real;
      const t = (x + 10) / (w + 20);
      const y = curva(t);
      const ang = Math.atan((2 * caida * (1 - 2 * t)) / (w + 20)) * 180 / Math.PI;
      const k = (i + desfase) % colores.length;
      const hem = fw / 2 - (fw / 2) * (6 / fh);
      const tri = `${(x - fw / 2).toFixed(1)},${y.toFixed(1)} ${(x + fw / 2).toFixed(1)},${y.toFixed(1)} ${x.toFixed(1)},${(y + fh).toFixed(1)}`;
      out += `<g class="bandera" style="transform-origin:${x.toFixed(1)}px ${y.toFixed(1)}px;animation-delay:${(-(n++) * 0.53).toFixed(2)}s;animation-duration:${(3 + (i % 3) * 0.45).toFixed(2)}s">
        <g transform="rotate(${ang.toFixed(2)} ${x.toFixed(1)} ${y.toFixed(1)})">
          <polygon points="${tri}" fill="${colores[k]}"/>
          ${telas[k] ? `<polygon points="${tri}" fill="${telas[k]}"/>` : ''}
          <polygon points="${(x - fw / 2).toFixed(1)},${y.toFixed(1)} ${(x + fw / 2).toFixed(1)},${y.toFixed(1)} ${(x + hem).toFixed(1)},${(y + 6).toFixed(1)} ${(x - hem).toFixed(1)},${(y + 6).toFixed(1)}" fill="rgba(27,27,58,.25)"/>
          <polygon points="${tri}" fill="none" stroke="#1B1B3A" stroke-width="${atras ? 2 : 2.5}" stroke-linejoin="round"/>
        </g></g>`;
    }
    return atras ? `<g opacity=".55">${out}</g>` : out;
  };
  el.innerHTML = `<svg viewBox="0 0 ${w} 120" width="${w}" height="120">
    <defs>
      <pattern id="pv-lunares" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="1.8" fill="#FFFFFF" opacity=".9"/></pattern>
      <pattern id="pv-rayas" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="9" fill="#FFFFFF" opacity=".55"/></pattern>
    </defs>
    ${cordel(2, 64, 34, 22, 28, 2, true)}
    ${cordel(-6, 118, 46, 34, 44, 0, false)}
  </svg>`;
}
let esperaBanderines;
addEventListener('resize', () => { clearTimeout(esperaBanderines); esperaBanderines = setTimeout(pintarBanderines, 150); });

function pintarQR(el, texto) {
  if (!el) return;
  if (!window.qrcode) { el.remove(); return; }
  const qr = window.qrcode(0, 'M');
  qr.addData(texto);
  qr.make();
  el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
}

// La tarjeta de invitación (código + QR) como imagen PNG, para mandarla por chat o proyectarla
function caminoRedondo(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}
async function imagenInvitacion(codigo, titulo) {
  if (document.fonts) await Promise.all(['500 36px Rubik', '900 150px Rubik'].map(f => document.fonts.load(f).catch(() => {})));
  const W = 1200, H = 675, k = 2;
  const TINTA = '#1B1B3A', ROJO = '#D81E28', SOL = '#FFCC29', BLANCO = '#FFFFFF';
  const lienzo = document.createElement('canvas');
  lienzo.width = W * k; lienzo.height = H * k;
  const c = lienzo.getContext('2d');
  c.scale(k, k);
  c.fillStyle = SOL; c.fillRect(0, 0, W, H);
  c.textBaseline = 'alphabetic';

  // el nombre de la encuesta arriba, si tiene
  const ch = 440, cx = 80, cw = W - 160;
  const cy = titulo ? 160 : Math.round((H - ch) / 2);
  if (titulo) {
    let fs = 52;
    const fuenteT = () => `900 ${fs}px Rubik, sans-serif`;
    c.font = fuenteT();
    while (c.measureText(titulo).width > cw && fs > 24) { fs -= 2; c.font = fuenteT(); }
    c.fillStyle = TINTA; c.textAlign = 'center';
    c.fillText(titulo, W / 2, 112);
  }

  // la tarjeta: blanca, borde de tinta y sombra dura
  c.fillStyle = TINTA; caminoRedondo(c, cx + 12, cy + 12, cw, ch, 36); c.fill();
  c.fillStyle = BLANCO; caminoRedondo(c, cx, cy, cw, ch, 36); c.fill();
  c.lineWidth = 6; c.strokeStyle = TINTA; c.stroke();

  // el QR a la derecha
  const qs = 330, qx = cx + cw - 56 - qs, qy = cy + (ch - qs) / 2;
  caminoRedondo(c, qx, qy, qs, qs, 22); c.fillStyle = BLANCO; c.fill(); c.lineWidth = 6; c.stroke();
  if (window.qrcode) {
    const qr = window.qrcode(0, 'M');
    qr.addData(enlaceSala(codigo)); qr.make();
    const n = qr.getModuleCount(), celda = Math.floor((qs - 44) / n), x0 = qx + (qs - celda * n) / 2, y0 = qy + (qs - celda * n) / 2;
    c.fillStyle = '#000000';
    for (let f = 0; f < n; f++) for (let col = 0; col < n; col++) if (qr.isDark(f, col)) c.fillRect(x0 + col * celda, y0 + f * celda, celda, celda);
  }

  // "Código para entrar" y el código grande, que se achica si no cabe
  const lx = cx + 64, ancho = qx - 44 - lx;
  c.textAlign = 'left';
  c.fillStyle = TINTA; c.font = '500 36px Rubik, sans-serif';
  c.fillText('Código para entrar', lx, cy + 162);
  let fs = 170, sep, anchos;
  const medir = () => {
    c.font = `900 ${fs}px Rubik, sans-serif`;
    sep = fs * 0.08;
    anchos = [...codigo].map(l => c.measureText(l).width);
    return anchos.reduce((a, b) => a + b, 0) + sep * (anchos.length - 1);
  };
  while (medir() > ancho && fs > 60) fs -= 4;
  c.fillStyle = ROJO;
  let x = lx;
  [...codigo].forEach((l, i) => { c.fillText(l, x, cy + 200 + fs * 0.72); x += anchos[i] + sep; });

  return new Promise(r => lienzo.toBlob(r, 'image/png'));
}
// En el celular abre "compartir" (guardar en fotos, mandar por WhatsApp…); en el PC la descarga
async function entregarImagen(blob, nombre) {
  const archivo = new File([blob], nombre, { type: 'image/png' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [archivo] })) {
    try { await navigator.share({ files: [archivo] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// "Pregunta 2 de 5", o "Desempate de la pregunta 2\" (y "Desempate 2 de la pregunta 2" si se vuelve a empatar)
const etiquetaPregunta = d => (d.ronda > 1
  ? `${d.ronda === 2 ? 'Desempate' : `Desempate ${d.ronda - 1}`} de la pregunta ${d.numero}`
  : `Pregunta ${d.numero} de ${d.total}`);
const enlaceSala = codigo => `${location.origin}${location.pathname}?sala=${codigo}`;

/* ───────── sincronización: Realtime avisa, y si se cae, se consulta cada pocos segundos ───────── */

const sync = { canal: null, timer: null, fn: null, corriendo: false, otra: false, conectado: false };

function escuchar(codigo, fn) {
  parar();
  sync.fn = fn;
  sync.canal = sb.channel('sala:' + codigo, { config: { private: false } })
    .on('broadcast', { event: 'cambio' }, () => refrescar())
    .subscribe(estado => {
      const antes = sync.conectado;
      sync.conectado = estado === 'SUBSCRIBED';
      if (sync.conectado && !antes) refrescar();
    });
  refrescar();
  programar();
}

function programar() {
  clearTimeout(sync.timer);
  if (!sync.fn) return;
  sync.timer = setTimeout(() => { refrescar(); programar(); }, sync.conectado ? 8000 : 2500);
}

async function refrescar() {
  if (!sync.fn) return;
  if (sync.corriendo) { sync.otra = true; return; }
  sync.corriendo = true;
  try { await sync.fn(); } catch (e) { console.error(e); }
  sync.corriendo = false;
  if (sync.otra) { sync.otra = false; refrescar(); }
}

function parar() {
  sync.fn = null;
  sync.otra = false;
  sync.conectado = false;
  clearTimeout(sync.timer);
  if (sync.canal) { sb.removeChannel(sync.canal); sync.canal = null; }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) refrescar(); });

// Muestra "sin conexión" una sola vez mientras dure el corte
let avisadoSinRed = false;
function falloRed(e) {
  if (!avisadoSinRed) { avisadoSinRed = true; aviso(e.message); }
}
function redOk() { avisadoSinRed = false; }

/* ───────── una sola pestaña ─────────
   Con Web Locks solo una pestaña tiene la llave. Las demás muestran "Usar aquí" y esperan en fila:
   si la pestaña activa se cierra, la siguiente sigue sola. Así nadie vota ni maneja la sala dos veces
   desde el mismo navegador. */

const LLAVE = 'pa-votar-pestana';
const pestana = { activa: false, cancelarEspera: null };

function pedirLlave(opciones) {
  let obtenida = false;
  navigator.locks.request(LLAVE, opciones, async lock => {
    if (!lock) { bloquearPestana(); return; }   // ifAvailable y otra pestaña la tiene
    obtenida = true;
    pestana.cancelarEspera?.();
    pestana.cancelarEspera = null;
    pestana.activa = true;
    enrutar();
    await new Promise(() => {});                // se queda con la llave mientras la pestaña viva
  }).catch(() => {
    // AbortError: otra pestaña tocó "Usar aquí" (si ya la teníamos) o cancelamos la espera (si no)
    if (obtenida) bloquearPestana();
  });
}

function bloquearPestana() {
  pestana.activa = false;
  parar();
  generacion++;
  app.onclick = app.oninput = app.onsubmit = app.onkeydown = null;
  app.classList.remove('ancho');
  document.querySelectorAll('.modal-fondo').forEach(m => m.remove());
  app.innerHTML = `<div class="espera pila">
      <h2>Pa' votar ya está abierta en otra pestaña</h2>
      <p>Para que nadie vote ni maneje la sala dos veces, solo se puede usar en una pestaña a la vez.</p>
      <p style="margin-top:26px"><button class="btn" id="usar-aqui">Usar aquí</button></p>
      <p class="nota">Si cierras la otra pestaña, esta sigue sola.</p>
    </div>`;
  app.querySelector('#usar-aqui').onclick = () => pedirLlave({ steal: true });
  // en fila, por si la otra pestaña se cierra
  if (!pestana.cancelarEspera) {
    const ctl = new AbortController();
    pestana.cancelarEspera = () => ctl.abort();
    pedirLlave({ signal: ctl.signal });
  }
}

/* ───────── rutas ───────── */

let generacion = 0;
let codigoInvitacion = '';
const ruta = () => location.hash.slice(1) || '/';

function ir(r) {
  if (ruta() === r) enrutar(); else location.hash = r;
}

function enrutar() {
  if (!pestana.activa) return;
  parar();
  const gen = ++generacion;
  app.onclick = app.oninput = app.onsubmit = app.onkeydown = null;
  app.classList.remove('ancho');
  window.scrollTo(0, 0);
  const r = ruta();
  if (r === '/crear' || r === '/crear/resultados') return vistaCrear(r === '/crear/resultados' ? 'resultados' : 'encuesta');
  if (r === '/encuestas') return vistaMisEncuestas();
  if (r.startsWith('/encuesta/')) return vistaAbrirEncuesta(r.slice('/encuesta/'.length), gen);
  if (r === '/anfitrion') return vistaAnfitrion(gen);
  if (r === '/sala') return vistaParticipante(gen);
  return vistaInicio();
}

window.addEventListener('hashchange', enrutar);
document.addEventListener('click', e => {
  const b = e.target.closest('[data-ir]');
  if (b) { e.preventDefault(); ir(b.dataset.ir); }
});

/* ───────── inicio ───────── */

// Encuestas de este dispositivo: la que está en edición se marca (o va de primera si no está en la lista)
function filasEncuestas() {
  const borrador = leer(K_BORRADOR), mis = leer(K_MIS) || [];
  const enEdicion = tieneContenido(borrador) ? borrador : null;
  const filas = mis.map(e => (enEdicion && e.codigo === enEdicion.codigo
    ? { codigo: e.codigo, titulo: enEdicion.titulo.trim() || e.titulo, n: enEdicion.preguntas.length, actual: true, sucio: enEdicion.sucio }
    : e));
  if (enEdicion && !filas.some(e => e.actual)) {
    filas.unshift({ codigo: enEdicion.codigo, titulo: enEdicion.titulo.trim(), n: enEdicion.preguntas.length, actual: true, sucio: enEdicion.sucio });
  }
  return { filas, enEdicion };
}

// Abre el editor en blanco; si la encuesta en edición tiene algo sin guardar, pregunta antes
async function crearEncuestaNueva() {
  const { enEdicion } = filasEncuestas();
  if (enEdicion && (enEdicion.sucio || !enEdicion.codigo)) {
    const texto = !enEdicion.codigo
      ? 'Tienes una encuesta sin guardar. Si creas una nueva, se pierde. ¿Seguir?'
      : `${enEdicion.titulo.trim() || 'La encuesta que estabas editando'} tiene cambios sin guardar. Si creas una nueva, se pierden. ¿Seguir?`;
    if (!(await confirmar(texto, 'Crear nueva'))) return;
  }
  guardar(K_BORRADOR, normalizarEncuesta(null));
  ir('/crear');
}

function vistaMisEncuestas() {
  const { filas } = filasEncuestas();
  app.innerHTML = `
    <div class="barra"><button class="enlace" data-ir="/">Volver</button><span>${plural(filas.length, 'encuesta', 'encuestas')}</span></div>
    <div class="pila-g">
      <div class="pila"><h2>Mis encuestas</h2><p class="suave">Las que guardaste o abriste en este dispositivo.</p></div>
      ${filas.length ? `<div class="caja">
        <ul class="lista-enc">${filas.map(e => `<li><button class="fila-enc${e.actual ? ' actual' : ''}" data-ir="${e.codigo ? `/encuesta/${esc(e.codigo)}` : '/crear'}">
          <span class="t">${esc(e.titulo || 'Sin nombre')}<span class="suave"> ${plural(e.n || 0, 'pregunta', 'preguntas')}</span>
            ${e.actual ? `<span class="seguir">${!e.codigo ? 'Sin guardar, seguir editando' : e.sucio ? 'Seguir editando (cambios sin guardar)' : 'Seguir editando'}</span>` : ''}</span>
          <span class="c">${e.codigo ? esc(fmtCod(e.codigo)) : ''}</span></button></li>`).join('')}</ul></div>`
      : `<div class="caja pila"><p><strong>Todavía no tienes encuestas en este dispositivo.</strong></p>
          <p class="suave">Si guardaste una en otro celular o PC, ábrela aquí abajo con su código.</p></div>`}
      <button class="btn ancho sec" data-acc="nueva">Crear encuesta</button>
      <form id="f-abrir" class="pila" novalidate>
        <label class="campo"><span>Abrir una encuesta con su código</span>
          <span class="fila-abrir"><input class="entrada codigo-enc" name="codigo" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX">
          <button class="btn sec" type="submit">Abrir</button></span></label>
        <p class="error" id="e-abrir" hidden></p>
      </form>
    </div>`;
  app.onclick = e => { if (e.target.closest('[data-acc="nueva"]')) crearEncuestaNueva(); };
  const fa = app.querySelector('#f-abrir');
  fa.onsubmit = e => {
    e.preventDefault();
    const c = limpiarCod(fa.codigo.value);
    const ea = app.querySelector('#e-abrir');
    if (c.length !== 8) { ea.textContent = 'El código de la encuesta tiene 8 letras o números.'; ea.hidden = false; return; }
    ir('/encuesta/' + c);
  };
}

function vistaInicio() {
  const anf = leer(K_ANF), yo = leer(K_YO);
  const { filas } = filasEncuestas();
  app.innerHTML = `
    <header class="marca">
      <h1>Pa' votar</h1>
      <p>Crea tus preguntas, comparte el código y abre el sobre para ver quién ganó.</p>
    </header>
    <div class="pila-g">
      ${yo ? `<div class="caja pila sesion"><button class="cerrar-x" data-acc="salir-yo" aria-label="Salir de la sala ${esc(yo.codigo)}"><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 5 L15 15 M15 5 L5 15" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></button>
        <p>Estás en la sala <strong>${esc(yo.codigo)}</strong> como ${esc(yo.nombre)}.</p>
        <button class="btn ancho oro" data-ir="/sala">Volver a la votación</button></div>` : ''}
      ${anf ? `<div class="caja pila sesion"><button class="cerrar-x" data-acc="salir-anf" aria-label="Dejar la sala ${esc(anf.codigo)}"><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M5 5 L15 15 M15 5 L5 15" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></button>
        <p>Tienes abierta la sala <strong>${esc(anf.codigo)}</strong>.</p>
        <button class="btn ancho oro" data-ir="/anfitrion">Volver a mi sala</button></div>` : ''}
      <form id="f-unirse" class="pila" novalidate>
        <h2>Unirme a una votación</h2>
        <label class="campo"><span>Código de la sala</span>
          <input class="entrada codigo" name="codigo" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(codigoInvitacion)}"></label>
        <label class="campo"><span>Tu nombre</span>
          <input class="entrada" name="nombre" maxlength="30" autocomplete="nickname" value="${esc(leer(K_NOMBRE) || '')}"></label>
        <p class="error" id="e-unirse" hidden></p>
        <button class="btn ancho" type="submit">Entrar a la sala</button>
      </form>
      <div class="separador">o</div>
      <section class="pila">
        <h2>Hacer una votación</h2>
        <p class="suave">Escribe tu encuesta, guárdala con un código y publícala cuando quieras.</p>
        <div class="dos-botones">
          <button class="btn sec" data-acc="nueva">Crear encuesta</button>
          <button class="btn sec" data-ir="/encuestas">Mis encuestas${filas.length ? ` <span class="cuenta">${filas.length}</span>` : ''}</button>
        </div>
      </section>
    </div>`;

  // La X de cada tarjeta: salir de la sala donde voto, o dejar de manejar la sala que abrí
  app.onclick = async e => {
    const b = e.target.closest('[data-acc]');
    if (!b) return;
    if (b.dataset.acc === 'salir-yo' && yo) {
      if (!(await confirmar(`¿Salir de la sala ${yo.codigo}? Si la votación ya empezó, no podrás volver a entrar.`, 'Salir'))) return;
      rpc('salir', { p_codigo: yo.codigo, p_token: yo.token }).catch(() => {});
      borrar(K_YO);
      aviso(`Saliste de la sala ${yo.codigo}`);
      vistaInicio();
    }
    if (b.dataset.acc === 'nueva') { crearEncuestaNueva(); return; }
    if (b.dataset.acc === 'salir-anf' && anf) {
      if (!(await confirmar(`¿Dejar la sala ${anf.codigo}? Este dispositivo deja de manejarla y no podrás volver como anfitrión.`, 'Dejar la sala'))) return;
      borrar(K_ANF);
      aviso(`Dejaste la sala ${anf.codigo}`);
      vistaInicio();
    }
  };

  const f = app.querySelector('#f-unirse');
  const err = app.querySelector('#e-unirse');
  if (codigoInvitacion) f.nombre.focus();
  f.codigo.oninput = () => { f.codigo.value = f.codigo.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  f.onsubmit = async e => {
    e.preventDefault();
    const codigo = f.codigo.value.trim().toUpperCase();
    const nombre = f.nombre.value.trim();
    const fallo = m => { err.textContent = m; err.hidden = false; };
    if (codigo.length !== 5) return fallo('El código tiene 5 letras o números.');
    if (!nombre) return fallo('Escribe tu nombre.');
    err.hidden = true;
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Entrando…';
    try {
      const r = await rpc('unirse', { p_codigo: codigo, p_nombre: nombre });
      guardar(K_YO, { codigo: r.codigo, token: r.token, nombre: r.nombre });
      guardar(K_NOMBRE, r.nombre);
      codigoInvitacion = '';
      ir('/sala');
    } catch (ex) {
      fallo(ex.message);
      btn.disabled = false; btn.textContent = 'Entrar a la sala';
    }
  };
}

/* ───────── encuestas: escribir, guardar con código y publicar ───────── */

const nuevaPregunta = () => ({ texto: '', tipo: 'opciones', opciones: ['', ''] });
const fmtCod = c => (c && c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c || '');
const limpiarCod = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const tieneContenido = b => !!b && !!(b.titulo?.trim() || b.preguntas?.some(p => p.texto?.trim() || p.opciones?.some(o => o.trim())));

function normalizarEncuesta(e) {
  const preguntas = (Array.isArray(e?.preguntas) ? e.preguntas : []).map(p => {
    const q = {
      texto: String(p?.texto ?? ''),
      tipo: p?.tipo === 'participantes' ? 'participantes' : 'opciones',
      opciones: Array.isArray(p?.opciones) ? p.opciones.map(o => String(o ?? '')) : [],
    };
    while (q.opciones.length < 2) q.opciones.push('');
    return q;
  });
  if (!preguntas.length) preguntas.push(nuevaPregunta());
  return { codigo: e?.codigo || null, titulo: String(e?.titulo ?? ''), preguntas, sucio: !!e?.sucio };
}

function recordarEncuesta(b) {
  const lista = (leer(K_MIS) || []).filter(x => x.codigo !== b.codigo);
  lista.unshift({ codigo: b.codigo, titulo: b.titulo.trim(), n: b.preguntas.length });
  guardar(K_MIS, lista.slice(0, 20));
}
const olvidarEncuesta = codigo => guardar(K_MIS, (leer(K_MIS) || []).filter(x => x.codigo !== codigo));

async function vistaAbrirEncuesta(codigo, gen) {
  codigo = limpiarCod(codigo);
  const actual = leer(K_BORRADOR);
  if (actual?.codigo === codigo && actual.sucio) { location.replace('#/crear'); return; }   // seguir con los cambios sin guardar
  if (actual?.sucio && tieneContenido(actual)
      && !(await confirmar('Tienes cambios sin guardar en la encuesta que estabas escribiendo. ¿Descartarlos y abrir la otra?', 'Descartar y abrir'))) {
    location.replace('#/crear');
    return;
  }
  const info = (leer(K_MIS) || []).find(x => x.codigo === codigo);
  const boleta = info?.titulo
    ? `${esc(info.titulo)} <strong>${esc(fmtCod(codigo))}</strong>`
    : `Código <strong>${esc(fmtCod(codigo))}</strong>`;
  const listo = cargaDemorada(gen, 'Abriendo tu encuesta', boleta);
  try {
    const e = await rpc('abrir_encuesta', { p_codigo: codigo });
    listo();
    if (gen !== generacion) return;
    const b = normalizarEncuesta(e);
    guardar(K_BORRADOR, b);
    recordarEncuesta(b);
    location.replace('#/crear');
  } catch (ex) {
    listo();
    if (gen !== generacion) return;
    if (/no existe/i.test(ex.message)) olvidarEncuesta(codigo);
    mensaje('No se pudo abrir la encuesta', ex.message, 'Volver a mis encuestas', () => ir('/encuestas'));
  }
}

function vistaCrear(seccionInicial = 'encuesta') {
  const b = normalizarEncuesta(leer(K_BORRADOR));
  let cambios = 0;   // para no marcar como guardado algo que se escribió mientras se guardaba
  const salvar = () => guardar(K_BORRADOR, b);
  const ensuciar = () => { cambios++; const antes = b.sucio; b.sucio = true; salvar(); if (!antes) pintarEstado(); };

  function htmlEstado() {
    if (!b.codigo) return '<p class="suave">Todavía no está guardada. Guárdala y te doy un código para volver a ella desde cualquier celular o PC.</p>';
    return `<div class="estado-enc">
        <div><span>Código de la encuesta</span><strong>${esc(fmtCod(b.codigo))}</strong></div>
        <button class="btn chico sec" data-acc="copiar">Copiar</button>
      </div>
      <p class="nota">${b.sucio ? 'Tienes cambios sin guardar.' : 'Todo guardado.'}</p>`;
  }
  const pintarEstado = () => { const el = app.querySelector('#estado'); if (el) el.innerHTML = htmlEstado(); };

  // Pestañas: "Encuesta" (el editor) y "Resultados" (quién ganó y quién votó por qué, por sala; solo se ve aquí)
  let seccion = seccionInicial;
  let historial = null;            // null = cargando, lista de salas (la más reciente primero), o { error }
  let salaSel = null;              // código de la sala que se está viendo
  let vistaRes = 'resumen';        // 'resumen' (por pregunta) o 'persona'
  const terminadas = () => Array.isArray(historial) ? historial.filter(s => s.estado === 'terminada').length : 0;
  const fechaSala = s => new Date(s.creada).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const unir = l => l.length > 1 ? l.slice(0, -1).join(', ') + ' y ' + l[l.length - 1] : (l[0] || '');

  function htmlPestanas() {
    const n = terminadas();
    const tab = (id, txt) => `<button role="tab" id="tab-${id}" aria-controls="panel-${id}" aria-selected="${seccion === id}" tabindex="${seccion === id ? 0 : -1}" data-acc="seccion" data-s="${id}">${txt}</button>`;
    return tab('encuesta', 'Encuesta') + tab('resultados', `Resultados${n ? ` <span class="pest-n" id="pest-n">${n}</span>` : ''}`);
  }

  function htmlPreguntaRes(q) {
    const total = q.opciones.reduce((s, o) => s + o.votos, 0);
    const empate = q.ganadores.length > 1;
    return `<section class="res-preg">
        <p class="num-preg">${etiquetaPregunta(q)}</p>
        <h3>${esc(q.texto)}</h3>
        <p class="nota">${total} de ${plural(total + q.sin_voto.length, 'persona votó', 'personas votaron')}</p>
        <ul class="res-ops">${q.opciones.map(o => {
          const pct = total ? Math.round((o.votos / total) * 100) : 0;
          const gana = q.ganadores.includes(o.label);
          return `<li class="${gana ? 'gana' : ''}${o.votos ? '' : ' cero'}">
            <div class="res-fila"><span class="op">${esc(o.label)}${gana ? ` <span class="gano">${empate ? 'Empató' : 'Ganó'}</span>` : ''}</span>
              <span class="n">${plural(o.votos, 'voto', 'votos')}, ${pct}%</span></div>
            <div class="res-barra" aria-hidden="true"><div style="width:${pct}%"></div></div>
            ${o.votantes.length ? `<div class="ph-quien">${o.votantes.map(n => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
          </li>`;
        }).join('')}</ul>
        ${q.sin_voto.length ? `<p class="nota">No votaron: ${esc(unir(q.sin_voto))}</p>` : ''}
      </section>`;
  }

  function htmlPersonas(sala) {
    // cada persona con lo que votó en cada pregunta (como las respuestas individuales de un formulario)
    const gente = [];
    const voto = new Map();
    (sala.preguntas || []).forEach((q, k) => {
      q.opciones.forEach(o => o.votantes.forEach(n => { if (!gente.includes(n)) gente.push(n); voto.set(n + '\n' + k, o.label); }));
      q.sin_voto.forEach(n => { if (!gente.includes(n)) gente.push(n); });
    });
    if (!gente.length) return '<p class="suave">Nadie votó en esta sala.</p>';
    gente.sort((x, y) => x.localeCompare(y, 'es', { sensitivity: 'base' }));   // en orden alfabético, para encontrar a alguien rápido
    return gente.map(n => `<section class="res-persona"><h3>${esc(n)}</h3>
        <ul>${(sala.preguntas || []).map((q, k) => {
          const v = voto.get(n + '\n' + k);
          const ronda = q.ronda > 1 ? ` <span class="ronda">${q.ronda === 2 ? 'Desempate' : `Desempate ${q.ronda - 1}`}</span>` : '';
          return `<li><span class="q">${q.numero}. ${esc(q.texto)}${ronda}</span>${v ? `<strong>${esc(v)}</strong>` : '<span class="no">No votó</span>'}</li>`;
        }).join('')}</ul></section>`).join('');
  }

  function htmlResultados() {
    const vacio = txt => `<div class="res-vacio"><div class="urna-chica" aria-hidden="true"><span>★</span></div><p>${txt}</p></div>`;
    if (!b.codigo) return vacio('Guarda la encuesta y publícala. Cuando termine una votación, aquí ves quién ganó y quién votó por qué.');
    if (historial === null) return '<p class="suave puntos">Cargando</p>';
    if (historial.error) return `<p class="error">${esc(historial.error)}</p><p><button class="enlace" data-acc="recargar-hist">Reintentar</button></p>`;
    if (!historial.length) return vacio('Todavía no hay votaciones de esta encuesta. Publícala y, cuando termine la votación, aquí ves quién ganó y quién votó por qué.');
    const sala = historial.find(s => s.codigo === salaSel) || historial.find(s => s.estado === 'terminada') || historial[0];
    salaSel = sala.codigo;
    const selector = historial.length > 1
      ? `<div class="salas-sel" role="group" aria-label="Elige la sala">${historial.map(s => `
          <button data-acc="sala" data-sala="${esc(s.codigo)}" aria-pressed="${s.codigo === sala.codigo}">
            <strong>Sala ${esc(s.codigo)}</strong><span>${s.estado === 'terminada' ? esc(fechaSala(s)) : s.estado === 'lobby' ? 'Sin empezar' : 'En curso'}</span></button>`).join('')}
        </div>` : '';
    const cab = `<div class="res-cab">
        <div><h2>Sala ${esc(sala.codigo)}</h2><p class="suave">${esc(fechaSala(sala))}, ${plural(sala.personas, 'persona', 'personas')}</p></div>
        <button class="enlace" data-acc="recargar-hist">Actualizar</button>
      </div>`;
    if (sala.estado !== 'terminada') {
      return selector + cab + `<div class="caja"><p>${sala.estado === 'lobby' ? 'Esta sala todavía no ha empezado.' : 'Esta votación sigue en curso.'} Los resultados salen aquí cuando termine.</p></div>`;
    }
    return selector + cab + `
      <div class="tipo" role="group" aria-label="Cómo ver los resultados">
        <button type="button" data-acc="vista-res" data-v="resumen" aria-pressed="${vistaRes === 'resumen'}">Por pregunta</button>
        <button type="button" data-acc="vista-res" data-v="persona" aria-pressed="${vistaRes === 'persona'}">Por persona</button>
      </div>
      <div class="pila-g">${vistaRes === 'resumen' ? (sala.preguntas || []).map(htmlPreguntaRes).join('') : htmlPersonas(sala)}</div>
      <p class="nota">Solo se ve aquí, nadie de la sala recibe aviso. Las salas se borran a los 7 días.</p>`;
  }
  function pintarHistorial() {
    const el = app.querySelector('#panel-resultados');
    if (el) el.innerHTML = htmlResultados();
    const tabs = app.querySelector('.pestanas');
    if (tabs) tabs.innerHTML = htmlPestanas();
  }
  function cambiarSeccion(s, foco) {
    if (s === seccion) return;
    seccion = s;
    history.replaceState(null, '', '#/crear' + (s === 'resultados' ? '/resultados' : ''));
    app.querySelector('.pestanas').innerHTML = htmlPestanas();
    app.querySelector('#panel-encuesta').hidden = s !== 'encuesta';
    app.querySelector('#panel-resultados').hidden = s !== 'resultados';
    app.querySelector('.pie-fijo').hidden = s !== 'encuesta';
    if (foco) app.querySelector(`#tab-${s}`)?.focus();
    if (s === 'resultados' && b.codigo) cargarHistorial(true);
  }
  async function cargarHistorial(callado = false) {
    if (!b.codigo) return;
    const codigo = b.codigo;
    if (!callado || !Array.isArray(historial)) { historial = null; pintarHistorial(); }
    try { historial = await rpc('resultados_encuesta', { p_codigo: codigo }); }
    catch (ex) { historial = { error: ex.message }; }
    if (b.codigo === codigo) pintarHistorial();
  }

  function pintar(enfocar) {
    app.innerHTML = `
      <div class="barra"><button class="enlace" data-ir="/encuestas">Volver</button><button class="enlace" data-acc="nueva">Nueva encuesta</button></div>
      <div class="pestanas" role="tablist" aria-label="Tu encuesta">${htmlPestanas()}</div>
      <div class="pila-g" id="panel-encuesta" role="tabpanel" aria-labelledby="tab-encuesta"${seccion === 'encuesta' ? '' : ' hidden'}>
        <div class="pila"><h2>Tu encuesta</h2><div id="estado" class="pila">${htmlEstado()}</div></div>
        <label class="campo"><span>Nombre de la encuesta</span>
          <input class="entrada" id="titulo" maxlength="80" value="${esc(b.titulo)}" placeholder="Premios de fin de año" aria-describedby="e-titulo"></label>
        <p class="error" id="e-titulo" hidden>Ponle un nombre a la encuesta.</p>
        ${b.preguntas.map((p, i) => `
          <section class="pregunta-ed" data-i="${i}">
            <div class="cabeza"><h3>Pregunta ${i + 1}</h3>${b.preguntas.length > 1 ? '<button class="enlace" data-acc="quitar-preg">Quitar</button>' : ''}</div>
            <textarea class="entrada" data-campo="texto" maxlength="200" rows="2" aria-label="Texto de la pregunta ${i + 1}" placeholder="¿Quién es el más puntual?">${esc(p.texto)}</textarea>
            <div class="tipo" role="group" aria-label="Por qué se vota en la pregunta ${i + 1}">
              <button type="button" data-acc="tipo" data-tipo="opciones" aria-pressed="${p.tipo === 'opciones'}">Opciones que escribo</button>
              <button type="button" data-acc="tipo" data-tipo="participantes" aria-pressed="${p.tipo === 'participantes'}">Votar por la gente</button>
            </div>
            ${p.tipo === 'opciones' ? `
              <div>${p.opciones.map((o, j) => `
                <div class="opcion-ed">
                  <input class="entrada" data-campo="opcion" data-j="${j}" maxlength="80" value="${esc(o)}" placeholder="Opción ${j + 1}" aria-label="Opción ${j + 1}">
                  ${p.opciones.length > 2 ? `<button class="quitar" data-acc="quitar-op" data-j="${j}" aria-label="Quitar opción ${j + 1}">×</button>` : ''}
                </div>`).join('')}
              </div>
              <button class="btn chico sec mt" data-acc="agregar-op">Agregar opción</button>`
            : '<p class="nota">Las opciones serán los nombres de quienes estén en la sala al iniciar.</p>'}
          </section>`).join('')}
        <button class="btn ancho sec" data-acc="agregar-preg">Agregar pregunta</button>
        ${b.codigo ? '<p><button class="enlace" data-acc="borrar">Borrar esta encuesta</button></p>' : ''}
        <p class="error" id="e-crear" hidden></p>
      </div>
      <div class="pila-g" id="panel-resultados" role="tabpanel" aria-labelledby="tab-resultados"${seccion === 'resultados' ? '' : ' hidden'}>${htmlResultados()}</div>
      <div class="pie-fijo"${seccion === 'encuesta' ? '' : ' hidden'}><div class="dos">
        <button class="btn sec" id="guardar">Guardar</button>
        <button class="btn" id="publicar">Publicar</button>
      </div></div>`;
    if (enfocar) app.querySelector(enfocar)?.focus();
  }

  const error = m => {
    const err = app.querySelector('#e-crear');
    err.textContent = m; err.hidden = !m;
    if (m) err.scrollIntoView({ block: 'center' });
  };
  // el nombre es obligatorio: sin él no se guarda ni se publica
  const faltaNombre = () => {
    if (b.titulo.trim()) return false;
    error('');
    app.querySelector('#e-titulo').hidden = false;
    const campo = app.querySelector('#titulo');
    campo.setAttribute('aria-invalid', 'true');
    campo.focus();
    return true;
  };
  const ocupado = (si, texto) => {
    const g = app.querySelector('#guardar'), p = app.querySelector('#publicar');
    g.disabled = p.disabled = si;
    if (texto) (texto.boton === 'g' ? g : p).textContent = si ? texto.t : (texto.boton === 'g' ? 'Guardar' : 'Publicar');
  };

  async function guardarEnServidor() {
    const v = cambios;
    const enviar = cod => rpc('guardar_encuesta', { p_codigo: cod, p_titulo: b.titulo, p_preguntas: b.preguntas });
    let r;
    try { r = await enviar(b.codigo); } catch (ex) {
      if (!b.codigo || !/no existe/i.test(ex.message)) throw ex;
      olvidarEncuesta(b.codigo);   // la borraron: se guarda como nueva
      r = await enviar(null);
    }
    const nueva = b.codigo !== r.codigo;
    b.codigo = r.codigo;
    if (v === cambios) b.sucio = false;
    salvar();
    recordarEncuesta(b);
    return nueva;
  }

  app.oninput = e => {
    const t = e.target;
    if (t.id === 'titulo') { b.titulo = t.value; t.removeAttribute('aria-invalid'); app.querySelector('#e-titulo').hidden = true; ensuciar(); return; }
    const sec = t.closest('.pregunta-ed');
    if (!sec) return;
    const p = b.preguntas[+sec.dataset.i];
    if (t.dataset.campo === 'texto') p.texto = t.value;
    else if (t.dataset.campo === 'opcion') p.opciones[+t.dataset.j] = t.value;
    else return;
    ensuciar();
  };

  app.onkeydown = e => {
    const t = e.target;
    if (t.getAttribute('role') === 'tab' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      return cambiarSeccion(seccion === 'encuesta' ? 'resultados' : 'encuesta', true);
    }
    // Enter en una opción salta a la siguiente (o crea una nueva)
    if (e.key !== 'Enter' || t.dataset.campo !== 'opcion') return;
    e.preventDefault();
    const i = +t.closest('.pregunta-ed').dataset.i, j = +t.dataset.j, p = b.preguntas[i];
    if (j === p.opciones.length - 1) { p.opciones.push(''); ensuciar(); pintar(); }
    app.querySelector(`.pregunta-ed[data-i="${i}"] input[data-j="${j + 1}"]`)?.focus();
  };

  app.onclick = async e => {
    if (e.target.closest('#guardar')) return clicGuardar();
    if (e.target.closest('#publicar')) return clicPublicar();
    const btn = e.target.closest('[data-acc]');
    if (!btn) return;
    const sec = btn.closest('.pregunta-ed');
    const i = sec ? +sec.dataset.i : -1;
    const p = b.preguntas[i];
    switch (btn.dataset.acc) {
      case 'seccion':
        return cambiarSeccion(btn.dataset.s);
      case 'sala':
        salaSel = btn.dataset.sala; pintarHistorial();
        return;
      case 'vista-res':
        vistaRes = btn.dataset.v; pintarHistorial();
        return;
      case 'recargar-hist':
        cargarHistorial(true);
        return;
      case 'copiar':
        try { await navigator.clipboard.writeText(fmtCod(b.codigo)); aviso('Código copiado'); }
        catch { aviso(`Anótalo: ${fmtCod(b.codigo)}`); }
        return;
      case 'nueva':
        if (b.sucio && tieneContenido(b) && !(await confirmar('Tienes cambios sin guardar. ¿Empezar una encuesta nueva de todas formas?', 'Empezar nueva'))) return;
        Object.assign(b, normalizarEncuesta(null));
        salvar(); pintar(); window.scrollTo(0, 0);
        return;
      case 'borrar':
        if (!(await confirmar(`¿Borrar la encuesta ${fmtCod(b.codigo)}? Ya no se podrá abrir con ese código.`, 'Borrar'))) return;
        try {
          await rpc('borrar_encuesta', { p_codigo: b.codigo });
          olvidarEncuesta(b.codigo);
          Object.assign(b, normalizarEncuesta(null));
          salvar(); pintar(); window.scrollTo(0, 0);
          aviso('Encuesta borrada');
        } catch (ex) { aviso(ex.message); }
        return;
      case 'tipo':
        p.tipo = btn.dataset.tipo;
        while (p.opciones.length < 2) p.opciones.push('');
        break;
      case 'agregar-op':
        p.opciones.push(''); ensuciar();
        return pintar(`.pregunta-ed[data-i="${i}"] input[data-j="${p.opciones.length - 1}"]`);
      case 'quitar-op':
        p.opciones.splice(+btn.dataset.j, 1);
        break;
      case 'agregar-preg':
        b.preguntas.push(nuevaPregunta()); ensuciar();
        pintar(`.pregunta-ed[data-i="${b.preguntas.length - 1}"] textarea`);
        app.querySelector(`.pregunta-ed[data-i="${b.preguntas.length - 1}"]`)?.scrollIntoView({ block: 'center' });
        return;
      case 'quitar-preg':
        if (!(await confirmar(`¿Quitar la pregunta ${i + 1}?`, 'Quitar'))) return;
        b.preguntas.splice(i, 1);
        break;
      default: return;
    }
    ensuciar();
    pintar();
  };

  async function clicGuardar() {
    if (faltaNombre()) return;
    if (!tieneContenido(b)) return error('Escribe al menos una pregunta antes de guardar.');
    error('');
    ocupado(true, { boton: 'g', t: 'Guardando…' });
    try {
      const nueva = await guardarEnServidor();
      if (nueva) historial = [];
      pintar();
      aviso(nueva ? `Guardada con el código ${fmtCod(b.codigo)}` : 'Cambios guardados');
    } catch (ex) {
      error(ex.message);
      ocupado(false, { boton: 'g' });
    }
  }

  async function clicPublicar() {
    if (faltaNombre()) return;
    const preguntas = b.preguntas.map(p => ({
      texto: p.texto.trim(),
      tipo: p.tipo,
      opciones: p.tipo === 'opciones' ? p.opciones.map(o => o.trim()).filter(Boolean) : [],
    }));
    for (let i = 0; i < preguntas.length; i++) {
      if (!preguntas[i].texto) return error(`A la pregunta ${i + 1} le falta el texto.`);
      if (preguntas[i].tipo === 'opciones' && preguntas[i].opciones.length < 2) return error(`La pregunta ${i + 1} necesita al menos 2 opciones.`);
    }
    const anf = leer(K_ANF);
    if (anf && !(await confirmar(`Ya tienes abierta la sala ${anf.codigo}. Si publicas otra, dejas de manejar esa. ¿Seguir?`, 'Publicar'))) return;
    error('');
    ocupado(true, { boton: 'p', t: 'Publicando…' });
    try {
      if (!b.codigo || b.sucio) await guardarEnServidor();
      const r = await rpc('crear_sala', { p_titulo: b.titulo.trim(), p_preguntas: preguntas, p_encuesta: b.codigo });
      guardar(K_ANF, { codigo: r.codigo, token: r.token });
      ir('/anfitrion');
    } catch (ex) {
      error(ex.message);
      ocupado(false, { boton: 'p' });
    }
  }

  pintar();
  cargarHistorial();
}

/* ───────── anfitrión ───────── */

function vistaAnfitrion(gen) {
  const ses = leer(K_ANF);
  if (!ses) return ir('/');
  app.classList.add('ancho');
  app.innerHTML = cargando('Abriendo tu sala');
  let clave = null, actualizar = null, datos = null;
  let tarjetaInv = null;   // la imagen de la invitación, lista antes de que la pidan (compartir necesita el toque fresco)

  const barra = d => `<div class="barra"><span>${d.titulo ? esc(d.titulo) : 'Tu sala'}, código <strong>${esc(d.codigo)}</strong></span>
    <button class="enlace" data-acc="salir">Salir</button></div>`;

  escuchar(ses.codigo, async () => {
    let d;
    try { d = await rpc('estado_anfitrion', { p_codigo: ses.codigo, p_token: ses.token }); }
    catch (e) {
      if (gen !== generacion) return;
      if (/anfitri/i.test(e.message)) {
        parar(); borrar(K_ANF);
        return mensaje('Esta sala ya no existe', 'Las salas se borran solas a los 7 días. Publica tu encuesta otra vez.', 'Ir a la encuesta', () => ir('/crear'));
      }
      if (!clave) mensaje('No se pudo abrir la sala', e.message, 'Reintentar', () => refrescar());
      else falloRed(e);
      return;
    }
    redOk();
    if (gen !== generacion) return;
    datos = d;
    const c = d.estado === 'lobby' ? 'lobby' : d.estado === 'terminada' ? 'fin' : (d.fase === 'votando' ? 'votar' : 'sobre') + d.pregunta.id;
    if (c !== clave) {
      clave = c;
      if (c === 'lobby') actualizar = anfLobby(d);
      else if (c === 'fin') actualizar = anfFin(d);
      else if (d.fase === 'votando') actualizar = anfVotar(d);
      else actualizar = anfSobre(d);
      window.scrollTo(0, 0);
    }
    actualizar?.(d);
  });

  const accion = async (fn, args, btn) => {
    if (btn) btn.disabled = true;
    try { await rpc(fn, { p_codigo: ses.codigo, p_token: ses.token, ...args }); await refrescar(); }
    catch (e) { aviso(e.message); }
    finally { if (btn && btn.isConnected) btn.disabled = false; }
  };

  app.onclick = async e => {
    const btn = e.target.closest('[data-acc]');
    if (!btn || !datos) return;
    switch (btn.dataset.acc) {
      case 'salir':
        if (await confirmar(`Si sales, este dispositivo deja de manejar la sala ${ses.codigo} y no podrás volver como anfitrión.`, 'Salir')) {
          parar(); borrar(K_ANF); ir('/');
        }
        break;
      case 'bajar-inv': {
        const blob = await (tarjetaInv || imagenInvitacion(datos.codigo, datos.titulo || ''));
        if (!blob) { aviso('No se pudo crear la imagen'); break; }
        await entregarImagen(blob, `Sala ${datos.codigo}.png`);
        break;
      }
      case 'sacar': {
        const p = datos.participantes.find(x => x.id === btn.dataset.id);
        if (p && await confirmar(`¿Sacar a ${p.nombre} de la sala?`, 'Sacar')) accion('sacar', { p_participante: p.id }, btn);
        break;
      }
      case 'iniciar':
        if (await confirmar(`¿Iniciar con ${plural(datos.participantes.length, 'persona', 'personas')}? Después ya nadie más puede entrar.`, 'Iniciar')) accion('iniciar', {}, btn);
        break;
      case 'cerrar': {
        const faltan = datos.participantes.filter(p => !p.voto).length;
        if (await confirmar(`${faltan === 1 ? 'Falta' : 'Faltan'} ${plural(faltan, 'persona', 'personas')} por votar. ¿Cerrar esta pregunta con los votos que hay?`, 'Cerrar votación')) accion('cerrar_votacion', {}, btn);
        break;
      }
      case 'desempatar': {
        const g = datos.ganadores || [];
        const lista = g.slice(0, -1).join(', ') + ' y ' + g[g.length - 1];
        if (await confirmar(`¿Volver a votar solo entre ${lista}? Votan las mismas personas.`, 'Desempatar')) accion('desempatar', {}, btn);
        break;
      }
      case 'siguiente':
        accion('siguiente', {}, btn);
        break;
      case 'otra':
        parar(); borrar(K_ANF); ir('/crear/resultados');   // vuelve directo a los resultados de la sala que acaba de terminar
        break;
      default: break;
    }
  };

  function listaGente(d, conVoto) {
    if (!d.participantes.length) return '<li class="vacio">Todavía no ha entrado nadie.</li>';
    return d.participantes.map(p => `<li>
      ${conVoto ? `<span class="marca-voto${p.voto ? ' si' : ''}" aria-label="${p.voto ? 'Ya votó' : 'Falta'}">${p.voto ? '✓' : ''}</span>` : ''}
      <span class="nombre">${esc(p.nombre)}</span>
      <button class="btn chico sec" data-acc="sacar" data-id="${esc(p.id)}">Sacar</button></li>`).join('');
  }

  // Solo repinta la lista si cambió, para no perder el foco en los botones
  function pintarSiCambia(el, html) {
    if (el && el.dataset.firma !== html) { el.innerHTML = html; el.dataset.firma = html; }
  }

  function anfLobby(d) {
    app.innerHTML = `${barra(d)}
      <div class="sala-grid">
        <div class="pila-g">
          <div class="invitacion">
            <div class="inv-txt"><p>Código para entrar</p><div class="cod">${esc(d.codigo)}</div></div>
            <div class="qr" role="img" aria-label="Código QR para entrar a la sala"></div>
            <button class="btn chico sec inv-bajar" data-acc="bajar-inv">Descargar tarjeta</button>
          </div>
          <div class="pila">
            <button class="btn ancho" data-acc="iniciar" disabled>Iniciar votación</button>
            <p class="nota">Al iniciar, ya nadie más puede entrar. Tienes ${plural(d.total, 'pregunta lista', 'preguntas listas')}.</p>
          </div>
        </div>
        <section class="caja"><h2 class="contador" id="cuantos"></h2><ul class="gente" id="gente"></ul></section>
      </div>`;
    pintarQR(app.querySelector('.qr'), enlaceSala(d.codigo));
    tarjetaInv = imagenInvitacion(d.codigo, d.titulo || '').catch(() => null);
    return d2 => {
      app.querySelector('#cuantos').textContent = `En la sala: ${d2.participantes.length}`;
      pintarSiCambia(app.querySelector('#gente'), listaGente(d2, false));
      const ini = app.querySelector('[data-acc="iniciar"]');
      if (ini) ini.disabled = d2.participantes.length === 0;
    };
  }

  function anfVotar(d) {
    app.innerHTML = `${barra(d)}
      <div class="sala-grid">
        <div class="pila-g">
          <div class="pila"><p class="num-preg">${etiquetaPregunta(d)}</p><p class="texto-preg">${esc(d.pregunta.texto)}</p></div>
          <div class="pila"><p class="contador" id="cont"></p><div class="progreso"><div id="prog" style="width:0"></div></div></div>
          <div class="pila"><button class="btn sec" data-acc="cerrar">Cerrar votación ya</button>
            <p class="nota">Si alguien no va a votar, ciérrala aquí o sácalo de la sala. El sobre sale solo cuando todos votan.</p></div>
        </div>
        <section class="caja"><h2 class="contador">Quién ya votó</h2><ul class="gente" id="gente"></ul></section>
      </div>`;
    return d2 => {
      const n = d2.participantes.length, v = d2.participantes.filter(p => p.voto).length;
      app.querySelector('#cont').textContent = `${v} de ${n} ya votaron`;
      app.querySelector('#prog').style.width = (n ? (v / n) * 100 : 0) + '%';
      pintarSiCambia(app.querySelector('#gente'), listaGente(d2, true));
    };
  }

  function anfSobre(d) {
    const g = d.ganadores || [];
    const top = d.resultados?.[0]?.votos || 0;
    let et, nombre, votos;
    if (!g.length) { et = 'Esta vez'; nombre = 'Nadie votó'; votos = ''; }
    else if (g.length === 1) { et = 'Y el ganador es'; nombre = g[0]; votos = plural(top, 'voto', 'votos'); }
    else { et = 'Hubo empate entre'; nombre = g.slice(0, -1).join(', ') + ' y ' + g[g.length - 1]; votos = `${plural(top, 'voto', 'votos')} cada uno`; }
    const tam = nombre.length <= 8 ? 2.6 : nombre.length <= 14 ? 2.1 : nombre.length <= 26 ? 1.6 : 1.2;
    const ultima = d.numero >= d.total;
    const abierta = d.fase === 'revelado';
    const max = Math.max(1, top);
    const revelado = `${et} ${nombre}`;

    app.innerHTML = `${barra(d)}
      <div class="angosto pila-g">
        <div class="pila"><p class="num-preg">${etiquetaPregunta(d)}</p><p class="texto-preg">${esc(d.pregunta.texto)}</p></div>
        <div>
          <div class="escena-sobre${abierta ? ' abierta listo quieto' : ''}">
            <div class="rayos" aria-hidden="true"></div>
            <div class="flota">
              <button class="sobre" aria-label="${esc(abierta ? revelado : 'Abrir el sobre con el ganador')}">
                <span class="atras"></span>
                <span class="tarjeta"><span class="marco">
                  <span class="et">${et}</span>
                  <span class="ganador" style="font-size:${tam}rem">${esc(nombre)}</span>
                  <span class="votos">${votos}</span>
                </span></span>
                ${partesSobre()}
              </button>
            </div>
            <div class="sombra-sobre" aria-hidden="true"></div>
          </div>
          <p class="toca"${abierta ? ' hidden' : ''}>Toca el sobre para ver quién ganó</p>
        </div>
        <div class="despues pila-g${abierta ? ' ver' : ''}">
          <section class="caja"><h2 class="contador">Votos</h2>
            <ul class="resultados">${(d.resultados || []).map(r => `
              <li class="${g.includes(r.label) ? 'gana' : ''}"><div class="fila"><span>${esc(r.label)}</span><span>${r.votos}</span></div>
              <div class="barra-r"><div style="width:${(r.votos / max) * 100}%"></div></div></li>`).join('')}
            </ul></section>
          ${g.length > 1 ? `<div class="pila"><button class="btn ancho oro" data-acc="desempatar">Desempatar</button>
            <p class="nota">Se vuelve a votar solo entre ${esc(nombre)}, con las mismas personas. Si prefieres dejar el empate, dale ${ultima ? 'Ver resumen' : 'Siguiente pregunta'}.</p></div>` : ''}
          <button class="btn ancho${g.length > 1 ? ' sec' : ''}" data-acc="siguiente">${ultima ? 'Ver resumen' : 'Siguiente pregunta'}</button>
        </div>
      </div>`;

    const escena = app.querySelector('.escena-sobre');
    const sobre = app.querySelector('.sobre');
    const despues = app.querySelector('.despues');
    if (!abierta) despues.querySelectorAll('button').forEach(x => { x.tabIndex = -1; });
    sobre.onclick = async () => {
      if (escena.classList.contains('abierta')) return;
      // se parte el sello, se abre la solapa y sube la tarjeta; luego brillo, rayos y confeti
      escena.classList.add('abierta');
      app.querySelector('.toca').hidden = true;
      accion('abrir_sobre', {});
      const rapido = sinMovimiento();
      await tarda(rapido ? 0 : 1750);
      escena.classList.add('listo');
      sobre.setAttribute('aria-label', revelado);
      if (g.length) confeti();
      await tarda(rapido ? 0 : 600);
      despues.classList.add('ver');
      despues.querySelectorAll('button').forEach(x => { x.tabIndex = 0; });
    };
    return null;
  }

  function anfFin(d) {
    app.innerHTML = `${barra(d)}
      <div class="angosto pila-g">
        <div class="pila"><h2>Así quedó</h2>${d.titulo ? `<p class="suave">${esc(d.titulo)}</p>` : ''}</div>
        <ol class="resumen">${(d.historial || []).map(h => `
          <li><p class="q">${h.numero}. ${esc(h.texto)}</p>
          <p class="g">${h.ganadores.length ? esc(h.ganadores.length > 1 ? h.ganadores.slice(0, -1).join(', ') + ' y ' + h.ganadores[h.ganadores.length - 1] : h.ganadores[0]) : 'Nadie votó'}</p>
          ${h.desempate ? `<p class="nota">${h.ganadores.length > 1 ? 'Siguió empatado después del desempate' : 'Ganó en el desempate'}</p>` : h.ganadores.length > 1 ? '<p class="nota">Empate</p>' : ''}</li>`).join('')}
        </ol>
        <button class="btn ancho" data-acc="otra">Volver a la encuesta</button>
        <p class="nota">La encuesta sigue guardada: puedes editarla o publicarla otra vez.</p>
      </div>`;
    parar();
    return null;
  }
}

/* ───────── participante ───────── */

function vistaParticipante(gen) {
  const yo = leer(K_YO);
  if (!yo) return ir('/');
  app.innerHTML = cargando('Entrando a la sala', `Sala <strong>${esc(yo.codigo)}</strong>`);
  let clave = null, actualizar = null;
  let votadoEn = null;   // pregunta en la que acabo de votar, por si la consulta llega antes que el voto

  const barra = d => `<div class="barra"><span>Sala <strong>${esc(yo.codigo)}</strong></span><span>${esc(d?.nombre || yo.nombre)}</span></div>`;
  const fuera = (titulo, texto) => {
    parar(); borrar(K_YO);
    mensaje(titulo, texto, 'Volver al inicio', () => ir('/'));
  };

  escuchar(yo.codigo, async () => {
    let d;
    try { d = await rpc('estado_participante', { p_codigo: yo.codigo, p_token: yo.token }); }
    catch (e) {
      if (gen !== generacion) return;
      if (!clave) mensaje('No se pudo entrar a la sala', e.message, 'Reintentar', () => refrescar());
      else falloRed(e);
      return;
    }
    redOk();
    if (gen !== generacion) return;
    if (d.error) return fuera('Esta sala ya no existe', 'Pídele al anfitrión el código nuevo.');
    if (!d.activo) return fuera('El anfitrión te sacó de la sala', 'Si fue un error, pídele que te deje entrar en la próxima votación.');

    const yaVote = d.ya_vote || (d.pregunta && votadoEn === d.pregunta.id);
    let c;
    if (d.estado === 'lobby') c = 'lobby';
    else if (d.estado === 'terminada') c = 'fin';
    else if (d.fase === 'votando' && !yaVote) c = 'votar:' + d.pregunta.id;
    else c = `espera:${d.pregunta.id}:${yaVote ? 'v' : 'n'}`;

    if (c !== clave) {
      clave = c;
      if (c === 'lobby') actualizar = parLobby(d);
      else if (c === 'fin') actualizar = parFin(d);
      else if (c.startsWith('votar')) actualizar = parVotar(d);
      else actualizar = parEspera(d, yaVote, false);
      window.scrollTo(0, 0);
    }
    actualizar?.(d);
  });

  app.onclick = async e => {
    const btn = e.target.closest('[data-acc]');
    if (!btn) return;
    if (btn.dataset.acc === 'salir' && await confirmar('¿Salir de la sala? Para volver tendrías que entrar otra vez con el código.', 'Salir')) {
      parar();
      rpc('salir', { p_codigo: yo.codigo, p_token: yo.token }).catch(() => {});
      borrar(K_YO);
      ir('/');
    }
  };

  function parLobby(d) {
    app.innerHTML = `${barra(d)}
      <div class="espera">
        <h2>Ya estás dentro, ${esc(d.nombre)}</h2>
        <p class="puntos">Esperando a que el anfitrión inicie la votación</p>
      </div>
      <section class="pila" style="margin-top:40px;text-align:center">
        <p class="suave" id="cuantos"></p>
        <div class="chips" id="chips"></div>
        <p><button class="enlace" data-acc="salir">Salir de la sala</button></p>
      </section>`;
    return d2 => {
      const personas = d2.personas || [];
      app.querySelector('#cuantos').textContent = `En la sala: ${personas.length}`;
      const html = personas.map(n => `<span>${esc(n)}</span>`).join('');
      const el = app.querySelector('#chips');
      if (el.dataset.firma !== html) { el.innerHTML = html; el.dataset.firma = html; }
    };
  }

  function parVotar(d) {
    const q = d.pregunta;
    app.innerHTML = `${barra(d)}
      <div class="pila-g">
        <div class="pila"><p class="num-preg">${etiquetaPregunta(d)}</p><h2 class="texto-preg">${esc(q.texto)}</h2><p class="suave">${d.ronda > 1 ? 'Hubo empate. Vota otra vez, solo entre estas opciones.' : 'Marca una opción.'}</p></div>
        <div class="tarjeton">${q.opciones.map((o, i) => `
          <button class="opcion" aria-pressed="false" data-clave="${esc(o.clave)}"><span class="talon" aria-hidden="true">${i + 1}</span><span class="txt">${esc(o.label)}</span><span class="check" aria-hidden="true"></span></button>`).join('')}
        </div>
      </div>
      <div class="pie-fijo"><div><button class="btn ancho" id="votar" disabled>Votar</button></div></div>`;

    let elegida = null, elegidaTxt = '';
    const btn = app.querySelector('#votar');
    app.querySelectorAll('.opcion').forEach(op => {
      op.onclick = () => {
        app.querySelectorAll('.opcion').forEach(x => x.setAttribute('aria-pressed', String(x === op)));
        elegida = op.dataset.clave;
        const label = elegidaTxt = op.querySelector('.txt').textContent;
        btn.textContent = `Votar por ${label.length > 22 ? label.slice(0, 21) + '…' : label}`;
        btn.disabled = false;
      };
    });
    btn.onclick = async () => {
      if (elegida == null) return;
      btn.disabled = true; btn.textContent = 'Guardando tu voto…';
      try {
        await rpc('votar', { p_codigo: yo.codigo, p_token: yo.token, p_opcion: elegida });
        votadoEn = q.id;
        clave = `espera:${q.id}:v`;
        const dv = { ...d, gente: (d.gente || []).map(p => (p.yo ? { ...p, voto: true } : p)) };
        actualizar = parEspera(dv, true, true, elegidaTxt);
        actualizar(dv);
        refrescar();
      } catch (e) {
        if (/cerr/i.test(e.message)) { aviso(e.message); refrescar(); return; }
        aviso(e.message);
        btn.disabled = false; btn.textContent = 'Votar';
      }
    };
    return null;
  }

  function parEspera(d, voto, animar, miVotoLocal = '') {
    const q = d.pregunta || {};
    app.innerHTML = `${barra(d)}
      <div class="espera2">
        <div class="contexto"><p class="num-preg">${etiquetaPregunta(d)}</p><p class="preg-chica">${esc(q.texto || '')}</p></div>
        <div class="ilus" id="ilus" aria-hidden="true"></div>
        <div id="mi-voto"></div>
        <h2 id="t-espera"></h2>
        <p class="sub-espera"><span id="s-espera"></span><span class="tres" aria-hidden="true"><i></i><i></i><i></i></span></p>
        <section class="quien" id="quien" hidden><p class="suave" id="cuenta"></p><div class="fichas" id="fichas"></div></section>
      </div>`;
    const $ = s => app.querySelector(s);
    const html = (el, v) => { if (el.dataset.firma !== v) { el.innerHTML = v; el.dataset.firma = v; } };
    const texto = (el, v) => { if (el.textContent !== v) el.textContent = v; };
    let ilus = null;

    return d2 => {
      const fase = d2.fase;
      // Dibujo: la urna mientras votan; el sobre (el mismo del anfitrión, en pequeño) cuando ya votaron todos, que se abre cuando el anfitrión lo abre
      const tipo = fase === 'votando' ? 'urna' : 'sobre';
      if (tipo !== ilus) {
        $('#ilus').innerHTML = tipo === 'urna'
          ? `<div class="urna2${voto && animar && ilus === null ? ' cae' : ''}"><div class="papeleta"></div><div class="tapa"></div><div class="cuerpo"><span class="emblema">★</span></div></div>`
          : `<div class="escena-sobre mini${fase === 'revelado' ? ' abierta listo quieto' : ''}"><div class="flota"><div class="sobre">
              <span class="atras"></span><span class="tarjeta"><span class="marco"><span class="estrella">★</span></span></span>
              ${partesSobre()}
            </div></div><div class="sombra-sobre"></div></div>`;
        ilus = tipo;
      } else if (fase === 'revelado') {
        const escena = $('.escena-sobre');
        if (escena && !escena.classList.contains('abierta')) {
          // el anfitrión acaba de abrirlo: se parte el sello, se abre la solapa, sube la tarjeta y brilla
          escena.classList.add('abierta');
          setTimeout(() => escena.classList.add('listo'), sinMovimiento() ? 0 : 1750);
        }
      }

      const label = d2.mi_voto || miVotoLocal;
      html($('#mi-voto'), voto && label ? `<div class="mi-voto"><span class="talon" aria-hidden="true"></span><span>Votaste por <strong>${esc(label)}</strong></span></div>` : '');
      texto($('#t-espera'), !voto ? 'Esta pregunta se cerró antes de tu voto'
        : fase === 'votando' ? 'Tu voto quedó guardado'
        : fase === 'sobre' ? 'Ya votaron todos'
        : 'El anfitrión ya abrió el sobre');
      texto($('#s-espera'), fase === 'votando' ? 'Esperando a que voten los demás'
        : fase === 'sobre' ? 'Esperando a que el anfitrión abra el sobre'
        : 'Esperando a que el anfitrión avance');

      const gente = d2.gente || [];
      const faltan = gente.filter(p => !p.voto).length;
      $('#quien').hidden = fase !== 'votando' || !gente.length;
      texto($('#cuenta'), faltan ? `${faltan === 1 ? 'Falta' : 'Faltan'} ${plural(faltan, 'persona', 'personas')} por votar` : 'Ya votaron todos');
      html($('#fichas'), gente.map(p => `<span class="ficha${p.voto ? ' si' : ''}"><span class="tela"><span>${esc(p.nombre)}${p.yo ? ' (tú)' : ''}</span></span></span>`).join(''));
    };
  }

  function parFin(d) {
    app.innerHTML = `${barra(d)}
      <div class="espera">
        <h2>Se acabó la votación</h2>
        <p>Gracias por votar, ${esc(d.nombre)}.</p>
        <p style="margin-top:26px"><button class="btn sec" id="salir-fin">Salir</button></p>
      </div>`;
    app.querySelector('#salir-fin').onclick = () => { parar(); borrar(K_YO); ir('/'); };
    parar();
    return null;
  }
}

/* ───────── arranque ───────── */

pintarBanderines();

(function arrancar() {
  const q = new URLSearchParams(location.search);
  const sala = (q.get('sala') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  if (sala) {
    const yo = leer(K_YO);
    if (yo && yo.codigo === sala) {
      history.replaceState(null, '', location.pathname + '#/sala');
    } else {
      codigoInvitacion = sala;
      history.replaceState(null, '', location.pathname + '#/');
    }
  }
  if (navigator.locks?.request) {
    app.innerHTML = cargando();
    pedirLlave({ ifAvailable: true });
  } else {
    pestana.activa = true;   // navegador sin Web Locks: funciona sin el bloqueo
    enrutar();
  }
})();
