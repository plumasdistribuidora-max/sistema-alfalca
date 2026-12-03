'use strict';

// "Tu mañana" (Martín, 3/12/2026): todo lo que hoy le llega suelto a la mañana, en una sola página
// (un artifact de claude.ai que lee esto por el conector "Jarvis", routes/conectorJarvis.js).
//
//   · Lo de Alfalca sale en vivo de la base: ventas por local, tareas de los encargados y tablero de dueños,
//     cada tarea con su charla.
//   · Lo que vive en el servidor de Jarvis (la Caja real de Tomako, las reseñas de Rita, los recordatorios)
//     lo sube ese servidor con su llave (MANANA_TOKEN) y queda acá guardado tal cual (manana_datos).
//   · Lo que Martín escribe en la página para Jarvis queda en un buzón (manana_buzon) que el servidor de
//     Jarvis revisa cada minuto.
// Tomako y Alfalca van siempre separados: la página los muestra en solapas distintas.

const pool = require('../config/db');

let listo = null;
function asegurar() {
  if (!listo) {
    listo = pool.query(`
      CREATE TABLE IF NOT EXISTS manana_datos (
        clave      TEXT PRIMARY KEY,
        datos      JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS manana_buzon (
        id          SERIAL PRIMARY KEY,
        empresa     TEXT NOT NULL CHECK (empresa IN ('tomako', 'alfalca', 'personal')),
        texto       TEXT NOT NULL,
        creado_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        tomado_at   TIMESTAMPTZ,
        respuesta   TEXT,
        hecho_at    TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS conector_clientes (
        client_id     TEXT PRIMARY KEY,
        nombre        TEXT,
        redirect_uris TEXT[] NOT NULL,
        creado_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS conector_codigos (
        huella         TEXT PRIMARY KEY,
        client_id      TEXT NOT NULL,
        usuario_id     INT NOT NULL,
        redirect_uri   TEXT NOT NULL,
        challenge      TEXT NOT NULL,
        vence_at       TIMESTAMPTZ NOT NULL,
        usado          BOOLEAN NOT NULL DEFAULT false
      );
      CREATE TABLE IF NOT EXISTS conector_tokens (
        huella      TEXT PRIMARY KEY,
        tipo        TEXT NOT NULL CHECK (tipo IN ('acceso', 'renovar')),
        client_id   TEXT NOT NULL,
        usuario_id  INT NOT NULL,
        vence_at    TIMESTAMPTZ NOT NULL,
        creado_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revocado    BOOLEAN NOT NULL DEFAULT false
      );
    `).catch(err => { listo = null; throw err; });
  }
  return listo;
}

const CLAVES = ['caja', 'rita', 'personal', 'carlos', 'banco', 'senzen'];

async function guardarDato(clave, datos) {
  await asegurar();
  await pool.query(`
    INSERT INTO manana_datos (clave, datos, updated_at) VALUES ($1, $2, NOW())
    ON CONFLICT (clave) DO UPDATE SET datos = EXCLUDED.datos, updated_at = NOW()
  `, [clave, JSON.stringify(datos)]);
}

const LOCAL_CORTO = { cafe_peatonal: 'Café', nuevedejulio: '9 de Julio', peatonal: 'Peatonal', amigorena: 'Amigorena', sheraton: 'Sheraton' };

async function resumen() {
  await asegurar();
  const hoy = (await pool.query(`SELECT (NOW() AT TIME ZONE 'America/Argentina/Mendoza')::date::text AS hoy`)).rows[0].hoy;
  const [ventas, tareas, duenos, datos, buzon] = await Promise.all([
    pool.query(`
      SELECT l.codigo AS local, t.fecha::text AS f, ROUND(SUM(t.total))::bigint AS t, COUNT(*)::int AS n
      FROM ventas_tickets t JOIN locales l ON l.id = t.local_id
      WHERE t.fecha BETWEEN $1::date - 61 AND $1::date - 1 AND t.estado = 'cerrada'
      GROUP BY 1, 2 ORDER BY 2, 1
    `, [hoy]),
    pool.query(`
      SELECT t.id, t.tipo, t.estado, t.titulo, t.detalle, t.accion, t.plazo::text AS plazo, t.prioridad, l.codigo AS local,
        (SELECT json_agg(json_build_object('tipo', e.tipo, 'quien', COALESCE(u.nombre, 'sistema'), 'yo', e.usuario_id = 1,
                 'cuando', to_char(e.created_at AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI'), 'texto', e.texto) ORDER BY e.id)
         FROM tarea_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.tarea_id = t.id) AS eventos
      FROM tareas t LEFT JOIN locales l ON l.id = t.local_id
      WHERE t.estado <> 'terminada' ORDER BY t.id
    `),
    pool.query(`
      SELECT t.id, t.estado, t.titulo, t.detalle, t.negocio, t.plazo::text AS plazo, t.prioridad, t.responsable_id,
             r.nombre AS responsable, c.nombre AS creada_por, l.codigo AS local,
        (SELECT json_agg(json_build_object('tipo', e.tipo, 'quien', COALESCE(u.nombre, 'sistema'), 'yo', e.usuario_id = 1,
                 'cuando', to_char(e.created_at AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI'), 'texto', e.texto) ORDER BY e.id)
         FROM tarea_duenos_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.tarea_id = t.id) AS eventos
      FROM tareas_duenos t LEFT JOIN usuarios r ON r.id = t.responsable_id LEFT JOIN usuarios c ON c.id = t.creada_por
      LEFT JOIN locales l ON l.id = t.local_id
      WHERE t.estado <> 'terminada' ORDER BY t.id
    `),
    pool.query(`SELECT clave, datos, to_char(updated_at AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI') AS cuando FROM manana_datos`),
    pool.query(`
      SELECT id, empresa, texto, respuesta, to_char(creado_at AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI') AS cuando,
             (hecho_at IS NOT NULL) AS hecho
      FROM manana_buzon WHERE creado_at > NOW() - INTERVAL '2 days' ORDER BY id DESC LIMIT 20
    `),
  ]);
  const extra = {};
  for (const d of datos.rows) extra[d.clave] = { ...d.datos, _cuando: d.cuando };
  return {
    hoy,
    armado: (await pool.query(`SELECT to_char(NOW() AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI') AS a`)).rows[0].a,
    ventas: ventas.rows.map(v => ({ l: LOCAL_CORTO[v.local] || v.local, f: v.f, t: Number(v.t), n: v.n })),
    tareas: tareas.rows,
    duenos: duenos.rows.map(t => ({ ...t, mia: t.responsable_id === 1 })),
    ...extra,
    buzon: buzon.rows,
  };
}

async function alBuzon(empresa, texto) {
  await asegurar();
  const { rows } = await pool.query('INSERT INTO manana_buzon (empresa, texto) VALUES ($1, $2) RETURNING id', [empresa, texto]);
  return rows[0].id;
}

// El servidor de Jarvis toma lo pendiente (y lo marca tomado, así no lo entrega dos veces).
async function tomarBuzon() {
  await asegurar();
  const { rows } = await pool.query(`
    UPDATE manana_buzon SET tomado_at = NOW()
    WHERE id IN (SELECT id FROM manana_buzon WHERE tomado_at IS NULL ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED)
    RETURNING id, empresa, texto, to_char(creado_at AT TIME ZONE 'America/Argentina/Mendoza', 'DD/MM HH24:MI') AS cuando
  `);
  return rows;
}

async function responderBuzon(id, respuesta) {
  await asegurar();
  await pool.query('UPDATE manana_buzon SET respuesta = $2, hecho_at = NOW() WHERE id = $1', [id, String(respuesta || '').slice(0, 2000)]);
}

module.exports = { asegurar, CLAVES, guardarDato, resumen, alBuzon, tomarBuzon, responderBuzon };
