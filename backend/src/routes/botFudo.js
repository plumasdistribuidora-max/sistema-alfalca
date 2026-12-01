'use strict';

// La puerta del bot de Fudo (corre en el servidor de Jarvis, todos los días a las 7).
// Hace UNA sola cosa: cargar el Excel de ventas de un local, igual que Entre Dos › Fudo
// (mismo import, mismo control al final). No lee ni cambia nada más: para mirar la base,
// el bot usa la puerta de Jarvis, que es solo lectura.
// Entra con FUDO_BOT_TOKEN (variable de Railway del backend). Sin la variable, queda cerrada.

const crypto = require('crypto');
const express = require('express');
const { importarVentas, upload } = require('./ventas');

const router = express.Router();

const huella = s => crypto.createHash('sha256').update(String(s)).digest();

function soloBotFudo(req, res, next) {
  const esperado = process.env.FUDO_BOT_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ ok: false, error: 'La puerta del bot de Fudo está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[bot-fudo] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }
  next();
}

router.use(soloBotFudo);

// POST /api/bot-fudo/import  (multipart: archivo + local_id)
// Nunca borra el local entero: el reset_local de la pantalla no pasa por acá.
router.post('/import', upload.single('archivo'), (req, res, next) => {
  req.query = {};
  req.body = req.body || {};
  req.user = { id: null, rol: 'admin', nombre: 'Bot de Fudo' };
  console.log(`[bot-fudo] import local ${req.body?.local_id}: ${req.file?.originalname} (${req.file?.size} bytes)`);
  next();
}, importarVentas);

module.exports = router;
