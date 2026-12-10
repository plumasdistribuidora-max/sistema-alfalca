'use strict';

// Centro de comando (ver services/comando.js). Dos puertas:
//   /api/comando/ingesta/*   el relé del servidor de Jarvis, con COMANDO_TOKEN (sin la variable queda cerrada)
//   /api/comando/*           la página: SOLO Martín (usuario 1). Los otros dueños tampoco: son los bancos de Tomako.

const crypto = require('crypto');
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const comando = require('../services/comando');

const router = express.Router();
const huella = s => crypto.createHash('sha256').update(String(s)).digest();

function soloRele(req, res, next) {
  const esperado = process.env.COMANDO_TOKEN;
  if (!esperado || esperado.length < 32) return res.status(503).json({ ok: false, error: 'La puerta del Centro de comando está cerrada' });
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m || !crypto.timingSafeEqual(huella(m[1]), huella(esperado))) {
    console.warn('[comando] intento sin la llave correcta desde', req.ip);
    return res.status(401).json({ ok: false, error: 'No autorizado' });
  }
  next();
}

function soloMartin(req, res, next) {
  if (Number(req.user?.id) !== 1) return res.status(403).json({ ok: false, error: 'El Centro de comando es solo de Martín' });
  next();
}

// ── el relé ──
// El JSON general del sistema corta en 100 kB: los eventos llegan de a 200 y alcanza.
router.post('/ingesta/eventos', soloRele, async (req, res) => {
  try { res.json({ ok: true, nuevos: await comando.guardarEventos(req.body?.eventos) }); }
  catch (err) { console.error('[comando/eventos]', err); res.status(500).json({ ok: false, error: 'No pude guardar' }); }
});

router.post('/ingesta/cuadro', soloRele, express.raw({ type: 'image/jpeg', limit: '3mb' }), async (req, res) => {
  try {
    let meta = {};
    try { meta = JSON.parse(req.get('x-meta') || '{}'); } catch { /* sin medidas */ }
    const n = await comando.guardarCuadro(req.get('x-corrida'), req.body, req.get('x-at'), meta);
    res.json({ ok: !!n, n });
  } catch (err) { console.error('[comando/cuadro]', err); res.status(500).json({ ok: false, error: 'No pude guardar' }); }
});

// La charla y los circuitos (v2): el relé busca lo que Martín escribió; las herramientas de Jarvis leen las corridas
// y guardan circuitos.
const resp = fn => async (req, res) => {
  try { res.json({ ok: true, ...(await fn(req)) }); }
  catch (err) { console.error('[comando]', req.path, err.message); res.status(400).json({ ok: false, error: err.message }); }
};
router.get('/ingesta/mensajes', soloRele, resp(async () => ({ mensajes: await comando.paraJarvis() })));
router.post('/ingesta/mensajes/entregados', soloRele, resp(async req => ({ marcados: await comando.entregados(req.body?.ids) })));
router.get('/ingesta/corridas', soloRele, resp(async req => ({ corridas: await comando.corridasRecientes(req.query) })));
router.get('/ingesta/corridas/:id/pasos', soloRele, resp(async req => {
  const r = await comando.pasosCrudos(req.params.id);
  if (!r) throw new Error('No existe esa corrida');
  return r;
}));
router.post('/ingesta/circuito', soloRele, resp(async req => ({ circuito: await comando.guardarCircuito(req.body || {}) })));
router.post('/ingesta/circuito/:id/estado', soloRele, resp(async req => ({ circuito: await comando.circuitoEstado(req.params.id, req.body?.estado) })));

// ── la página ──
router.use(requireAuth, soloMartin);

router.get('/vivo', async (req, res) => {
  try { res.json({ ok: true, ...(await comando.vivo(Number(req.query.desde) || 0)) }); }
  catch (err) { console.error('[comando/vivo]', err); res.status(500).json({ ok: false, error: 'No pude leer' }); }
});

router.get('/corridas', async (req, res) => {
  try { res.json({ ok: true, corridas: await comando.corridas(req.query.dia) }); }
  catch (err) { console.error('[comando/corridas]', err); res.status(500).json({ ok: false, error: 'No pude leer' }); }
});

router.get('/corridas/:id', async (req, res) => {
  try {
    const c = await comando.corrida(req.params.id);
    if (!c) return res.status(404).json({ ok: false, error: 'No existe' });
    res.json({ ok: true, corrida: c });
  } catch (err) { console.error('[comando/corrida]', err); res.status(500).json({ ok: false, error: 'No pude leer' }); }
});

router.get('/cuadro/:corrida/:n(\\d+)', async (req, res) => {
  try {
    const buf = await comando.leerCuadro(req.params.corrida, Number(req.params.n));
    if (!buf) return res.status(404).end();
    res.set('Content-Type', 'image/jpeg').set('Cache-Control', 'private, max-age=86400').send(buf);
  } catch (err) { console.error('[comando/cuadro]', err.message); res.status(404).end(); }
});

router.post('/mensaje', resp(async req => comando.mensajeDeMartin(req.body?.texto)));

router.get('/circuitos/:id(\\d+)', async (req, res) => {
  try {
    const c = await comando.circuito(req.params.id);
    if (!c) return res.status(404).json({ ok: false, error: 'No existe' });
    res.json({ ok: true, circuito: c });
  } catch (err) { console.error('[comando/circuito]', err); res.status(500).json({ ok: false, error: 'No pude leer' }); }
});

router.post('/nota', async (req, res) => {
  try {
    const r = await comando.nota(req.body?.corrida, Number(req.body?.evento_id) || null, req.body?.texto);
    res.json({ ok: true, ...r });
  } catch (err) { console.error('[comando/nota]', err); res.status(400).json({ ok: false, error: err.message }); }
});

module.exports = router;
