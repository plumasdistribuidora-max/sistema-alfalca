'use strict';

// La puerta del servidor de Jarvis para "Tu mañana" (ver services/manana.js). Entra con MANANA_TOKEN (variable de
// Railway); sin la variable queda cerrada. Hace solo tres cosas:
//   POST /api/manana/datos/:clave      sube lo que vive en ese servidor (caja, rita, personal, carlos, banco, senzen)
//   POST /api/manana/buzon/tomar       se lleva lo que Martín le escribió a Jarvis en la página
//   POST /api/manana/buzon/:id/hecho   anota qué contestó Jarvis (la página lo muestra)

const crypto = require('crypto');
const express = require('express');
const manana = require('../services/manana');

const router = express.Router();
const huella = s => crypto.createHash('sha256').update(String(s)).digest();

router.use((req, res, next) => {
  const esperado = process.env.MANANA_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ ok: false, error: 'La puerta de la mañana está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[manana] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }
  next();
});

router.post('/datos/:clave', express.json({ limit: '2mb' }), async (req, res) => {
  try {
    if (!manana.CLAVES.includes(req.params.clave)) return res.status(400).json({ ok: false, error: 'Clave desconocida' });
    if (!req.body || typeof req.body !== 'object') return res.status(400).json({ ok: false, error: 'Solo JSON' });
    await manana.guardarDato(req.params.clave, req.body);
    res.json({ ok: true });
  } catch (err) {
    console.error('[manana/datos]', err);
    res.status(500).json({ ok: false, error: 'No pude guardar' });
  }
});

router.post('/buzon/tomar', async (req, res) => {
  try { res.json({ ok: true, mensajes: await manana.tomarBuzon() }); }
  catch (err) { console.error('[manana/buzon]', err); res.status(500).json({ ok: false, error: 'No pude leer el buzón' }); }
});

router.post('/buzon/:id(\\d+)/hecho', express.json({ limit: '20kb' }), async (req, res) => {
  try { await manana.responderBuzon(Number(req.params.id), req.body?.respuesta); res.json({ ok: true }); }
  catch (err) { console.error('[manana/buzon hecho]', err); res.status(500).json({ ok: false, error: 'No pude anotar' }); }
});

module.exports = router;
