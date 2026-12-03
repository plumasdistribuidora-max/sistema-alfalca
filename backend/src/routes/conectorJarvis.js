'use strict';

// El conector "Jarvis" de claude.ai (Martín, 3/12/2026). Es lo que deja que la página "Tu mañana" (un artifact)
// lea el resumen de la mañana y le mande cosas a Jarvis, con la sesión de claude.ai de Martín.
//
//   · Ingreso: OAuth 2.1 con PKCE, como pide claude.ai para un conector propio. El que entra es SOLO Martín
//     (usuario 1), con su mail y su clave del sistema, en una pantalla de acá. claude.ai nunca ve la clave:
//     recibe un permiso que vence en una hora y se renueva solo por 60 días. Solo se aceptan las direcciones
//     de vuelta de claude.ai / claude.com.
//   · MCP (JSON-RPC por POST /mcp) con tres herramientas:
//       manana_resumen   lee todo (solo lectura)
//       manana_tarea     responder, aprobar o devolver una tarea (de los encargados o del tablero de dueños)
//                        como Martín, por las MISMAS rutas que la pantalla (así los avisos y reglas son los de siempre)
//       manana_jarvis    deja un mensaje para Jarvis en el buzón (Tomako, Alfalca o Personal)
//   Lo de Tomako (banco) es de Martín solo: por eso no entra ningún otro usuario, ni otros dueños.

const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const manana = require('../services/manana');

const router = express.Router();
const MARTIN_ID = 1;
const ACCESO_SEG = 60 * 60, RENOVAR_DIAS = 60;
const VUELTAS_OK = /^https:\/\/(claude\.ai|claude\.com)\/api\/mcp\/auth_callback$/;

const huella = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const azar = () => crypto.randomBytes(32).toString('base64url');
const base = req => process.env.PUBLIC_URL || `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ── Descubrimiento ────────────────────────────────────────────────────────────
router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], (req, res) => {
  res.json({ resource: base(req) + '/mcp', authorization_servers: [base(req)], bearer_methods_supported: ['header'], resource_name: 'Jarvis · Tu mañana' });
});
router.get('/.well-known/oauth-authorization-server', (req, res) => {
  const b = base(req);
  res.json({
    issuer: b, authorization_endpoint: b + '/oauth/authorize', token_endpoint: b + '/oauth/token', registration_endpoint: b + '/oauth/register',
    response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['manana'],
  });
});

// ── Registro del cliente (claude.ai se registra solo) ─────────────────────────
router.post('/oauth/register', express.json({ limit: '20kb' }), async (req, res) => {
  try {
    await manana.asegurar();
    const uris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris.map(String) : [];
    if (!uris.length || !uris.every(u => VUELTAS_OK.test(u))) {
      console.warn('[conector] registro rechazado:', uris.join(' '));
      return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'Solo claude.ai' });
    }
    const id = 'c_' + crypto.randomBytes(12).toString('hex');
    await pool.query('INSERT INTO conector_clientes (client_id, nombre, redirect_uris) VALUES ($1, $2, $3)', [id, String(req.body.client_name || '').slice(0, 100), uris]);
    res.status(201).json({ client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: uris,
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  } catch (err) {
    console.error('[conector/register]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── Pantalla de ingreso ───────────────────────────────────────────────────────
function pantalla(res, p, error) {
  const ocultos = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource']
    .map(k => `<input type="hidden" name="${k}" value="${esc(p[k])}">`).join('');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://claude.ai https://claude.com");
  res.send(`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Conectar Jarvis</title><style>body{margin:0;background:#55585c;font:16px -apple-system,Segoe UI,Roboto,sans-serif;display:grid;place-items:center;min-height:100vh}
form{background:#fff;border-radius:16px;padding:26px;width:min(360px,90vw);box-shadow:0 10px 30px rgba(0,0,0,.2)}h1{font-size:20px;margin:0 0 6px}p{color:#6b6e72;font-size:14px;margin:0 0 16px}
label{display:block;font-size:13px;color:#6b6e72;margin:10px 0 4px}input[type=email],input[type=password]{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #d9d6d0;border-radius:10px}
button{margin-top:18px;width:100%;font:inherit;font-weight:600;padding:11px;border:0;border-radius:10px;background:#55585c;color:#fff}.e{background:#fbe5e1;color:#a2321f;border-radius:8px;padding:8px 10px;font-size:14px;margin-bottom:8px}</style></head>
<body><form method="post" action="/oauth/authorize">${ocultos}<h1>Conectar Jarvis</h1><p>Claude va a poder leer tu resumen de la mañana y mandarle mensajes a Jarvis. Entrá con tu usuario del sistema Alfalca.</p>
${error ? `<div class="e">${esc(error)}</div>` : ''}<label>Mail</label><input type="email" name="email" autocomplete="username" required>
<label>Clave</label><input type="password" name="password" autocomplete="current-password" required><button>Conectar</button></form></body></html>`);
}

async function validarPedido(p) {
  if (p.response_type && p.response_type !== 'code') return 'Pedido inválido';
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return 'Falta PKCE';
  const c = (await pool.query('SELECT redirect_uris FROM conector_clientes WHERE client_id = $1', [p.client_id || ''])).rows[0];
  if (!c || !c.redirect_uris.includes(p.redirect_uri) || !VUELTAS_OK.test(p.redirect_uri)) return 'Cliente desconocido';
  return null;
}

router.get('/oauth/authorize', async (req, res) => {
  try {
    await manana.asegurar();
    const e = await validarPedido(req.query);
    if (e) return res.status(400).send(esc(e));
    pantalla(res, req.query);
  } catch (err) {
    console.error('[conector/authorize]', err);
    res.status(500).send('Error');
  }
});

const intentos = new Map();   // ip → [tiempos]: hasta 5 claves mal en 15 minutos
router.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res) => {
  try {
    const p = req.body || {};
    const e = await validarPedido(p);
    if (e) return res.status(400).send(esc(e));
    const ip = req.ip, ahora = Date.now(), lista = (intentos.get(ip) || []).filter(t => ahora - t < 15 * 60e3);
    if (lista.length >= 5) return pantalla(res, p, 'Demasiados intentos. Probá en 15 minutos.');
    const u = (await pool.query(`SELECT id, password_hash FROM usuarios WHERE email = $1 AND activo AND rol = 'admin'`,
      [String(p.email || '').toLowerCase().trim()])).rows[0];
    const ok = u && await bcrypt.compare(String(p.password || ''), u.password_hash);
    if (!ok || u.id !== MARTIN_ID) {
      lista.push(ahora); intentos.set(ip, lista);
      console.warn('[conector] ingreso rechazado desde', ip);
      return pantalla(res, p, ok ? 'Este conector es solo para Martín.' : 'Mail o clave incorrectos.');
    }
    intentos.delete(ip);
    const code = azar();
    await pool.query(`INSERT INTO conector_codigos (huella, client_id, usuario_id, redirect_uri, challenge, vence_at)
                      VALUES ($1, $2, $3, $4, $5, NOW() + INTERVAL '5 minutes')`, [huella(code), p.client_id, u.id, p.redirect_uri, p.code_challenge]);
    console.log('[conector] Martín conectó a claude.ai');
    const url = new URL(p.redirect_uri);
    url.searchParams.set('code', code);
    if (p.state) url.searchParams.set('state', p.state);
    res.redirect(302, url.toString());
  } catch (err) {
    console.error('[conector/authorize post]', err);
    res.status(500).send('Error');
  }
});

// ── Tokens ────────────────────────────────────────────────────────────────────
async function emitir(clientId, usuarioId) {
  const acceso = azar(), renovar = azar();
  await pool.query(`INSERT INTO conector_tokens (huella, tipo, client_id, usuario_id, vence_at) VALUES
    ($1, 'acceso', $3, $4, NOW() + make_interval(secs => $5)), ($2, 'renovar', $3, $4, NOW() + make_interval(days => $6))`,
    [huella(acceso), huella(renovar), clientId, usuarioId, ACCESO_SEG, RENOVAR_DIAS]);
  return { access_token: acceso, token_type: 'Bearer', expires_in: ACCESO_SEG, refresh_token: renovar, scope: 'manana' };
}
router.post('/oauth/token', express.urlencoded({ extended: false, limit: '10kb' }), express.json({ limit: '10kb' }), async (req, res) => {
  const mal = (e, d) => res.status(400).json({ error: e, error_description: d });
  try {
    await manana.asegurar();
    res.setHeader('Cache-Control', 'no-store');
    const p = req.body || {};
    if (p.grant_type === 'authorization_code') {
      const c = (await pool.query(`UPDATE conector_codigos SET usado = true WHERE huella = $1 AND NOT usado AND vence_at > NOW() RETURNING *`, [huella(p.code || '')])).rows[0];
      if (!c || c.client_id !== p.client_id || c.redirect_uri !== p.redirect_uri) return mal('invalid_grant', 'Código inválido');
      const calc = crypto.createHash('sha256').update(String(p.code_verifier || '')).digest('base64url');
      if (calc !== c.challenge) return mal('invalid_grant', 'PKCE no coincide');
      return res.json(await emitir(c.client_id, c.usuario_id));
    }
    if (p.grant_type === 'refresh_token') {
      const t = (await pool.query(`UPDATE conector_tokens SET revocado = true WHERE huella = $1 AND tipo = 'renovar' AND NOT revocado AND vence_at > NOW() RETURNING *`, [huella(p.refresh_token || '')])).rows[0];
      if (!t || (p.client_id && p.client_id !== t.client_id)) return mal('invalid_grant', 'Vencido');
      return res.json(await emitir(t.client_id, t.usuario_id));
    }
    mal('unsupported_grant_type', '');
  } catch (err) {
    console.error('[conector/token]', err);
    res.status(500).json({ error: 'server_error' });
  }
});

// ── MCP ───────────────────────────────────────────────────────────────────────
async function quienEs(req) {
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (!m) return null;
  await manana.asegurar();
  const t = (await pool.query(`SELECT usuario_id FROM conector_tokens WHERE huella = $1 AND tipo = 'acceso' AND NOT revocado AND vence_at > NOW()`, [huella(m[1])])).rows[0];
  return t && t.usuario_id === MARTIN_ID ? t.usuario_id : null;
}

const HERRAMIENTAS = [
  { name: 'manana_resumen', title: 'Resumen de la mañana',
    description: 'Todo lo de la mañana de Martín: ventas por local, tareas de los encargados y del tablero de dueños con su charla, Caja real de Tomako, reseñas de Rita y recordatorios. Solo lectura.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'manana_tarea', title: 'Responder una tarea como Martín',
    description: 'Responde, aprueba o devuelve una tarea de Alfalca como Martín, igual que desde la pantalla del sistema.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['tablero', 'id', 'accion'], properties: {
      tablero: { type: 'string', enum: ['encargados', 'duenos'] }, id: { type: 'integer' },
      accion: { type: 'string', enum: ['responder', 'aprobar', 'devolver'] }, texto: { type: 'string', maxLength: 1000 } } } },
  { name: 'manana_jarvis', title: 'Mandarle algo a Jarvis',
    description: 'Deja un mensaje de Martín para Jarvis, de Tomako, Alfalca o Personal. Jarvis lo lee en menos de un minuto y contesta en el grupo de Telegram.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['empresa', 'texto'], properties: {
      empresa: { type: 'string', enum: ['tomako', 'alfalca', 'personal'] }, texto: { type: 'string', minLength: 1, maxLength: 2000 } } } },
];

// Las acciones pasan por las rutas de la pantalla con la sesión de Martín (5 minutos), como Walter.
async function comoMartin(ruta, cuerpo) {
  const u = (await pool.query(`SELECT u.id, u.email, u.nombre, u.rol, u.locales_permitidos, u.empleado_id, e.area AS empleado_area
    FROM usuarios u LEFT JOIN empleados e ON e.id = u.empleado_id WHERE u.id = $1 AND u.activo AND u.rol = 'admin'`, [MARTIN_ID])).rows[0];
  if (!u) throw new Error('No encuentro el usuario de Martín');
  const token = jwt.sign({ id: u.id, email: u.email, nombre: u.nombre, rol: u.rol, locales_permitidos: u.locales_permitidos,
    empleado_id: u.empleado_id, area: u.empleado_area }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const r = await fetch(`http://127.0.0.1:${process.env.PORT || 3001}/api${ruta}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(cuerpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.error || `El sistema respondió ${r.status}`);
  return j;
}

async function usar(nombre, a) {
  if (nombre === 'manana_resumen') return await manana.resumen();
  if (nombre === 'manana_jarvis') {
    const texto = String(a.texto || '').trim().slice(0, 2000);
    if (!['tomako', 'alfalca', 'personal'].includes(a.empresa) || !texto) throw new Error('Falta la empresa o el texto');
    const id = await manana.alBuzon(a.empresa, texto);
    console.log(`[conector] buzón #${id} (${a.empresa}): ${texto.slice(0, 120)}`);
    return { ok: true, id, mensaje: 'Jarvis lo lee en menos de un minuto y te contesta en el grupo.' };
  }
  if (nombre === 'manana_tarea') {
    const id = Number(a.id), texto = String(a.texto || '').trim().slice(0, 1000);
    if (!Number.isInteger(id) || id <= 0) throw new Error('Falta el número de tarea');
    if ((a.accion === 'responder' || a.accion === 'devolver') && texto.length < 2) throw new Error('Escribí qué querés decir');
    let ruta, cuerpo;
    if (a.tablero === 'encargados') {
      if (a.accion === 'responder') [ruta, cuerpo] = [`/tareas/${id}/comentar`, { texto }];
      else [ruta, cuerpo] = [`/tareas/${id}/responder`, { accion: a.accion === 'aprobar' ? 'aprobar' : 'pedir', texto }];
    } else if (a.tablero === 'duenos') {
      [ruta, cuerpo] = [`/tareas-duenos/${id}/accion`, { accion: { responder: 'comentar', aprobar: 'cerrar', devolver: 'devolver' }[a.accion], texto }];
    } else throw new Error('Tablero desconocido');
    if (!cuerpo.accion && ruta.endsWith('/accion')) throw new Error('Acción desconocida');
    console.log(`[conector] como Martín: ${ruta} ${texto.slice(0, 120)}`);
    await comoMartin(ruta, cuerpo);
    return { ok: true, mensaje: { responder: 'Listo, quedó tu respuesta en la tarea.', aprobar: 'Listo, la aprobaste.', devolver: 'Listo, la devolviste.' }[a.accion] };
  }
  throw new Error('No conozco esa herramienta');
}

router.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').end());
router.post('/mcp', express.json({ limit: '100kb' }), async (req, res) => {
  const usuario = await quienEs(req).catch(() => null);
  if (!usuario) {
    res.set('WWW-Authenticate', `Bearer resource_metadata="${base(req)}/.well-known/oauth-protected-resource"`);
    return res.status(401).json({ error: 'unauthorized' });
  }
  const atender = async m => {
    const r = x => ({ jsonrpc: '2.0', id: m.id, result: x }), e = (code, message) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } });
    if (m.id === undefined || m.id === null) return null;   // notificaciones: nada que contestar
    switch (m.method) {
      case 'initialize':
        return r({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'jarvis-manana', title: 'Jarvis · Tu mañana', version: '1.0.0' },
          instructions: 'Resumen de la mañana de Martín y buzón para Jarvis. Tomako y Alfalca son empresas distintas: no mezclarlas.' });
      case 'ping': return r({});
      case 'tools/list': return r({ tools: HERRAMIENTAS });
      case 'tools/call': {
        const nombre = m.params?.name, a = m.params?.arguments || {};
        if (!HERRAMIENTAS.some(h => h.name === nombre)) return e(-32602, 'Herramienta desconocida');
        try {
          const out = await usar(nombre, a);
          return r({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
        } catch (err) {
          return r({ content: [{ type: 'text', text: err.message }], isError: true });
        }
      }
      default: return e(-32601, 'Método desconocido');
    }
  };
  try {
    const cuerpo = req.body;
    if (Array.isArray(cuerpo)) {
      const out = (await Promise.all(cuerpo.map(atender))).filter(Boolean);
      return out.length ? res.json(out) : res.status(202).end();
    }
    const out = await atender(cuerpo || {});
    return out ? res.json(out) : res.status(202).end();
  } catch (err) {
    console.error('[conector/mcp]', err);
    res.status(500).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32603, message: 'Error interno' } });
  }
});

module.exports = router;
