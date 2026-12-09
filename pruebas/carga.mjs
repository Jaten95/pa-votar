// Prueba de carga de Pa' votar contra el Supabase real.
//
// Simula una sala completa con N personas conectadas a la vez (30 por defecto) más el anfitrión.
// Cada persona es un cliente aparte, con su propia conexión en vivo, y se sincroniza igual que la app:
// escucha el canal "sala:CODIGO", vuelve a pedir el estado con cada aviso y, de respaldo, pregunta
// cada 8 s (o cada 2,5 s si se cae la conexión en vivo).
//
// Recorrido:
//   1. Entran todas las personas casi al mismo tiempo (como si todos escanearan el QR).
//   2. Pregunta 1 (votar por alguien de la sala): votan repartidos en 15 s, como gente de verdad.
//   3. Pregunta 2 (opciones): votan todos en menos de 2 s.
//   4. Pregunta 3 (opciones): votan todos en el mismo instante (el peor caso).
// En cada paso mide cuánto tarda cada persona en ver el cambio y si le llegó por el aviso en vivo
// o por la consulta de respaldo. Al final revisa que todos los votos se contaron bien.
//
// Uso:  PERSONAS=30 node pruebas/carga.mjs
// Opcional: SUPA_URL y SUPA_KEY para apuntar a otro proyecto (por defecto, los de app.js).

import { createClient } from '@supabase/supabase-js';
import { readFileSync, appendFileSync } from 'node:fs';

const appJs = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const URL_SB = process.env.SUPA_URL || appJs.match(/const SUPA_URL = '([^']+)'/)[1];
const KEY = process.env.SUPA_KEY || appJs.match(/const SUPA_KEY = '([^']+)'/)[1];
const N = Math.max(1, Number(process.env.PERSONAS || 30));
const MAX_ESPERA = Number(process.env.MAX_ESPERA_MS || 10000);   // lo máximo aceptable para ver un cambio
const TIEMPO_PASO = 45000;                                         // si en esto no lo ven todos, el paso falla

const ahora = () => Date.now();
const dormir = ms => new Promise(r => setTimeout(r, ms));
const azar = (a, b) => a + Math.random() * (b - a);
const percentil = (l, p) => {
  if (!l.length) return null;
  const o = [...l].sort((a, b) => a - b);
  return o[Math.min(o.length - 1, Math.ceil((p / 100) * o.length) - 1)];
};
const seg = ms => ms == null ? '-' : (ms / 1000).toFixed(2) + ' s';

const llamadas = [];      // duración de cada consulta a la base
const erroresRpc = [];

// ───────── un cliente: el anfitrión o una persona ─────────
class Cliente {
  constructor(nombre, anfitrion = false) {
    this.nombre = nombre;
    this.anfitrion = anfitrion;
    this.sb = createClient(URL_SB, KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    this.estado = null;
    this.historial = [];          // cada cambio de estado que vio: { t, d, causa }
    this.clave = null;
    this.conectado = false;
    this.conexiones = 0;          // veces que quedó suscrito al canal (1 = nunca se cayó)
    this.caidas = [];             // estados de la conexión en vivo distintos de SUBSCRIBED
    this.avisos = 0;              // avisos en vivo recibidos
    this.corriendo = false; this.otra = false; this.causaOtra = null;
    this.parado = false;
  }

  async rpc(fn, args) {
    const t0 = ahora();
    const { data, error } = await this.sb.rpc(fn, args);
    llamadas.push(ahora() - t0);
    if (error) {
      erroresRpc.push(`${this.nombre} ${fn}: ${error.message}`);
      throw new Error(error.message);
    }
    return data;
  }

  // igual que escuchar() de la app
  escuchar(codigo, token) {
    this.codigo = codigo; this.token = token;
    this.canal = this.sb.channel('sala:' + codigo, { config: { private: false } })
      .on('broadcast', { event: 'cambio' }, () => { this.avisos++; this.refrescar('en vivo'); })
      .subscribe(estado => {
        const antes = this.conectado;
        this.conectado = estado === 'SUBSCRIBED';
        if (this.conectado) this.conexiones++;
        else if (!this.parado) this.caidas.push(estado);
        if (this.conectado && !antes) this.refrescar('reconexión');
      });
    this.refrescar('inicio');
    this.programar();
  }

  programar() {
    clearTimeout(this.timer);
    if (this.parado) return;
    this.timer = setTimeout(() => { this.refrescar('respaldo'); this.programar(); }, this.conectado ? 8000 : 2500);
  }

  async refrescar(causa) {
    if (this.parado) return;
    if (this.corriendo) {
      this.otra = true;
      if (causa === 'en vivo' || !this.causaOtra) this.causaOtra = causa;
      return;
    }
    this.corriendo = true;
    try {
      const d = await this.rpc(this.anfitrion ? 'estado_anfitrion' : 'estado_participante',
        { p_codigo: this.codigo, p_token: this.token });
      this.estado = d;
      const clave = [d.estado, d.fase, d.numero, d.ronda, d.estado === 'lobby' ? (d.personas || d.participantes || []).length : ''].join('|');
      if (clave !== this.clave) { this.clave = clave; this.historial.push({ t: ahora(), d, causa }); }
    } catch { /* ya quedó anotado en erroresRpc */ }
    this.corriendo = false;
    if (this.otra) { const c = this.causaOtra; this.otra = false; this.causaOtra = null; this.refrescar(c); }
  }

  async cerrar() {
    this.parado = true;
    clearTimeout(this.timer);
    await this.sb.removeAllChannels().catch(() => {});
  }
}

// ───────── medir un paso: cuánto tarda cada persona en ver un estado ─────────
const pasos = [];
// "buscarDesde" sirve en las rondas de votos: la sala se cierra con el último voto que llega a la base,
// y alguien puede ver el cierre antes de que a quien votó de último le llegue la respuesta (eso cuenta como 0 s).
async function esperarQueTodosVean(nombre, gente, desde, cumple, buscarDesde = desde) {
  const fin = desde + TIEMPO_PASO;
  const vio = p => p.historial.find(h => h.t >= buscarDesde && cumple(h.d));
  while (ahora() < fin && !gente.every(vio)) await dormir(50);
  const vistos = gente.map(vio).filter(Boolean);
  const tiempos = vistos.map(h => Math.max(0, h.t - desde));
  const paso = {
    nombre,
    vieron: vistos.length,
    total: gente.length,
    enVivo: vistos.filter(h => h.causa === 'en vivo').length,
    p50: percentil(tiempos, 50), p95: percentil(tiempos, 95), max: tiempos.length ? Math.max(...tiempos) : null,
    faltaron: gente.filter(p => !vio(p)).map(p => p.nombre),
  };
  paso.ok = paso.vieron === paso.total && paso.max <= MAX_ESPERA;
  pasos.push(paso);
  console.log(`${paso.ok ? '✔' : '✘'} ${nombre}: ${paso.vieron}/${paso.total} en ${seg(paso.max)} (p50 ${seg(paso.p50)}, por aviso en vivo ${paso.enVivo}/${paso.vieron})`
    + (paso.faltaron.length ? `  faltaron: ${paso.faltaron.join(', ')}` : ''));
  return paso;
}

// ───────── una ronda de votos ─────────
const elegidos = [];
let ultimoInicio = 0;  // cuándo empezó a votar la ronda actual   // por pregunta: lo que votó cada persona (para comparar con el conteo final)
async function votarRonda(gente, numero, reparto) {
  const votos = new Map();
  const listos = await Promise.all(gente.map(async p => {
    // espera a ver la pregunta con sus opciones, como en la pantalla
    const fin = ahora() + TIEMPO_PASO;
    while (ahora() < fin) {
      const d = p.estado;
      if (d?.estado === 'votando' && d.fase === 'votando' && d.numero === numero && d.pregunta?.opciones?.length) break;
      await dormir(50);
    }
    const ops = p.estado?.pregunta?.opciones || [];
    if (!ops.length) return null;
    const op = ops[Math.floor(Math.random() * ops.length)];
    return { p, op };
  }));
  const conOpcion = listos.filter(Boolean);
  if (conOpcion.length < gente.length) console.log(`  ${gente.length - conOpcion.length} personas no vieron las opciones`);
  const t0 = ahora();
  let ultimo = t0;
  ultimoInicio = t0;
  await Promise.all(conOpcion.map(async ({ p, op }) => {
    if (reparto) await dormir(azar(0, reparto));
    for (let intento = 1; intento <= 2; intento++) {
      try {
        await p.rpc('votar', { p_codigo: p.codigo, p_token: p.token, p_opcion: op.clave });
        votos.set(p.nombre, op.label);
        break;
      } catch (e) { if (intento === 2) console.log(`  ${p.nombre} no pudo votar: ${e.message}`); }
    }
    ultimo = Math.max(ultimo, ahora());
  }));
  elegidos[numero - 1] = votos;
  console.log(`  ${votos.size}/${gente.length} votos en ${seg(ultimo - t0)}`);
  return ultimo;
}

// ───────── la prueba ─────────
async function main() {
  console.log(`Prueba de carga: ${N} personas + anfitrión contra ${URL_SB}\n`);
  const inicio = ahora();
  const anf = new Cliente('Anfitrión', true);
  const preguntas = [
    { texto: '¿Quién es el más puntual?', tipo: 'participantes' },
    { texto: '¿Qué tomamos en la reunión?', tipo: 'opciones', opciones: ['Café', 'Té', 'Chocolate', 'Agua'] },
    { texto: '¿Repetimos el próximo año?', tipo: 'opciones', opciones: ['Sí', 'No'] },
  ];
  const sala = await anf.rpc('crear_sala', { p_titulo: 'Prueba de carga (automática)', p_preguntas: preguntas });
  console.log(`Sala ${sala.codigo}\n`);
  anf.escuchar(sala.codigo, sala.token);
  const accion = (fn, extra = {}) => anf.rpc(fn, { p_codigo: sala.codigo, p_token: sala.token, ...extra });

  // 1) entran todos casi a la vez
  const gente = Array.from({ length: N }, (_, i) => new Cliente(`Persona ${String(i + 1).padStart(2, '0')}`));
  let t0 = ahora();
  await Promise.all(gente.map(async p => {
    await dormir(azar(0, 2000));
    const yo = await p.rpc('unirse', { p_codigo: sala.codigo, p_nombre: p.nombre });
    p.escuchar(yo.codigo, yo.token);
  }));
  await esperarQueTodosVean('Entran y ven a todos en la sala', gente, t0, d => d.estado === 'lobby' && (d.personas || []).length === N);
  await esperarQueTodosVean('El anfitrión ve a todos', [anf], t0, d => (d.participantes || []).length === N);
  // que las conexiones en vivo terminen de abrir
  const finConexion = ahora() + 15000;
  while (ahora() < finConexion && !gente.every(p => p.conectado)) await dormir(100);
  console.log(`  conectados en vivo: ${gente.filter(p => p.conectado).length}/${N}\n`);

  // 2) empieza la votación
  t0 = ahora();
  await accion('iniciar');
  await esperarQueTodosVean('Ven la pregunta 1 al iniciar', gente, t0, d => d.estado === 'votando' && d.fase === 'votando' && d.numero === 1);

  const ronda = async (numero, reparto, descripcion) => {
    console.log(`\nPregunta ${numero}: ${descripcion}`);
    const ultimo = await votarRonda(gente, numero, reparto);
    await esperarQueTodosVean(`P${numero}: ven "Ya votaron todos"`, gente, ultimo, d => d.numero === numero && d.fase === 'sobre', ultimoInicio);
    await esperarQueTodosVean(`P${numero}: el anfitrión ve el sobre listo`, [anf], ultimo, d => d.numero === numero && d.fase === 'sobre', ultimoInicio);
    t0 = ahora();
    await accion('abrir_sobre');
    await esperarQueTodosVean(`P${numero}: ven que se abrió el sobre`, gente, t0, d => d.numero === numero && d.fase === 'revelado');
    // el conteo del anfitrión tiene que cuadrar con lo que votó cada uno
    const d = await anf.rpc('estado_anfitrion', { p_codigo: sala.codigo, p_token: sala.token });
    const esperado = {};
    for (const l of elegidos[numero - 1].values()) esperado[l] = (esperado[l] || 0) + 1;
    const contado = Object.fromEntries((d.resultados || []).filter(r => r.votos > 0).map(r => [r.label, r.votos]));
    const cuadra = JSON.stringify(Object.entries(esperado).sort()) === JSON.stringify(Object.entries(contado).sort())
      && elegidos[numero - 1].size === N;
    pasos.push({ nombre: `P${numero}: el conteo cuadra (${elegidos[numero - 1].size} votos)`, ok: cuadra, vieron: cuadra ? 1 : 0, total: 1 });
    console.log(`${cuadra ? '✔' : '✘'} P${numero}: conteo ${JSON.stringify(contado)}`);
    t0 = ahora();
    await accion('siguiente');
    if (numero < preguntas.length) {
      await esperarQueTodosVean(`Ven la pregunta ${numero + 1}`, gente, t0, d => d.estado === 'votando' && d.fase === 'votando' && d.numero === numero + 1);
    } else {
      await esperarQueTodosVean('Ven que la votación terminó', gente, t0, d => d.estado === 'terminada');
    }
  };
  await ronda(1, 15000, 'votan repartidos en 15 s (gente normal)');
  await ronda(2, 2000, 'votan todos en menos de 2 s');
  await ronda(3, 0, 'votan todos en el mismo instante');

  // ───────── resumen ─────────
  const todos = [anf, ...gente];
  const conCaidas = todos.filter(p => p.conexiones > 0 && (p.conexiones > 1 || p.caidas.length));
  const nuncaEnVivo = todos.filter(p => p.conexiones === 0);
  const avisos = todos.reduce((s, p) => s + p.avisos, 0);
  const ok = pasos.every(p => p.ok) && !erroresRpc.length;
  const lineas = [
    `## ${ok ? '✅' : '❌'} Prueba de carga: ${N} personas a la vez en una sala`,
    '',
    `Sala \`${sala.codigo}\`, ${preguntas.length} preguntas, duración ${seg(ahora() - inicio)}. Se acepta hasta ${seg(MAX_ESPERA)} para ver cada cambio.`,
    '',
    '| Paso | Lo vieron | Más lento | Mediana | Por aviso en vivo |',
    '|---|---|---|---|---|',
    ...pasos.map(p => `| ${p.ok ? '✅' : '❌'} ${p.nombre} | ${p.vieron}/${p.total} | ${seg(p.max)} | ${seg(p.p50)} | ${p.enVivo == null ? '-' : `${p.enVivo}/${p.vieron}`} |`),
    '',
    `- Conexiones en vivo: ${todos.length - nuncaEnVivo.length}/${todos.length} se conectaron; ${conCaidas.length} se cayeron alguna vez y se reconectaron${conCaidas.length ? ` (${[...new Set(conCaidas.flatMap(p => p.caidas))].join(', ')})` : ''}.`,
    `- Avisos en vivo recibidos: ${avisos}.`,
    `- Consultas a la base: ${llamadas.length}, mediana ${seg(percentil(llamadas, 50))}, p95 ${seg(percentil(llamadas, 95))}, la más lenta ${seg(Math.max(...llamadas))}.`,
    `- Errores en consultas: ${erroresRpc.length}${erroresRpc.length ? '\n' + erroresRpc.slice(0, 10).map(e => `  - ${e}`).join('\n') : ''}.`,
  ];
  console.log('\n' + lineas.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lineas.join('\n') + '\n');

  await Promise.all(todos.map(p => p.cerrar()));
  // la sala de prueba se borra sola con la limpieza de salas viejas (a los 7 días)
  process.exit(ok ? 0 : 1);
}

main().catch(e => { console.error('La prueba se cayó:', e); process.exit(1); });
