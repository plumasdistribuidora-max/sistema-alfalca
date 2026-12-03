'use strict';

// La puerta de Walter (el especialista en Alfalca que trabaja para Jarvis, en el servidor de
// Martín). Por acá escribe en las tareas EN NOMBRE DE MARTÍN lo que Martín le dicta por Telegram:
// comentar, aprobar, devolver o rechazar, y responder gastos. Jarvis le muestra a Martín el texto
// exacto y espera su "dale" antes de llamar (regla de Jarvis); acá además solo pasan estas
// acciones, de a una, sin archivos.
//
// Entra con WALTER_TOKEN (variable de Railway, distinta de JARVIS_TOKEN, que sigue siendo solo
// lectura). Sin la variable, la puerta queda cerrada. Usa las mismas rutas que la pantalla, así
// las reglas, el seguimiento y los avisos al celular son exactamente los de siempre.

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');

const router = express.Router();

const MARTIN_ID = 1;
const huella = s => crypto.createHash('sha256').update(String(s)).digest();

function soloWalter(req, res, next) {
  const esperado = process.env.WALTER_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ ok: false, error: 'La puerta de Walter está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[walter] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }
  next();
}

// Lo único que puede hacer. Todo POST con JSON; nada de leer por acá (lee con la puerta de Jarvis).
const PERMITIDO = [
  /^\/tareas\/\d+\/comentar$/,             // tablero del Gordo: comentario
  /^\/tareas\/\d+\/responder$/,            // aprobar | pedir | rechazar
  /^\/tareas\/\d+\/pedir-foto$/,           // pedirle una foto o PDF al Gordo
  /^\/tareas\/gastos\/\d+\/responder$/,    // aprobar | otro | rechazar un gasto
  /^\/tareas-duenos\/\d+\/accion$/,        // tareas de dueños: comentar, tomar, pedir_cierre, cerrar, devolver
];

function soloLoPermitido(req, res, next) {
  const ruta = req.originalUrl.replace(/^\/api\/walter/, '').split('?')[0];
  if (req.method !== 'POST' || !PERMITIDO.some(r => r.test(ruta))) {
    return res.status(403).json({ ok: false, error: 'Walter no puede hacer eso' });
  }
  if (!req.is('application/json')) return res.status(415).json({ ok: false, error: 'Solo JSON, sin archivos' });
  next();
}

// Arma la sesión de Martín (la misma que le da el login) por 5 minutos, solo para este pedido.
async function comoMartin(req, res, next) {
  try {
    const { rows } = await pool.query(`
      SELECT u.id, u.email, u.nombre, u.rol, u.locales_permitidos, u.empleado_id, e.area AS empleado_area
      FROM usuarios u LEFT JOIN empleados e ON e.id = u.empleado_id
      WHERE u.id = $1 AND u.activo AND u.rol = 'admin'
    `, [MARTIN_ID]);
    if (!rows.length) return res.status(503).json({ ok: false, error: 'No encuentro el usuario de Martín' });
    const u = rows[0];
    req.user = {
      id: u.id, email: u.email, nombre: u.nombre, rol: u.rol,
      locales_permitidos: u.locales_permitidos, empleado_id: u.empleado_id, area: u.empleado_area,
    };
    req.headers.authorization = 'Bearer ' + jwt.sign(req.user, process.env.JWT_SECRET, { expiresIn: '5m' });
    const ruta = req.originalUrl.replace(/^\/api\/walter/, '');
    console.log(`[walter] como Martín: POST ${ruta} ${JSON.stringify(req.body || {}).slice(0, 300)}`);
    next();
  } catch (err) {
    console.error('[walter]', err);
    res.status(500).json({ ok: false, error: 'No pude armar la sesión de Martín' });
  }
}

router.use(soloWalter, soloLoPermitido, comoMartin);
router.use('/tareas', require('./tareas'));
router.use('/tareas-duenos', require('./tareasDuenos'));

module.exports = router;
