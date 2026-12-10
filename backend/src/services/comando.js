'use strict';

// Centro de comando (Martín, 10/12/2026): ver en vivo qué hacen los bots del servidor de Jarvis.
//
//   · El relé del servidor (conector/comando/rele.py) sube dos cosas con COMANDO_TOKEN:
//       – eventos: la charla de Martín con Jarvis (mensajes, herramientas que usó) y lo que hace cada bot adentro
//         de un sistema, contado por Pato (pide, entra, va a tal pantalla, toca, escribe, lee, sale);
//       – cuadros: la pantalla real del Chrome de Pato, como mucho uno por segundo. Pato graba recién cuando ya
//         entró: mientras escribe la clave no hay pantalla.
//   · Una "corrida" es una sesión de Pato (su id). Los cuadros van a R2 (comando/<corrida>/<n>.jpg) y el último
//     queda también en memoria para la vista en vivo.
//   · Lo ve SOLO Martín (usuario 1): son los bancos de Tomako y de Alfalca. Ver routes/comando.js.
//   · Se guarda una semana de pantallas y un mes de eventos.

const pool = require('../config/db');
const { uploadToR2, getFromR2, deleteFromR2 } = require('../config/r2');

const DIAS_CUADROS = 7;
const DIAS_EVENTOS = 30;

let listo = null;
function asegurar() {
  if (!listo) {
    listo = pool.query(`
      CREATE TABLE IF NOT EXISTS comando_corridas (
        id        TEXT PRIMARY KEY,
        agente    TEXT,
        sistema   TEXT,
        cuenta    TEXT,
        tarea     TEXT,
        nombre    TEXT,
        inicio    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        fin       TIMESTAMPTZ,
        estado    TEXT NOT NULL DEFAULT 'entrando',
        cuadros   INT NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS comando_corridas_inicio ON comando_corridas (inicio DESC);
      CREATE TABLE IF NOT EXISTS comando_eventos (
        id       BIGSERIAL PRIMARY KEY,
        clave    TEXT NOT NULL UNIQUE,
        fuente   TEXT NOT NULL,
        corrida  TEXT,
        at       TIMESTAMPTZ NOT NULL,
        tipo     TEXT NOT NULL,
        texto    TEXT NOT NULL DEFAULT '',
        extra    JSONB NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS comando_eventos_corrida ON comando_eventos (corrida, id);
      CREATE TABLE IF NOT EXISTS comando_cuadros (
        corrida  TEXT NOT NULL,
        n        INT NOT NULL,
        at       TIMESTAMPTZ NOT NULL,
        r2       TEXT,
        meta     JSONB NOT NULL DEFAULT '{}',
        PRIMARY KEY (corrida, n)
      );
      CREATE TABLE IF NOT EXISTS comando_notas (
        id         SERIAL PRIMARY KEY,
        corrida    TEXT,
        evento_id  BIGINT,
        texto      TEXT NOT NULL,
        buzon_id   INT,
        creado_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).catch(err => { listo = null; throw err; });
  }
  return listo;
}

// El último cuadro de cada corrida, en memoria: la vista en vivo no espera a R2.
const enMemoria = new Map();   // corrida -> { n, at, buf, meta }

const TIPOS = new Set(['martin', 'otro', 'jarvis', 'herramienta', 'resultado', 'piensa', 'aviso',
  'pide', 'entrando', 'adentro', 'no_entro', 'pantalla', 'va', 'clic', 'escribe', 'tecla', 'toca', 'completa',
  'lee', 'foto', 'baja', 'cerrada']);
const texto = (x, n) => String(x ?? '').slice(0, n);
const idOk = x => /^[a-f0-9]{4,32}$/.test(String(x || ''));

async function guardarEventos(eventos) {
  await asegurar();
  let nuevos = 0;
  for (const e of (Array.isArray(eventos) ? eventos : []).slice(0, 500)) {
    if (!e || !TIPOS.has(e.tipo) || !e.clave) continue;
    const at = isNaN(Date.parse(e.at)) ? new Date() : new Date(e.at);
    const corrida = idOk(e.corrida) ? e.corrida : null;
    const extra = e.extra && typeof e.extra === 'object' ? e.extra : {};
    const r = await pool.query(`
      INSERT INTO comando_eventos (clave, fuente, corrida, at, tipo, texto, extra)
      VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (clave) DO NOTHING`,
      [texto(e.clave, 200), e.fuente === 'pato' ? 'pato' : 'jarvis', corrida, at, e.tipo, texto(e.texto, 4000),
       JSON.stringify(extra).length < 20000 ? extra : {}]);
    if (!r.rowCount || !corrida) continue;
    nuevos++;
    if (e.tipo === 'pide') {
      await pool.query(`
        INSERT INTO comando_corridas (id, agente, sistema, cuenta, tarea, nombre, inicio)
        VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING`,
        [corrida, texto(extra.agente, 40), texto(extra.sistema, 40), texto(extra.cuenta, 40), texto(extra.tarea, 60),
         texto(extra.nombre, 120), at]);
    } else {
      // Una corrida de la que se perdió el "pide" (el relé arrancó a la mitad) igual aparece.
      await pool.query(`INSERT INTO comando_corridas (id, inicio) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [corrida, at]);
      if (e.tipo === 'adentro') await pool.query(`UPDATE comando_corridas SET estado = 'adentro' WHERE id = $1 AND fin IS NULL`, [corrida]);
      if (e.tipo === 'no_entro') await pool.query(`UPDATE comando_corridas SET estado = 'no_entro' WHERE id = $1`, [corrida]);
      if (e.tipo === 'cerrada') {
        await pool.query(`UPDATE comando_corridas SET fin = $2, estado = CASE WHEN estado = 'no_entro' THEN estado ELSE 'cerrada' END
                          WHERE id = $1`, [corrida, at]);
      }
    }
  }
  return nuevos;
}

async function guardarCuadro(corrida, buf, at, meta) {
  if (!idOk(corrida) || !buf?.length) return false;
  await asegurar();
  const fecha = isNaN(Date.parse(at)) ? new Date() : new Date(at);
  await pool.query(`INSERT INTO comando_corridas (id, inicio, estado) VALUES ($1, $2, 'adentro') ON CONFLICT (id) DO NOTHING`, [corrida, fecha]);
  const { rows } = await pool.query(`UPDATE comando_corridas SET cuadros = cuadros + 1 WHERE id = $1 RETURNING cuadros`, [corrida]);
  const n = rows[0].cuadros;
  enMemoria.set(corrida, { n, at: fecha, buf, meta });
  if (enMemoria.size > 20) enMemoria.delete(enMemoria.keys().next().value);
  let clave = `comando/${corrida}/${n}.jpg`;
  try { await uploadToR2(clave, buf, 'image/jpeg'); }
  catch (err) { console.warn('[comando] R2:', err.message); clave = null; }
  await pool.query(`INSERT INTO comando_cuadros (corrida, n, at, r2, meta) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [corrida, n, fecha, clave, meta || {}]);
  return n;
}

async function leerCuadro(corrida, n) {
  const m = enMemoria.get(corrida);
  if (m && m.n === n) return m.buf;
  await asegurar();
  const { rows } = await pool.query('SELECT r2 FROM comando_cuadros WHERE corrida = $1 AND n = $2', [corrida, n]);
  if (!rows[0]?.r2) return null;
  const obj = await getFromR2(rows[0].r2);
  return Buffer.from(await obj.Body.transformToByteArray());
}

const COLS_CORRIDA = `c.id, c.agente, c.sistema, c.cuenta, c.tarea, c.nombre, c.inicio, c.fin, c.estado, c.cuadros`;

// Lo que pide la página cada segundo: lo nuevo desde el último evento que tiene y la corrida en vivo.
async function vivo(desde) {
  await asegurar();
  const eventos = desde > 0
    ? (await pool.query('SELECT * FROM comando_eventos WHERE id > $1 ORDER BY id LIMIT 500', [desde])).rows
    : (await pool.query(`SELECT * FROM (SELECT * FROM comando_eventos WHERE fuente = 'jarvis' ORDER BY id DESC LIMIT 200) x ORDER BY id`)).rows;
  // Abierta: sin fin y de la última hora (si el relé se cortó, no queda "en vivo" para siempre).
  const { rows } = await pool.query(`
    SELECT ${COLS_CORRIDA} FROM comando_corridas c
    WHERE c.fin IS NULL AND c.estado IN ('entrando', 'adentro') AND c.inicio > NOW() - INTERVAL '65 minutes'
    ORDER BY c.inicio DESC LIMIT 1`);
  const activa = rows[0] || null;
  if (activa) {
    const m = enMemoria.get(activa.id);
    activa.ultimo = m ? { n: m.n, at: m.at, meta: m.meta } : null;
    if (!m && activa.cuadros) {
      const u = (await pool.query('SELECT n, at, meta FROM comando_cuadros WHERE corrida = $1 ORDER BY n DESC LIMIT 1', [activa.id])).rows[0];
      activa.ultimo = u || null;
    }
  }
  const ultimoId = eventos.length ? eventos[eventos.length - 1].id
    : Number((await pool.query('SELECT COALESCE(MAX(id), 0) AS m FROM comando_eventos')).rows[0].m);
  return { eventos, activa, ultimo_id: ultimoId, ahora: new Date() };
}

async function corridas(dia) {
  await asegurar();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(dia || '') ? dia : null;
  const { rows } = await pool.query(`
    SELECT ${COLS_CORRIDA} FROM comando_corridas c
    WHERE ${d ? `(c.inicio AT TIME ZONE 'America/Argentina/Mendoza')::date = $1` : `c.inicio > NOW() - INTERVAL '36 hours'`}
    ORDER BY c.inicio DESC LIMIT 300`, d ? [d] : []);
  return rows;
}

async function corrida(id) {
  if (!idOk(id)) return null;
  await asegurar();
  const c = (await pool.query(`SELECT ${COLS_CORRIDA} FROM comando_corridas c WHERE c.id = $1`, [id])).rows[0];
  if (!c) return null;
  const [eventos, cuadros, notas] = await Promise.all([
    pool.query(`SELECT * FROM comando_eventos WHERE corrida = $1 ORDER BY id`, [id]),
    pool.query(`SELECT n, at, meta FROM comando_cuadros WHERE corrida = $1 ORDER BY n`, [id]),
    pool.query(`SELECT id, evento_id, texto, creado_at FROM comando_notas WHERE corrida = $1 ORDER BY id`, [id]),
  ]);
  return { ...c, eventos: eventos.rows, cuadros: cuadros.rows, notas: notas.rows };
}

// Una corrección de Martín sobre un paso: le llega a Jarvis por el buzón de "Tu mañana" (el servidor lo revisa
// cada minuto) con la corrida y el paso, para que sepa de qué se habla.
const EMPRESA_DE = { fudo: 'alfalca', google: 'alfalca' };
async function nota(corridaId, eventoId, textoNota) {
  await asegurar();
  const t = String(textoNota || '').trim().slice(0, 2000);
  if (!t) throw new Error('Falta el texto');
  const c = idOk(corridaId) ? (await pool.query('SELECT * FROM comando_corridas WHERE id = $1', [corridaId])).rows[0] : null;
  const ev = eventoId ? (await pool.query('SELECT at, texto FROM comando_eventos WHERE id = $1', [eventoId])).rows[0] : null;
  const hora = d => new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Argentina/Mendoza' });
  const partes = ['Corrección de Martín desde el Centro de comando.'];
  if (c) partes.push(`Corrida ${c.id}: «${c.agente || '?'}» en ${c.nombre || c.sistema || '?'} (${c.tarea || '?'}), ${hora(c.inicio)}.`);
  if (ev) partes.push(`Paso de las ${hora(ev.at)}: «${ev.texto}».`);
  partes.push(`Martín dice: ${t}`);
  const manana = require('./manana');
  const buzonId = await manana.alBuzon(EMPRESA_DE[c?.sistema] || 'tomako', partes.join('\n'));
  const { rows } = await pool.query(`INSERT INTO comando_notas (corrida, evento_id, texto, buzon_id) VALUES ($1, $2, $3, $4) RETURNING id`,
    [c?.id || null, eventoId || null, t, buzonId]);
  return { id: rows[0].id, buzon_id: buzonId };
}

async function limpiar() {
  await asegurar();
  const { rows } = await pool.query(`SELECT corrida, n, r2 FROM comando_cuadros WHERE at < NOW() - ($1 || ' days')::interval LIMIT 5000`, [DIAS_CUADROS]);
  for (const r of rows) {
    if (r.r2) { try { await deleteFromR2(r.r2); } catch (err) { console.warn('[comando limpiar]', err.message); continue; } }
    await pool.query('DELETE FROM comando_cuadros WHERE corrida = $1 AND n = $2', [r.corrida, r.n]);
  }
  await pool.query(`DELETE FROM comando_eventos WHERE at < NOW() - ($1 || ' days')::interval`, [DIAS_EVENTOS]);
  await pool.query(`DELETE FROM comando_corridas WHERE inicio < NOW() - ($1 || ' days')::interval`, [DIAS_EVENTOS]);
  return rows.length;
}

module.exports = { guardarEventos, guardarCuadro, leerCuadro, vivo, corridas, corrida, nota, limpiar };
