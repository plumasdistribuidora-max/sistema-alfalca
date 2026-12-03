'use strict';

// La conversación de una tarea armada como una página sola (HTML con las fotos adentro), para
// que Walter le saque una captura y se la mande a Martín por Telegram. Se ve como la ficha:
// los dueños en amarillo, el encargado en gris, lo del sistema al medio, Martín a la derecha.
// Solo lee.

const pool = require('../config/db');
const { getFromR2 } = require('../config/r2');
const T = require('../utils/tareas');

const MARTIN_ID = 1;
const MAX_FOTO = 6 * 1024 * 1024;   // más grande que esto no se mete en la captura
const NEGOCIOS = { entre_dos: 'Entre Dos', kankay: 'Kankay', senzen: 'Senzen', general: 'General' };
const ESTADOS = { nueva: 'Sin empezar', en_curso: 'En proceso', por_aprobar: 'Esperando cierre', terminada: 'Cerrada' };

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const corto = n => String(n || '').replace(/\s*\(.*\)\s*$/, '');
const money = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const pesos = v => (v == null ? '' : `$ ${money.format(Math.round(Number(v)))}`);
const ddmm = f => (f ? String(f).slice(0, 10).split('-').reverse().slice(0, 2).join('/') : '');
const cuando = d => new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Mendoza', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
}).format(new Date(d)).replace(',', '');

// La marca chica de qué cambió con cada mensaje (igual que la ficha de la pantalla).
function marcaGordo(e) {
  const d = e.datos || {};
  return {
    creada: 'La levantó el sistema', encargo: 'Cargó la tarea', sistema: '',
    tomada: `La tomó${d.plazo ? ` · para el ${ddmm(d.plazo)}` : ''}`,
    plazo: `Cambió la fecha${d.antes ? `: ${ddmm(d.antes)} → ${ddmm(d.despues)}` : ''}`,
    gasto: `Gasto ${pesos(d.monto)}${d.rol ? ` · ${d.rol}` : ''}`,
    comprobante: 'Subió el comprobante', gasto_aprobado: 'Aprobó el gasto', gasto_rechazado: 'Gasto no aprobado',
    pidio_cierre: d.descarte ? 'Pide descartarla' : `Pidió el cierre${d.monto ? ` · ${pesos(d.monto)}` : ''}`,
    aprobada: 'Aprobada', pidio_mas: 'Pide más', rechazada: 'No la aprobó', pidio_foto: 'Pide una foto o PDF',
    clasificada: 'Prioridad o área', avance: '', comentario: '',
  }[e.tipo] ?? '';
}

function marcaDuenos(e) {
  const d = e.datos || {};
  return {
    creada: 'Cargó la tarea', comentario: '', pidio_cierre: 'Terminó y pide el cierre', cerrada: 'Cerró la tarea',
    devuelta: 'La devolvió a En proceso', cambio: 'Cambió los datos de la tarea',
    fecha: d.despues ? `Cambió la fecha${d.antes ? ` del ${ddmm(d.antes)}` : ''} al ${ddmm(d.despues)}` : 'Sacó la fecha',
    mov: d.a === 'en_curso' ? `La tomó${d.plazo ? `, para el ${ddmm(d.plazo)}` : ''}` : 'La volvió a Sin empezar',
  }[e.tipo] ?? '';
}

async function fotoEnLinea(a) {
  if (!/^image\//.test(a.mime || '') || (a.tamano && a.tamano > MAX_FOTO)) return null;
  try {
    const obj = await getFromR2(a.r2_key);
    const chunks = [];
    for await (const c of obj.Body) chunks.push(c);
    return `data:${a.mime};base64,${Buffer.concat(chunks).toString('base64')}`;
  } catch (err) {
    console.warn('[conversacion] no pude bajar', a.r2_key, err.message);
    return null;
  }
}

// tablero: 'gordo' | 'duenos'. Devuelve { html, adjuntos } o null si no existe.
async function armar(tablero, id) {
  const gordo = tablero === 'gordo';
  let t;
  if (gordo) {
    t = (await pool.query(`
      SELECT t.id, t.titulo, t.tipo, t.estado, t.plazo::text AS plazo, t.created_at, l.nombre AS lugar, ut.nombre AS quien
      FROM tareas t LEFT JOIN locales l ON l.id = t.local_id LEFT JOIN usuarios ut ON ut.id = t.tomada_por WHERE t.id = $1`, [id])).rows[0];
  } else {
    t = (await pool.query(`
      SELECT t.id, t.titulo, t.detalle, t.negocio, t.estado, t.plazo::text AS plazo, t.created_at, l.nombre AS local, ur.nombre AS quien
      FROM tareas_duenos t JOIN usuarios ur ON ur.id = t.responsable_id LEFT JOIN locales l ON l.id = t.local_id WHERE t.id = $1`, [id])).rows[0];
    if (t) t.lugar = t.local ? `${NEGOCIOS[t.negocio]} · ${t.local}` : NEGOCIOS[t.negocio];
  }
  if (!t) return null;

  const tEv = gordo ? 'tarea_eventos' : 'tarea_duenos_eventos';
  const tAdj = gordo ? 'tarea_adjuntos' : 'tarea_duenos_adjuntos';
  const eventos = (await pool.query(`
    SELECT e.id, e.usuario_id, e.tipo, e.texto, e.datos, e.created_at, u.nombre, u.rol
    FROM ${tEv} e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.tarea_id = $1 ORDER BY e.created_at, e.id`, [id])).rows;
  const adjuntos = (await pool.query(`
    SELECT a.id, a.evento_id, a.r2_key, a.mime, a.tamano, ${gordo ? 'a.rol' : 'a.nombre'}, a.created_at, u.nombre AS subio
    FROM ${tAdj} a LEFT JOIN usuarios u ON u.id = a.subido_por WHERE a.tarea_id = $1 ORDER BY a.created_at, a.id`, [id])).rows;
  const fotos = {};
  for (const a of adjuntos) fotos[a.id] = await fotoEnLinea(a);

  const deEvento = evId => adjuntos.filter(a => a.evento_id === evId);
  const sueltos = adjuntos.filter(a => !a.evento_id || !eventos.some(e => e.id === a.evento_id));
  const adjHtml = lista => lista.map(a => fotos[a.id]
    ? `<img src="${fotos[a.id]}">`
    : `<div class="pdf">📎 ${esc(a.nombre || (a.mime === 'application/pdf' ? 'PDF' : 'Archivo'))} · archivo ${a.id}</div>`).join('');

  const burbujas = eventos.map(e => {
    const marca = gordo ? marcaGordo(e) : marcaDuenos(e);
    const texto = (e.texto || '').trim();
    const adj = deEvento(e.id);
    if (!e.usuario_id) {
      return `<div class="sis">${esc([marca, texto].filter(Boolean).join(' · ') || 'Sistema')} · ${cuando(e.created_at)}</div>`;
    }
    if (!texto && !marca && !adj.length) return '';
    const mio = e.usuario_id === MARTIN_ID;
    const dueno = e.rol === 'admin';
    return `<div class="fila ${mio ? 'der' : ''}"><div class="b ${dueno ? 'dueno' : 'enc'}">
      <div class="de">${esc(corto(e.nombre))}${dueno ? '' : ' (encargado)'} · ${cuando(e.created_at)}</div>
      ${texto ? `<div class="tx">${esc(texto)}</div>` : ''}${adjHtml(adj)}
      ${marca ? `<div class="marca">${esc(marca)}</div>` : ''}</div></div>`;
  }).join('\n');

  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>0</title><style>
  *{box-sizing:border-box} html{width:440px;overflow:hidden} body{width:440px;margin:0;background:#ecebe7;font:15px/1.4 -apple-system,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif;color:#2b2c2e}
  .cab{background:#55585c;color:#fff;padding:14px 16px} .cab h1{font-size:17px;margin:0 0 4px} .cab p{margin:0;font-size:13px;opacity:.85}
  .det{background:#fff;margin:10px 12px 0;padding:10px 12px;border-radius:10px;font-size:13.5px;white-space:pre-wrap}
  .chat{padding:10px 12px 16px} .fila{display:flex;margin:8px 0} .fila.der{justify-content:flex-end}
  .b{max-width:350px;border-radius:12px;padding:8px 10px;box-shadow:0 1px 1px rgba(0,0,0,.06)} .b.dueno{background:#fbf1c7} .b.enc{background:#fff}
  .de{font-size:12px;color:#6b6d70;margin-bottom:2px} .tx{white-space:pre-wrap;word-wrap:break-word}
  .marca{font-size:12px;color:#55585c;margin-top:4px;font-weight:600} .sis{text-align:center;font-size:12px;color:#6b6d70;margin:10px 0}
  img{display:block;max-width:100%;border-radius:8px;margin-top:6px} .pdf{margin-top:6px;font-size:13px;background:#f3f2ef;border-radius:8px;padding:6px 8px}
  .pie{text-align:center;font-size:11px;color:#8a8c8f;padding:0 0 14px}
  </style></head><body>
  <div class="cab"><h1>${esc(t.titulo)}</h1><p>${esc([t.lugar, gordo ? T.TIPOS[t.tipo]?.label : null, ESTADOS[t.estado], t.quien ? corto(t.quien) : null, t.plazo ? `para el ${ddmm(t.plazo)}` : null].filter(Boolean).join(' · '))}</p></div>
  ${!gordo && t.detalle ? `<div class="det">${esc(t.detalle)}</div>` : ''}
  <div class="chat">${burbujas || '<div class="sis">Todavía no hay mensajes</div>'}
  ${sueltos.length ? `<div class="fila"><div class="b enc"><div class="de">Archivos sin mensaje</div>${adjHtml(sueltos)}</div></div>` : ''}</div>
  <div class="pie">Tarea ${gordo ? 'del Gordo' : 'de dueños'} ${t.id} · captura del ${cuando(new Date())}</div>
  <script>addEventListener('load',()=>{document.title=String(Math.ceil(document.body.getBoundingClientRect().height))})</script>
  </body></html>`;

  return {
    html,
    adjuntos: adjuntos.map(a => ({ id: a.id, mime: a.mime, nombre: a.nombre || a.rol || null, subio: corto(a.subio), fecha: cuando(a.created_at) })),
  };
}

// Un archivo suelto (foto o PDF), para mandárselo a Martín tal cual.
async function archivo(tablero, adjId) {
  const tabla = tablero === 'gordo' ? 'tarea_adjuntos' : 'tarea_duenos_adjuntos';
  const a = (await pool.query(`SELECT r2_key, mime FROM ${tabla} WHERE id = $1`, [adjId])).rows[0];
  if (!a) return null;
  return { mime: a.mime || 'application/octet-stream', body: (await getFromR2(a.r2_key)).Body };
}

module.exports = { armar, archivo };
