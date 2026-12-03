'use strict';

// La puerta de Rita (el bot de reseñas de Google del Café y de 9 de Julio, en el servidor de Jarvis).
// Hace UNA sola cosa: cuando entra una reseña de 1 a 3 estrellas, le carga un encargo al encargado
// del local con lo que dijo el cliente, para que revise qué pasó (Martín, 3/12/2026). Pasa por la
// misma ruta que la pantalla (POST /tareas/nueva, como Martín), así el tablero, los relojes y los
// avisos al celular son los de siempre. No lee ni cambia nada más.
//
// Entra con RITA_TOKEN (variable de Railway). Sin la variable, la puerta queda cerrada.

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');

const router = express.Router();

const MARTIN_ID = 1;
const huella = s => crypto.createHash('sha256').update(String(s)).digest();

function soloRita(req, res, next) {
  const esperado = process.env.RITA_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ ok: false, error: 'La puerta de Rita está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[rita] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }
  next();
}

const LOCALES = ['cafe_peatonal', 'nuevedejulio'];
const corto = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// POST /api/rita/tarea { local: cafe_peatonal | nuevedejulio, autor, estrellas (1-3), texto, hace }
// Arma el encargo y lo pasa a /tareas/nueva con la sesión de Martín (5 minutos, solo este pedido).
router.post('/tarea', soloRita, async (req, res, next) => {
  try {
    if (!req.is('application/json')) return res.status(415).json({ ok: false, error: 'Solo JSON' });
    const { local, autor, texto, hace } = req.body || {};
    const estrellas = Number(req.body?.estrellas);
    if (!LOCALES.includes(local)) return res.status(400).json({ ok: false, error: 'Local desconocido' });
    if (!(estrellas >= 1 && estrellas <= 3)) return res.status(400).json({ ok: false, error: 'Solo reseñas de 1 a 3 estrellas' });

    const l = (await pool.query('SELECT id FROM locales WHERE codigo = $1', [local])).rows[0];
    const u = (await pool.query(`
      SELECT u.id, u.email, u.nombre, u.rol, u.locales_permitidos, u.empleado_id, e.area AS empleado_area
      FROM usuarios u LEFT JOIN empleados e ON e.id = u.empleado_id
      WHERE u.id = $1 AND u.activo AND u.rol = 'admin'
    `, [MARTIN_ID])).rows[0];
    if (!l || !u) return res.status(503).json({ ok: false, error: 'No encuentro el local o el usuario de Martín' });

    const quien = corto(autor, 60) || 'Un cliente';
    const dijo = corto(texto, 700);
    req.body = {
      titulo: `Reseña de ${estrellas}★ en Google: ${quien}`,
      texto: `${dijo ? `«${dijo}»` : 'Dejó solo las estrellas, sin comentario.'}${hace ? ` (${corto(hace, 30).toLowerCase()})` : ''}\n`
        + 'Revisá qué pasó y contá qué vas a hacer para que no se repita. La respuesta en Google la manda Martín. — Rita (reseñas de Google)',
      local_id: l.id,
      prioridad: estrellas <= 2 ? 'alta' : 'media',
    };
    req.user = {
      id: u.id, email: u.email, nombre: u.nombre, rol: u.rol,
      locales_permitidos: u.locales_permitidos, empleado_id: u.empleado_id, area: u.empleado_area,
    };
    req.headers.authorization = 'Bearer ' + jwt.sign(req.user, process.env.JWT_SECRET, { expiresIn: '5m' });
    req.url = '/nueva';
    console.log(`[rita] encargo por reseña de ${estrellas}★ en ${local}: ${quien}`);
    next();
  } catch (err) {
    console.error('[rita]', err);
    res.status(500).json({ ok: false, error: 'No pude armar el encargo' });
  }
}, require('./tareas'));

module.exports = router;
