'use strict';

// La puerta de Jarvis (el asistente de Martín que vive en su PC online, por Telegram).
// Solo lee: usa la misma consulta que Claudia (transacción READ ONLY con el rol
// asistente_lectura, timeout y tope de filas), así que no puede cambiar ni borrar nada.
// No usa la sesión del sistema: entra con JARVIS_TOKEN (variable de Railway del backend), que tiene
// solamente la PC de Jarvis. Sin la variable, la puerta queda cerrada.

const crypto = require('crypto');
const express = require('express');
const asistente = require('../services/asistente');

const router = express.Router();

const huella = s => crypto.createHash('sha256').update(String(s)).digest();

function soloJarvis(req, res, next) {
  const esperado = process.env.JARVIS_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ error: 'La puerta de Jarvis está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[jarvis] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ error: 'No autorizado' });
  }
  next();
}

router.use(soloJarvis);

// Qué hay en la base y cómo leerla (lo mismo que sabe Claudia).
router.get('/guia', async (req, res) => {
  try {
    res.json({ sistema: 'Alfalca (sistema-alfalca)', guia: asistente.guia(), tablas: await asistente.esquema() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/consulta', express.json({ limit: '50kb' }), async (req, res) => {
  const sql = String(req.body?.sql || '');
  const t0 = Date.now();
  try {
    const r = await asistente.consultar(sql);
    console.log(`[jarvis] consulta ${r.error ? 'con error' : `${r.filas} filas`} en ${Date.now() - t0} ms: ${sql.replace(/\s+/g, ' ').slice(0, 200)}`);
    res.status(r.error ? 400 : 200).json(r);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
