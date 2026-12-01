const express  = require('express');
const multer   = require('multer');
const xlsx     = require('xlsx');
const pool     = require('../config/db');
const { uploadToR2 } = require('../config/r2');
const { requireAuth, canAccessLocal, ROLES_RED } = require('../middleware/auth');
const {
  normalizar: normalizarNombreProducto,
  getDocenasPorProducto,
  estaDefinido,
  loadMaestro: recargarMaestro,
} = require('../services/maestroDocenas');
const { marcarFicticias } = require('../utils/ficticias');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

// ── Helpers ────────────────────────────────────────────────────────────────

// Convención de toda la base: la hora del Excel (hora de Mendoza) se guarda tal cual,
// como si fuera UTC. "17:42" en Fudo queda "17:42+00". Así están todos los tickets
// desde el principio y así los lee el análisis hora por hora.
//
// El Excel se lee sin cellDates: las horas llegan como número de serie y se pasan a
// Date acá, sin pasar por la zona del proceso. Con cellDates, SheetJS en hora de
// Mendoza corre la hora 48 segundos (usa la hora solar de Mendoza de 1899), y la
// misma venta quedaba con otra hora y se cargaba dos veces al reimportar.
//
// Además se trunca al segundo: Fudo a veces exporta milésimas y a veces no, y la hora
// es parte de la clave que evita duplicados entre imports del mismo período.
function alSegundo(ms) {
  return new Date(Math.floor(ms / 1000) * 1000);
}

// Para los strings con hora ("9/15/26 10:30"), que JS parsea en hora local.
function comoUTC(d) {
  return new Date(Date.UTC(
    d.getFullYear(), d.getMonth(), d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(),
  ));
}

function parseExcelDate(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val) ? null : alSegundo(comoUTC(val).getTime());
  if (typeof val === 'number') {
    // Antes de truncar se limpia el error de punto flotante (29,000 s no tiene que quedar
    // 28,99999 y truncarse a 28), pero redondeando a centésimas de milisegundo y no al
    // milisegundo: 13,9996 s redondeado al ms da 14,000 y se truncaba a 14, cuando el .xls
    // de Fudo (que es el .xlsx sin las milésimas) dice 13.
    return alSegundo(Math.round((val - 25569) * 86400 * 1000 * 100) / 100);
  }
  if (typeof val === 'string' && val.trim()) {
    const d = new Date(val);
    if (isNaN(d.getTime())) return null;
    // "2026-09-15" solo ya es medianoche UTC; "9/15/26 10:30" se parsea en hora local.
    return /^\d{4}-\d{2}-\d{2}$/.test(val.trim()) ? d : alSegundo(comoUTC(d).getTime());
  }
  return null;
}

// La columna `fecha` de ventas_tickets es un DATE, y las fechas del Excel vienen como
// medianoche UTC. Si se manda el Date tal cual, pg lo escribe en la hora del proceso
// (Mendoza, tres horas atrás) y Postgres se queda con el día anterior: un import
// entero corrido un día. Se manda el YYYY-MM-DD en UTC, que es el día que dice el Excel.
function soloFecha(d) {
  return d instanceof Date && !isNaN(d) ? d.toISOString().slice(0, 10) : null;
}

function normalizeEstado(val) {
  if (!val) return 'cerrada';
  const v = val.toString().toLowerCase().trim();
  if (v === 'cerrada')   return 'cerrada';
  if (v === 'eliminada') return 'eliminada';
  if (v.includes('curso')) return 'en_curso';
  return 'cerrada';
}

function parseFiscal(val) {
  if (val === null || val === undefined || val === '') return false;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  return val.toString().toLowerCase().trim() === 'si';
}

// Hora del Excel en milisegundos, sin truncar al segundo: para cruzar hojas entre sí.
function msExcel(val) {
  if (typeof val === 'number') return (val - 25569) * 86400 * 1000;
  const d = parseExcelDate(val);
  return d ? d.getTime() : null;
}

// En el Café la hoja Ventas no trae el número de venta, así que las personas de cada
// mesa se cruzan con la hoja Pagos, en dos pasadas:
//  1. La hora "Cerrada" de Ventas es la hora de un pago de esa venta (difieren en
//     milésimas; en los .xls, que no traen milésimas, en menos de un segundo). Cuenta
//     también el pago anulado: si se cobró mal y se volvió a cobrar, "Cerrada" queda
//     en el primero. Mesa y total desempatan dos ventas cobradas en el mismo segundo.
//  2. Lo que queda suelto son sobre todo cuentas divididas, que se cobran unos minutos
//     antes de cerrar la mesa: misma mesa y mismo total, a la hora más cercana.
// Cada fila y cada venta se usan una sola vez. Devuelve Map(pos_id → personas).
function cruzarPersonas(rowsVentas, rowsPagos) {
  const ventas = new Map();   // pos_id → { horas, mesa, total, cobrada }
  for (const row of rowsPagos) {
    const posId = parseInt(row['id venta']);
    const ms = msExcel(row['fecha pago']);
    if (!posId || ms === null) continue;
    if (!ventas.has(posId)) ventas.set(posId, { horas: [], mesa: row['mesa'], total: 0, cobrada: false });
    const v = ventas.get(posId);
    v.horas.push(ms);
    if (!parseFiscal(row['cancelado'])) {
      v.total += parseFloat(row['monto'] ?? 0) || 0;
      v.cobrada = true;
    }
  }
  for (const [posId, v] of ventas) if (!v.cobrada) ventas.delete(posId);   // no es ticket

  const filas = [];
  rowsVentas.forEach((row, i) => {
    if (normalizeEstado(row['estado']) !== 'cerrada') return;
    const ms = msExcel(row['cerrada']);
    if (ms === null) return;
    filas.push({ i, ms, mesa: String(row['mesa'] ?? ''), total: parseFloat(row['total'] ?? 0) || 0 });
  });

  const personas = new Map(), filasUsadas = new Set();
  function asignar(pares) {
    pares.sort((a, b) => a.orden[0] - b.orden[0] || a.orden[1] - b.orden[1]);
    for (const { i, posId } of pares) {
      if (filasUsadas.has(i) || personas.has(posId)) continue;
      filasUsadas.add(i);
      personas.set(posId, parseInt(rowsVentas[i]['personas']) || null);
    }
  }
  const mismaMesa  = (v, f) => String(v.mesa ?? '') === f.mesa;
  const mismoTotal = (v, f) => Math.abs(v.total - f.total) < 0.01;
  const distancia  = (v, f) => Math.min(...v.horas.map(h => Math.abs(h - f.ms)));

  // Pasada 1: misma hora.
  const porSegundo = new Map();   // segundo → pos_ids con un pago en ese segundo
  for (const [posId, v] of ventas) {
    for (const ms of v.horas) {
      const s = Math.floor(ms / 1000);
      if (!porSegundo.has(s)) porSegundo.set(s, new Set());
      porSegundo.get(s).add(posId);
    }
  }
  const pares = [];
  for (const f of filas) {
    const s = Math.floor(f.ms / 1000), vistos = new Set();
    for (let k = s - 1; k <= s + 1; k++) {
      for (const posId of porSegundo.get(k) || []) {
        if (vistos.has(posId)) continue;
        vistos.add(posId);
        const v = ventas.get(posId), dt = distancia(v, f);
        if (dt >= 1500) continue;
        pares.push({ i: f.i, posId, orden: [(mismaMesa(v, f) ? 0 : 1) + (mismoTotal(v, f) ? 0 : 1), dt] });
      }
    }
  }
  asignar(pares);

  // Pasada 2: misma mesa y mismo total, el mismo día (una mesa cobrada a las 14 se
  // cerró a las 18).
  const porMesaTotal = new Map();
  for (const f of filas) {
    if (filasUsadas.has(f.i)) continue;
    const k = `${f.mesa}|${f.total.toFixed(2)}`;
    if (!porMesaTotal.has(k)) porMesaTotal.set(k, []);
    porMesaTotal.get(k).push(f);
  }
  const pares2 = [];
  for (const [posId, v] of ventas) {
    if (personas.has(posId)) continue;
    for (const f of porMesaTotal.get(`${String(v.mesa ?? '')}|${v.total.toFixed(2)}`) || []) {
      const dt = distancia(v, f);
      if (dt <= 12 * 3600 * 1000) pares2.push({ i: f.i, posId, orden: [0, dt] });
    }
  }
  asignar(pares2);
  return personas;
}

// Normaliza una clave de columna: quita tildes, lowercase, special chars → espacio
function normalizeKey(k) {
  return k.toString()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Lee una hoja y devuelve filas con claves normalizadas (header en fila 1 por defecto)
function readSheetNorm(wb, sheetName, headerRow = 0) {
  const key = wb.SheetNames.find(n => n.toLowerCase().includes(sheetName.toLowerCase()));
  if (!key) return [];
  const raw = xlsx.utils.sheet_to_json(wb.Sheets[key], { range: headerRow, defval: null });
  return raw.map(row => {
    const out = {};
    for (const [k, v] of Object.entries(row)) out[normalizeKey(k)] = v;
    return out;
  });
}

function getCol(row, ...names) {
  for (const n of names) {
    if (row[n] !== null && row[n] !== undefined) return row[n];
  }
  return null;
}

// Clave canónica del catálogo. Delega en el servicio del maestro para que la
// importación y la búsqueda de docenas usen exactamente la misma normalización.
function normalizeNombre(s) {
  return normalizarNombreProducto(s);
}

function checkLocalAccess(user, localId) {
  if (ROLES_RED.includes(user.rol)) return true;
  return user.locales_permitidos?.includes(parseInt(localId));
}

// Lee una hoja por nombre exacto o parcial (case-insensitive), con header en fila 4 por defecto
function readSheet(wb, sheetName, headerRow = 3) {
  const key = wb.SheetNames.find(n => n.toLowerCase().includes(sheetName.toLowerCase()));
  if (!key) return null;
  return xlsx.utils.sheet_to_json(wb.Sheets[key], { range: headerRow, defval: null });
}

// ── POST /import ───────────────────────────────────────────────────────────

// El import se usa desde la pantalla (Entre Dos › Fudo) y desde el bot diario de Fudo (routes/botFudo.js).
async function importarVentas(req, res) {
  const { local_id } = req.body;
  const resetLocal   = req.query.reset_local === 'true';

  if (!local_id || !req.file)
    return res.status(400).json({ ok: false, error: 'local_id y archivo son requeridos' });

  if (!checkLocalAccess(req.user, local_id))
    return res.status(403).json({ ok: false, error: 'Sin acceso a este local' });

  const localRes = await pool.query('SELECT * FROM locales WHERE id = $1 AND activo = true', [local_id]);
  if (!localRes.rows.length)
    return res.status(404).json({ ok: false, error: 'Local no encontrado' });
  const local = localRes.rows[0];

  // Registrar import como "procesando" (fuera de la transacción para tener ID)
  const logRes = await pool.query(`
    INSERT INTO imports_log (local_id, tipo, archivo_nombre, status, created_by)
    VALUES ($1, 'ventas', $2, 'procesando', $3) RETURNING id
  `, [local_id, req.file.originalname, req.user.id]);
  const importId = logRes.rows[0].id;

  try {
    // ── Parsear Excel ──────────────────────────────────────────────────────
    const wb = xlsx.read(req.file.buffer, { type: 'buffer' });  // sin cellDates: ver parseExcelDate

    // Validar hojas requeridas (ventas fiscales es opcional: hay períodos sin facturación)
    const REQUIRED_SHEETS = ['ventas', 'adiciones', 'pagos', 'descuentos', 'productos'];
    const missing = REQUIRED_SHEETS.filter(s =>
      !wb.SheetNames.some(n => n.toLowerCase().trim().includes(s))
    );
    if (missing.length) {
      await pool.query("UPDATE imports_log SET status='error', error_detail=$1 WHERE id=$2",
        [JSON.stringify({ error: `Hojas faltantes: ${missing.join(', ')}` }), importId]);
      return res.status(400).json({ ok: false, error: `Hojas faltantes en el Excel: ${missing.join(', ')}` });
    }

    // ── DEBUG: logging exhaustivo de parseo ───────────────────────────────
    const debugLog = [];
    debugLog.push(`SheetNames en workbook: ${JSON.stringify(wb.SheetNames)}`);

    function inspectSheet(label, searchName, headerRow) {
      const matchedName = wb.SheetNames.find(n => n.toLowerCase().includes(searchName.toLowerCase()));
      debugLog.push(`--- ${label} ---`);
      debugLog.push(`  busca: "${searchName}" → match: ${matchedName ? '"' + matchedName + '"' : 'NO MATCH'}`);
      if (!matchedName) return [];
      const raw = xlsx.utils.sheet_to_json(wb.Sheets[matchedName], { range: headerRow, defval: null });
      debugLog.push(`  filas raw (range=${headerRow}): ${raw.length}`);
      if (raw.length > 0) {
        debugLog.push(`  columnas originales: ${JSON.stringify(Object.keys(raw[0]))}`);
        debugLog.push(`  primer row original: ${JSON.stringify(raw[0])}`);
        const normRow = {};
        for (const [k, v] of Object.entries(raw[0])) normRow[normalizeKey(k)] = v;
        debugLog.push(`  columnas normalizadas: ${JSON.stringify(Object.keys(normRow))}`);
        debugLog.push(`  primer row norm: ${JSON.stringify(normRow)}`);
        return raw.map(row => {
          const out = {};
          for (const [k, v] of Object.entries(row)) out[normalizeKey(k)] = v;
          return out;
        });
      }
      // Si 0 filas con range actual, probá otros ranges para diagnóstico
      for (const r of [0, 1, 2, 3, 4]) {
        if (r === headerRow) continue;
        const probe = xlsx.utils.sheet_to_json(wb.Sheets[matchedName], { range: r, defval: null });
        debugLog.push(`  probe range=${r}: ${probe.length} filas, cols: ${probe[0] ? JSON.stringify(Object.keys(probe[0])) : 'N/A'}`);
      }
      return [];
    }

    // Ventas: header en fila 4 (range=3), claves normalizadas (compatible con todos los formatos)
    const rowsVentas    = readSheetNorm(wb, 'ventas', 3);
    debugLog.push(`--- Ventas (range=3, norm) → ${rowsVentas.length} filas ---`);

    // Subsidiarias: header en fila 1 (range=0), claves normalizadas
    const rowsAdiciones = inspectSheet('Adiciones', 'adiciones', 0);
    // La hoja de modificadores: acá está con qué resolvió el mozo cada menú del día.
    // El nombre completo va primero para que no la pise el match de 'adiciones'.
    const rowsModif = inspectSheet('Adiciones de Modificadores', 'adiciones de modificadores', 0);
    const rowsPagos     = inspectSheet('Pagos', 'pagos', 0);
    const rowsDesc      = inspectSheet('Descuentos', 'descuentos', 0);
    const tieneFiscales = wb.SheetNames.some(n => n.toLowerCase().trim().includes('ventas fiscal'));
    const rowsFiscales  = inspectSheet('Ventas Fiscales', 'ventas fiscales', 0);
    if (!tieneFiscales) {
      console.warn("[import] Hoja 'ventas fiscales' no encontrada para este período. Se procesa el resto del Excel sin datos fiscales.");
    }
    const rowsProductos = inspectSheet('Productos', 'productos', 0);

    console.log('[import debug]\n' + debugLog.join('\n'));

    const debugColumns = { _log: debugLog };

    // ── ¿Es de otro local? ────────────────────────────────────────────────
    // Ya pasó dos veces (23/9 y 7/10) que se subió el Excel de una tienda con otra elegida.
    // Los números de venta se repiten entre tiendas, así que se compara número y hora de
    // apertura: si la mayoría de las ventas ya están cargadas en otro local, no se importa.
    const idsExcel = [], aperturasExcel = [];
    for (const row of rowsVentas) {
      const posId    = parseInt(getCol(row, 'id', 'id venta', 'nro', 'nro ticket', 'numero', 'numero ticket', 'ticket', 'comprobante', 'n'));
      const creacion = parseExcelDate(getCol(row, 'creacion', 'apertura'));
      if (posId && creacion) { idsExcel.push(posId); aperturasExcel.push(creacion); }
    }
    if (idsExcel.length) {
      const otro = (await pool.query(`
        SELECT l.nombre, COUNT(*)::int AS n
        FROM unnest($1::int[], $2::timestamptz[]) AS x(pos_id, creacion)
        JOIN ventas_tickets t ON t.pos_id = x.pos_id AND t.creacion = x.creacion AND t.local_id <> $3
        JOIN locales l ON l.id = t.local_id
        GROUP BY l.nombre ORDER BY n DESC LIMIT 1
      `, [idsExcel, aperturasExcel, local_id])).rows[0];
      if (otro && otro.n * 2 > idsExcel.length) {
        const error = `Este Excel parece ser de ${otro.nombre}, no de ${local.nombre}: ` +
          `${otro.n} de sus ${idsExcel.length} ventas ya están cargadas en ${otro.nombre}. No se importó nada.`;
        await pool.query("UPDATE imports_log SET status='error', error_detail=$1 WHERE id=$2",
          [JSON.stringify({ error }), importId]);
        return res.status(400).json({ ok: false, error });
      }
    }

    // Upload a R2 antes de la transacción (no bloquea DB)
    const fechaStr     = new Date().toISOString().split('T')[0];
    const safeFilename = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const r2Key        = `imports/${local.codigo}/${fechaStr}-${safeFilename}`;
    await uploadToR2(r2Key, req.file.buffer,
      req.file.mimetype || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

    // Mapa de empleados para auto-match
    const empRes = await pool.query(
      'SELECT id, nombre_pos FROM empleados WHERE local_id_principal = $1 AND activo = true',
      [local_id]
    );
    const empMap = {};
    empRes.rows.forEach(e => { empMap[e.nombre_pos.toLowerCase()] = e.id; });

    // ── TRANSACCIÓN ────────────────────────────────────────────────────────
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // ── RESET OPCIONAL ────────────────────────────────────────────────
      if (resetLocal) {
        await client.query('DELETE FROM ventas_fiscales  WHERE local_id = $1', [local_id]);
        await client.query('DELETE FROM ventas_descuentos WHERE local_id = $1', [local_id]);
        await client.query('DELETE FROM ventas_pagos     WHERE local_id = $1', [local_id]);
        await client.query('DELETE FROM ventas_items     WHERE local_id = $1', [local_id]);
        await client.query('DELETE FROM ventas_tickets   WHERE local_id = $1', [local_id]);
      }

      // ── PASO 1: ventas_tickets ─────────────────────────────────────────
      let ticketsInsertados = 0, ticketsActualizados = 0;
      let cerradasExcel = 0;  // para el control final: lo que suman las ventas cerradas del Excel
      let fechaDesde = null, fechaHasta = null;
      const ticketIdMap = {}; // pos_id → db id

      // Detectar formato: alfajorerías tienen 'id' en hoja Ventas, Café no
      const ventasSinId = rowsVentas.length > 0 && !rowsVentas.some(r => 'id' in r);
      debugLog.push(`ventasSinId: ${ventasSinId}`);

      if (!ventasSinId) {
        // ── PATH NORMAL: alfajorerías (hoja Ventas con columna Id) ─────────
        for (const row of rowsVentas) {
          const posId = parseInt(getCol(row, 'id', 'id venta', 'nro', 'nro ticket', 'numero', 'numero ticket', 'ticket', 'comprobante', 'n'));
          if (!posId || isNaN(posId)) continue;

          const fecha       = parseExcelDate(getCol(row, 'fecha'));
          const creacion    = parseExcelDate(getCol(row, 'creacion', 'apertura'));
          const cerrada     = parseExcelDate(getCol(row, 'cerrada', 'cierre'));
          const estado      = normalizeEstado(getCol(row, 'estado'));
          const camareroRaw = getCol(row, 'camarero repartidor', 'camarero', 'repartidor', 'mozo', 'vendedor');
          const camareroPos = camareroRaw ? camareroRaw.toString().toLowerCase().trim() : null;
          const empleadoId  = camareroPos ? (empMap[camareroPos] ?? null) : null;
          const fiscal      = parseFiscal(getCol(row, 'fiscal'));
          const total       = parseFloat(getCol(row, 'total') ?? 0) || 0;
          const personas    = parseInt(getCol(row, 'personas')) || null;
          if (estado === 'cerrada') cerradasExcel += total;

          if (fecha) {
            const d = new Date(fecha);
            if (!fechaDesde || d < new Date(fechaDesde)) fechaDesde = d.toISOString().split('T')[0];
            if (!fechaHasta || d > new Date(fechaHasta)) fechaHasta = d.toISOString().split('T')[0];
          }

          const upsert = await client.query(`
            INSERT INTO ventas_tickets (
              local_id, pos_id, fecha, creacion, cerrada, caja, estado,
              cliente, mesa, sala, personas, camarero_pos, empleado_id,
              medio_pago, total, fiscal, tipo_venta, comentario, origen, id_origen,
              archivo_import_id, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW())
            ON CONFLICT (local_id, pos_id) DO UPDATE SET
              fecha             = EXCLUDED.fecha,
              creacion          = EXCLUDED.creacion,
              cerrada           = EXCLUDED.cerrada,
              caja              = EXCLUDED.caja,
              estado            = EXCLUDED.estado,
              cliente           = EXCLUDED.cliente,
              mesa              = EXCLUDED.mesa,
              sala              = EXCLUDED.sala,
              personas          = EXCLUDED.personas,
              camarero_pos      = EXCLUDED.camarero_pos,
              empleado_id       = COALESCE(EXCLUDED.empleado_id, ventas_tickets.empleado_id),
              medio_pago        = EXCLUDED.medio_pago,
              total             = EXCLUDED.total,
              fiscal            = EXCLUDED.fiscal,
              tipo_venta        = EXCLUDED.tipo_venta,
              comentario        = EXCLUDED.comentario,
              origen            = EXCLUDED.origen,
              id_origen         = EXCLUDED.id_origen,
              archivo_import_id = EXCLUDED.archivo_import_id,
              updated_at        = NOW()
            RETURNING id, (xmax = 0) AS inserted
          `, [
            local_id, posId, soloFecha(fecha), creacion, cerrada,
            getCol(row, 'caja') || null, estado,
            getCol(row, 'cliente') || null,
            getCol(row, 'mesa') || null,
            getCol(row, 'sala') || null,
            personas, camareroPos || null, empleadoId,
            getCol(row, 'medio de pago', 'medio pago') || null,
            total, fiscal,
            getCol(row, 'tipo de venta', 'tipo venta') || null,
            getCol(row, 'comentario') || null,
            getCol(row, 'origen') || null,
            getCol(row, 'id origen') || null,
            importId,
          ]);

          const { id: dbId, inserted } = upsert.rows[0];
          ticketIdMap[posId] = dbId;
          inserted ? ticketsInsertados++ : ticketsActualizados++;
        }

      } else {
        // ── PATH CAFÉ: hoja Ventas sin Id → construir tickets desde Pagos ──
        // Agrupa por 'id venta', excluye cancelados, suma montos, fecha mínima
        const ticketsPorId = {};
        for (const row of rowsPagos) {
          const posId = parseInt(row['id venta']);
          if (!posId || isNaN(posId)) continue;
          if (parseFiscal(row['cancelado'])) continue;

          const monto     = parseFloat(row['monto'] ?? 0) || 0;
          const fechaPago = parseExcelDate(row['fecha pago']);

          if (!ticketsPorId[posId]) {
            ticketsPorId[posId] = {
              pos_id:     posId,
              total:      0,
              fecha:      fechaPago,
              mesa:       row['mesa'] || null,
              sala:       row['sala'] || null,
              medio_pago: row['medio de pago'] ? row['medio de pago'].toString().trim() : null,
              caja:       row['caja'] || null,
            };
          }
          ticketsPorId[posId].total += monto;
          // Quedarse con la fecha más temprana del grupo
          if (fechaPago && (!ticketsPorId[posId].fecha || fechaPago < ticketsPorId[posId].fecha)) {
            ticketsPorId[posId].fecha = fechaPago;
          }
        }

        debugLog.push(`Café path: ${Object.keys(ticketsPorId).length} tickets únicos construidos desde Pagos`);

        // Las personas están en la hoja Ventas, que no trae el número de venta: se cruzan.
        const personasPorVenta = cruzarPersonas(rowsVentas, rowsPagos);
        debugLog.push(`Café path: ${personasPorVenta.size} ventas cruzadas con la hoja Ventas (personas)`);

        for (const t of Object.values(ticketsPorId)) {
          const upsert = await client.query(`
            INSERT INTO ventas_tickets (
              local_id, pos_id, fecha, creacion, cerrada, caja, estado,
              cliente, mesa, sala, personas, camarero_pos, empleado_id,
              medio_pago, total, fiscal, tipo_venta, comentario, origen, id_origen,
              archivo_import_id, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW())
            ON CONFLICT (local_id, pos_id) DO UPDATE SET
              total             = EXCLUDED.total,
              fecha             = EXCLUDED.fecha,
              -- También la hora: si un import la guardó corrida (pasó el 15/9/2026,
              -- 954 tickets tres horas adelante), el siguiente la deja bien.
              creacion          = EXCLUDED.creacion,
              medio_pago        = EXCLUDED.medio_pago,
              caja              = EXCLUDED.caja,
              mesa              = EXCLUDED.mesa,
              sala              = EXCLUDED.sala,
              personas          = COALESCE(EXCLUDED.personas, ventas_tickets.personas),
              archivo_import_id = EXCLUDED.archivo_import_id,
              updated_at        = NOW()
            RETURNING id, (xmax = 0) AS inserted
          `, [
            local_id, t.pos_id, soloFecha(t.fecha), t.fecha, null,
            t.caja, 'cerrada',
            null, t.mesa, t.sala, personasPorVenta.get(t.pos_id) ?? null, null, null,
            t.medio_pago, Math.round(t.total * 100) / 100, false,
            null, null, null, null,
            importId,
          ]);

          const { id: dbId, inserted } = upsert.rows[0];
          ticketIdMap[t.pos_id] = dbId;
          inserted ? ticketsInsertados++ : ticketsActualizados++;
          cerradasExcel += Math.round(t.total * 100) / 100;

          if (t.fecha) {
            const d = new Date(t.fecha);
            if (!fechaDesde || d < new Date(fechaDesde)) fechaDesde = d.toISOString().split('T')[0];
            if (!fechaHasta || d > new Date(fechaHasta)) fechaHasta = d.toISOString().split('T')[0];
          }
        }
      }

      // ── Cada venta del Excel se reemplaza entera ───────────────────────
      // El Excel manda: lo que ya había de estas ventas se borra y se carga de nuevo.
      // Agregar sin borrar dejaba restos cada vez que algo cambiaba en Fudo entre un
      // import y otro (un descuento corregido, un producto renombrado, una cancelación)
      // o cuando la hora salía distinta (el 1/10/2026 los .xlsx duplicaron septiembre
      // entero en tres tiendas). Las ventas que no vienen en este Excel no se tocan.
      const ventasDelExcel = new Set(Object.keys(ticketIdMap).map(Number));
      for (const row of [...rowsAdiciones, ...rowsModif, ...rowsPagos, ...rowsDesc, ...rowsFiscales]) {
        const id = parseInt(row['id venta']);
        if (id) ventasDelExcel.add(id);
      }
      const idsVentas = [...ventasDelExcel].map(String);
      const reemplazar = ['ventas_items', 'ventas_modificadores', 'ventas_pagos', 'ventas_descuentos'];
      // Sin hoja de fiscales (hay períodos sin facturación) se conservan las que estaban.
      if (tieneFiscales) reemplazar.push('ventas_fiscales');
      for (const tabla of reemplazar) {
        const r = await client.query(
          // En ventas_modificadores pos_ticket_id es texto: se compara como texto en todas.
          `DELETE FROM ${tabla} WHERE local_id = $1 AND pos_ticket_id::text = ANY($2::text[])`,
          [local_id, idsVentas]);
        debugLog.push(`${tabla}: ${r.rowCount} filas previas de estas ventas reemplazadas`);
      }

      // Renglones de imports anteriores que entraron antes que su ticket (en el café
      // el ticket sale de la hoja Pagos: hasta que se paga no existe). Ahora que el
      // ticket está, se enlazan.
      const enlazados = await client.query(`
        UPDATE ventas_items vi SET ticket_id = t.id
        FROM ventas_tickets t
        WHERE vi.local_id = $1 AND vi.ticket_id IS NULL
          AND t.local_id = vi.local_id AND t.pos_id = vi.pos_ticket_id
      `, [local_id]);
      if (enlazados.rowCount) debugLog.push(`Renglones enlazados a tickets que llegaron después: ${enlazados.rowCount}`);

      // ── PASO 2: productos_catalogo ─────────────────────────────────────
      // Columnas normalizadas: nombre, categoria, subcategoria, codigo, cantidad, total
      // "Total ($)" → normaliza a "total"
      let productosNuevos = 0;
      const productoIdMap = {}; // nombre_normalizado → db id
      const docenasMap    = {}; // db id → docenas_por_unidad (null = sin definir)
      const pendientes    = []; // productos sin docenas definidas vistos en este archivo
      // En la cafetería, lo mismo para el maestro de café: un producto sin gramos
      // suma 0 al consumo teórico hasta que se defina.
      const esCafeteria   = localRes.rows[0].tipo === 'cafeteria';
      const pendientesCafe = [];

      for (const row of rowsProductos) {
        const nombreRaw = row['nombre'];
        if (!nombreRaw) continue;

        const nombreNorm    = normalizeNombre(nombreRaw);
        const nombreDisplay = nombreRaw.toString().trim();
        const cantidad      = parseFloat(row['cantidad'] ?? 1) || 1;
        const totalProd     = parseFloat(row['total'] ?? 0) || 0;
        const precioProm    = cantidad > 0 ? Math.round((totalProd / cantidad) * 100) / 100 : null;

        // Las docenas ya no se recalculan en cada import: el valor vive en el
        // catálogo y lo define el usuario. Un producto nuevo entra como
        // pendiente (NULL) en vez de sumar 0 en silencio, y el RETURNING nos
        // devuelve el valor que ya estaba cargado para los que sí están definidos.
        const esAdicional = normalizeNombre(nombreDisplay).includes('adicional');

        const r = await client.query(`
          INSERT INTO productos_catalogo
            (nombre_normalizado, nombre_display, categoria, subcategoria, codigo_pos,
             docenas_por_unidad, es_adicional, regla_descripcion, precio_promedio)
          VALUES ($1,$2,$3,$4,$5,NULL,$6,'Pendiente de definir',$7)
          ON CONFLICT (nombre_normalizado) DO UPDATE SET
            precio_promedio = COALESCE($7, productos_catalogo.precio_promedio),
            categoria       = COALESCE(productos_catalogo.categoria, $3),
            subcategoria    = COALESCE(productos_catalogo.subcategoria, $4),
            codigo_pos      = COALESCE(productos_catalogo.codigo_pos, $5),
            updated_at      = NOW()
          RETURNING id, docenas_por_unidad, cafe_gramos, (xmax = 0) AS inserted
        `, [
          nombreNorm, nombreDisplay,
          row['categoria'] || null,
          row['subcategoria'] || null,
          row['codigo'] || null,
          esAdicional, precioProm,
        ]);

        const { id: prodId, inserted } = r.rows[0];
        const docenasDb = r.rows[0].docenas_por_unidad === null
          ? null
          : parseFloat(r.rows[0].docenas_por_unidad);

        productoIdMap[nombreNorm] = prodId;
        docenasMap[prodId]        = docenasDb;
        if (inserted) productosNuevos++;
        if (docenasDb === null) {
          pendientes.push({ id: prodId, nombre: nombreDisplay, nuevo: inserted });
          console.warn(`[import] Producto sin docenas definidas: "${nombreDisplay}"`);
        }
        if (esCafeteria && r.rows[0].cafe_gramos === null) {
          pendientesCafe.push({ id: prodId, nombre: nombreDisplay, nuevo: inserted });
        }
      }

      // ── PASO 3: ventas_items (Adiciones) ──────────────────────────────
      // Columnas norm: "id venta", "creacion", "producto", "categoria",
      // "cantidad", "precio", "costo base", "costo modificadores", "costo total",
      // "creada por", "cocina", "cancelada", "cancelada por", "comentario",
      // "comentario de cancelacion"
      let itemsInsertados = 0, itemsCancelados = 0;
      const vendidos = new Set();
      // "3 cafés" vienen como 3 renglones idénticos (misma venta, producto y hora al
      // segundo). Se numeran en el orden del Excel para que la clave única no los
      // tome como uno solo. El orden es estable entre exportaciones del mismo período.
      const lineas = new Map();

      for (const row of rowsAdiciones) {
        const posTicketId = parseInt(row['id venta']);
        const nombreRaw   = row['producto'];
        if (!posTicketId || isNaN(posTicketId) || !nombreRaw) continue;

        const nombreNorm  = normalizeNombre(nombreRaw);
        const productoId  = productoIdMap[nombreNorm] ?? null;
        if (productoId) vendidos.add(productoId);
        // Un producto pendiente aporta 0 por ahora; cuando se defina su valor,
        // el recálculo del maestro actualiza estas filas hacia atrás.
        const docenasProd = productoId
          ? docenasMap[productoId]
          : getDocenasPorProducto(nombreRaw);
        const cantidad    = parseFloat(row['cantidad'] ?? 1) || 1;
        // "Precio" en Adiciones es el total del renglón, no el unitario: 300 cajas x 2
        // vienen con precio 1.590.000 (la hoja Productos da el mismo total). Multiplicarlo
        // por la cantidad inflaba la venta por producto (migración 067).
        const precioLinea = parseFloat(row['precio'] ?? 0) || 0;
        const docenasEq   = cantidad * (docenasProd ?? 0);
        const cancelada   = parseFiscal(row['cancelada']);
        if (cancelada) itemsCancelados++;

        const fechaCreacion = parseExcelDate(row['creacion']);
        const ticketDbId    = ticketIdMap[posTicketId] ?? null;
        const claveLinea    = `${posTicketId}|${nombreRaw.toString().trim()}|${fechaCreacion?.getTime()}`;
        const linea         = lineas.get(claveLinea) || 0;
        lineas.set(claveLinea, linea + 1);

        try {
          await client.query(`
            INSERT INTO ventas_items (
              local_id, ticket_id, pos_ticket_id, producto_id, producto_nombre_raw,
              categoria_raw, cantidad, precio_unit, precio_total,
              costo_base, costo_modificadores, costo_total,
              empleado, fecha_creacion, cocina,
              cancelada, cancelada_por, comentario, comentario_cancelacion,
              docenas_equivalentes, linea
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
            -- Si la venta se eliminó después del import anterior, el renglón ya estaba
            -- cargado como vendido: se actualiza para que deje de sumar docenas.
            ON CONFLICT (local_id, pos_ticket_id, producto_nombre_raw, fecha_creacion, linea) DO UPDATE SET
              cancelada              = EXCLUDED.cancelada,
              cancelada_por          = EXCLUDED.cancelada_por,
              comentario_cancelacion = EXCLUDED.comentario_cancelacion
          `, [
            local_id, ticketDbId, posTicketId, productoId,
            nombreRaw.toString().trim(),
            row['categoria'] || null,
            cantidad,
            precioLinea,                     // precio_unit guarda lo mismo que el Excel
            precioLinea,                     // precio_total = total del renglón
            parseFloat(row['costo base'] ?? 0) || 0,
            parseFloat(row['costo modificadores'] ?? 0) || 0,
            parseFloat(row['costo total'] ?? 0) || 0,
            row['creada por'] || null,
            fechaCreacion,
            row['cocina'] || null,
            cancelada,
            row['cancelada por'] || null,
            row['comentario'] || null,
            row['comentario de cancelacion'] || null,
            docenasEq, linea,
          ]);
          itemsInsertados++;
        } catch (_) { /* ON CONFLICT DO NOTHING */ }
      }

      // La hoja Productos trae también lo que no se vendió (y las leches que son
      // modificadores). El maestro de café solo lista lo vendido, así que el aviso
      // se limita a eso: si no, pide cargar productos que el maestro no muestra.
      const pendientesCafeVendidos = pendientesCafe.filter(p => vendidos.has(p.id));

      // ── PASO 3 bis: ventas_modificadores ───────────────────────────────
      // "Menú 1" no dice qué se comió: lo dice el modificador que eligió el mozo
      // ("Milanesa Carne c/ Ensalada"). Sin esto, los menús no consumen cocina.
      // Columnas norm: "id venta", "id adicion", "producto", "grupo modificador",
      // "modificador", "cantidad", "creacion", "cancelada"
      let modifInsertados = 0;
      const lineasModif = new Map();

      for (const row of rowsModif) {
        const modificador = String(row['modificador'] ?? '').trim();
        if (!modificador) continue;

        const posTicketId  = row['id venta']   != null ? String(row['id venta']).trim()   : null;
        const posAdicionId = row['id adicion'] != null ? String(row['id adicion']).trim() : null;
        const fechaCreacion = parseExcelDate(row['creacion']);

        // Mismo criterio que las adiciones: un ticket puede repetir el mismo
        // modificador y hay que guardarlos como renglones distintos.
        const clave = `${posTicketId}|${posAdicionId}|${modificador}|${fechaCreacion?.getTime()}`;
        const linea = lineasModif.get(clave) || 0;
        lineasModif.set(clave, linea + 1);

        try {
          await client.query(`
            INSERT INTO ventas_modificadores (
              local_id, pos_ticket_id, pos_adicion_id, producto, grupo, modificador,
              cantidad, fecha_creacion, cancelada, linea
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
            ON CONFLICT (local_id, pos_ticket_id, pos_adicion_id, modificador, fecha_creacion, linea)
            DO NOTHING
          `, [
            local_id, posTicketId, posAdicionId,
            row['producto'] ? String(row['producto']).trim() : null,
            row['grupo modificador'] ? String(row['grupo modificador']).trim() : null,
            modificador,
            parseFloat(row['cantidad'] ?? 1) || 1,
            fechaCreacion,
            parseFiscal(row['cancelada']),
            linea,
          ]);
          modifInsertados++;
        } catch (_) { /* ON CONFLICT DO NOTHING */ }
      }
      debugLog.push(`--- Modificadores → ${rowsModif.length} filas leídas, ${modifInsertados} guardadas ---`);

      // ── PASO 4: ventas_pagos ───────────────────────────────────────────
      // Columnas norm: "id venta", "fecha pago", "medio de pago", "monto", "cancelado"
      let pagosInsertados = 0, pagosMixtos = 0;
      const pagosContar = {};
      // Dos débitos de $7.000 en el mismo segundo son dos pagos: se numeran como los
      // renglones de Adiciones para que la clave única no los junte. Ver migración 062.
      const lineasPago = new Map();

      for (const row of rowsPagos) {
        const posTicketId = parseInt(row['id venta']);
        const medioPago   = row['medio de pago'];
        const monto       = parseFloat(row['monto'] ?? 0);
        if (!posTicketId || isNaN(posTicketId) || !medioPago || isNaN(monto)) continue;

        const fechaPago  = parseExcelDate(row['fecha pago']);
        const ticketDbId = ticketIdMap[posTicketId] ?? null;
        const cancelado  = parseFiscal(row['cancelado']);

        pagosContar[posTicketId] = (pagosContar[posTicketId] || 0) + 1;
        const clavePago = `${posTicketId}|${medioPago.toString().trim()}|${monto}|${fechaPago?.getTime()}`;
        const linea     = lineasPago.get(clavePago) || 0;
        lineasPago.set(clavePago, linea + 1);

        try {
          await client.query(`
            INSERT INTO ventas_pagos (local_id, ticket_id, pos_ticket_id, medio_pago, monto, fecha_pago, cancelado, linea)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (local_id, pos_ticket_id, medio_pago, monto, fecha_pago, linea) DO NOTHING
          `, [local_id, ticketDbId, posTicketId, medioPago.toString().trim(), monto, fechaPago, cancelado, linea]);
          pagosInsertados++;
        } catch (_) {}
      }
      pagosMixtos = Object.values(pagosContar).filter(c => c > 1).length;

      // ── PASO 5: ventas_descuentos ──────────────────────────────────────
      // Columnas norm: "id venta", "valor", "porcentaje", "creacion descuento", "cancelado"
      let descInsertados = 0;
      let descTotalPesos = 0;
      const lineasDesc = new Map();

      for (const row of rowsDesc) {
        const posTicketId = parseInt(row['id venta']);
        if (!posTicketId || isNaN(posTicketId)) continue;

        const valor      = parseFloat(row['valor'] ?? 0) || null;
        const porcentaje = parseFloat(row['porcentaje'] ?? 0) || null;
        const fechaDesc  = parseExcelDate(row['creacion descuento']);
        const cancelado  = parseFiscal(row['cancelado']);
        const ticketDbId = ticketIdMap[posTicketId] ?? null;
        const claveDesc  = `${posTicketId}|${valor}|${porcentaje}|${fechaDesc?.getTime()}|${cancelado}`;
        const linea      = lineasDesc.get(claveDesc) || 0;
        lineasDesc.set(claveDesc, linea + 1);

        await client.query(`
          INSERT INTO ventas_descuentos (local_id, ticket_id, pos_ticket_id, valor, porcentaje, fecha_descuento, cancelado, linea)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
          ON CONFLICT (local_id, pos_ticket_id, valor, porcentaje, fecha_descuento, cancelado, linea)
          DO UPDATE SET ticket_id = COALESCE(ventas_descuentos.ticket_id, EXCLUDED.ticket_id)
        `, [local_id, ticketDbId, posTicketId, valor, porcentaje, fechaDesc, cancelado, linea]);
        descInsertados++;
        if (valor) descTotalPesos += Math.abs(valor);
      }

      // ── PASO 6: ventas_fiscales ────────────────────────────────────────
      // Columnas norm: "id venta", "creacion", "tipo doc", "letra doc", "n doc",
      // "condicion iva", "nombre cliente", "cuit cuil dni",
      // "total sin impuestos", "total iva", "total", "iva 10 5", "iva 21"
      let fiscalesInsertados = 0;

      for (const row of rowsFiscales) {
        const posTicketId = parseInt(row['id venta']);
        if (!posTicketId || isNaN(posTicketId)) continue;

        const numeroDoc  = row['n doc'];
        const ticketDbId = ticketIdMap[posTicketId] ?? null;

        try {
          await client.query(`
            INSERT INTO ventas_fiscales (
              local_id, ticket_id, pos_ticket_id,
              tipo_doc, letra_doc, numero_doc, condicion_iva,
              nombre_cliente, cuit_cliente,
              total_sin_impuestos, total_iva, total, iva_105, iva_21,
              fecha_creacion
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
            ON CONFLICT (local_id, pos_ticket_id, numero_doc) DO NOTHING
          `, [
            local_id, ticketDbId, posTicketId,
            row['tipo doc'] || null,
            row['letra doc'] || null,
            numeroDoc ? numeroDoc.toString().trim() : null,
            row['condicion iva'] || null,
            row['nombre cliente'] || null,
            row['cuit cuil dni'] || null,
            parseFloat(row['total sin impuestos'] ?? 0) || null,
            parseFloat(row['total iva'] ?? 0) || null,
            parseFloat(row['total'] ?? 0) || null,
            parseFloat(row['iva 10 5'] ?? 0) || null,
            parseFloat(row['iva 21'] ?? 0) || null,
            parseExcelDate(row['creacion']),
          ]);
          fiscalesInsertados++;
        } catch (_) {}
      }

      // ── Control: lo guardado tiene que ser exactamente lo del Excel ─────
      // Si algo se perdió o se duplicó (pasó con las horas de los .xlsx y con los pagos
      // idénticos), no se guarda nada y se dice qué no cuadra, en vez de dejar
      // números mal sin que nadie se entere.
      const esperado = {
        ventas_items:      rowsAdiciones.filter(r => parseInt(r['id venta']) && r['producto']).length,
        ventas_pagos:      rowsPagos.filter(r => parseInt(r['id venta']) && r['medio de pago']
                                                && !isNaN(parseFloat(r['monto'] ?? 0))).length,
        ventas_descuentos: rowsDesc.filter(r => parseInt(r['id venta'])).length,
      };
      const ETIQUETA = { ventas_items: 'productos', ventas_pagos: 'pagos', ventas_descuentos: 'descuentos' };
      const noCuadra = [];
      for (const [tabla, n] of Object.entries(esperado)) {
        const r = await client.query(
          `SELECT COUNT(*)::int AS n FROM ${tabla} WHERE local_id = $1 AND pos_ticket_id = ANY($2::int[])`,
          [local_id, idsVentas]);
        if (r.rows[0].n !== n) noCuadra.push(`${ETIQUETA[tabla]}: el Excel tiene ${n} y quedaron ${r.rows[0].n}`);
      }
      const rTot = await client.query(`
        SELECT COALESCE(SUM(total), 0) AS total FROM ventas_tickets
        WHERE local_id = $1 AND estado = 'cerrada' AND pos_id = ANY($2::int[])
      `, [local_id, Object.keys(ticketIdMap).map(Number)]);
      if (Math.round(Number(rTot.rows[0].total) * 100) !== Math.round(cerradasExcel * 100)) {
        noCuadra.push(`facturación: el Excel suma $${cerradasExcel} y quedó $${Number(rTot.rows[0].total)}`);
      }
      if (noCuadra.length) {
        throw new Error(`no cuadra con el Excel, no se guardó nada (${noCuadra.join('; ')})`);
      }
      debugLog.push('Control OK: productos, pagos, descuentos y facturación iguales al Excel');

      // Las ventas ficticias siguen en Fudo (Entre Dos las usa para una nota de crédito), así que
      // cada import las vuelve a traer como cerradas: se marcan de nuevo después del control.
      const ficticias = await marcarFicticias(client, local_id);
      if (ficticias) debugLog.push(`${ficticias} ventas ficticias marcadas (cliente "-")`);

      // ── Cálculos de resumen ────────────────────────────────────────────

      // Suma docenas desde la DB (incluye las del catálogo)
      const docDbRes = await client.query(`
        SELECT COALESCE(SUM(docenas_equivalentes), 0) AS total
        FROM ventas_items WHERE local_id = $1
      `, [local_id]);
      const docenasTotalesDB = parseFloat(docDbRes.rows[0].total);

      const adicionalesTotal = await client.query(`
        SELECT COUNT(*) AS cnt FROM ventas_items vi
        JOIN productos_catalogo pc ON pc.id = vi.producto_id
        WHERE vi.local_id = $1 AND pc.es_adicional = true
      `, [local_id]);

      await client.query('COMMIT');

      // El catálogo cambió: refrescamos el cache del maestro (recién ahora, para
      // no dejarlo sucio si la transacción se hubiera caído).
      await recargarMaestro().catch(err =>
        console.warn('[import] No se pudo refrescar el cache del maestro:', err.message));

      // ── Actualizar imports_log ─────────────────────────────────────────
      await pool.query(`
        UPDATE imports_log SET
          archivo_r2_key     = $1,
          filas_total        = $2,
          filas_insertadas   = $3,
          filas_actualizadas = $4,
          filas_error        = 0,
          status             = 'completado',
          error_detail       = $8,
          fecha_desde        = $5,
          fecha_hasta        = $6
        WHERE id = $7
      `, [
        r2Key,
        rowsVentas.length + rowsAdiciones.length + rowsPagos.length + rowsDesc.length + rowsFiscales.length,
        ticketsInsertados + itemsInsertados + pagosInsertados + descInsertados + fiscalesInsertados,
        ticketsActualizados,
        fechaDesde, fechaHasta, importId,
        tieneFiscales ? null : JSON.stringify({ warnings: ["Sin hoja 'ventas fiscales' en este Excel"] }),
      ]);

      // Con el Fudo adentro, ese día ya terminó: se levantan las alertas. En segundo
      // plano, para no hacer esperar al import.
      const { despuesDeImport } = require('../services/alertas');
      // El bot de Fudo (7 am) carga en silencio: los avisos salen a las 8 u 11 (routes/botFudo.js).
      despuesDeImport({ silencio: !!req.silencioAvisos }).catch(err => console.warn('[import] alertas:', err.message));

      return res.json({
        ok: true,
        data: {
          import_id: importId,
          tickets_insertados:          ticketsInsertados,
          tickets_actualizados:        ticketsActualizados,
          items_insertados:            itemsInsertados,
          items_cancelados_detectados: itemsCancelados,
          pagos_insertados:            pagosInsertados,
          pagos_multipago_count:       pagosMixtos,
          descuentos_insertados:       descInsertados,
          descuentos_total_pesos:      Math.round(descTotalPesos * 100) / 100,
          fiscales_insertados:         fiscalesInsertados,
          sin_datos_fiscales:          !tieneFiscales,
          productos_nuevos_catalogo:   productosNuevos,
          productos_pendientes:        pendientes,
          productos_pendientes_count:  pendientes.length,
          productos_sin_cafe:          pendientesCafeVendidos,
          productos_sin_cafe_count:    pendientesCafeVendidos.length,
          docenas_totales_periodo:     Math.round(docenasTotalesDB * 10000) / 10000,
          adicionales_total:           parseInt(adicionalesTotal.rows[0].cnt),
          fecha_desde:                 fechaDesde,
          fecha_hasta:                 fechaHasta,
          debug_columns:               debugColumns,
        },
      });

    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

  } catch (err) {
    console.error('[import]', err);
    await pool.query(
      "UPDATE imports_log SET status = 'error', error_detail = $1 WHERE id = $2",
      [JSON.stringify({ error: err.message }), importId]
    );
    return res.status(500).json({ ok: false, error: 'Error al procesar el archivo: ' + err.message });
  }
}

router.post('/import', requireAuth, upload.single('archivo'), importarVentas);

// ── DELETE /reset ─────────────────────────────────────────────────────────
// Borra ventas históricas para poder re-importar con el maestro de docenas.
// Query: local_id? desde? hasta? confirm=SI (obligatorio)

router.delete('/reset', requireAuth, async (req, res) => {
  const { local_id, desde, hasta, confirm } = req.query;

  if (confirm !== 'SI')
    return res.status(400).json({ ok: false, error: "Falta confirmación: agregá ?confirm=SI" });

  // WHERE dinámico para ventas_tickets (y subquery para tablas hijo)
  const conds  = [];
  const params = [];
  const addP   = (v) => { params.push(v); return `$${params.length}`; };

  if (local_id) conds.push(`local_id = ${addP(parseInt(local_id))}`);
  if (desde)    conds.push(`fecha >= ${addP(desde)}`);
  if (hasta)    conds.push(`fecha <= ${addP(hasta)}`);

  const ticketWhere = conds.length ? conds.join(' AND ') : 'TRUE';
  const subq        = `(SELECT id FROM ventas_tickets WHERE ${ticketWhere})`;

  const filtro = {
    local_id: local_id ? parseInt(local_id) : null,
    desde:    desde    || null,
    hasta:    hasta    || null,
  };

  console.log(`[VENTAS_RESET] Iniciando — filtro: ${JSON.stringify(filtro)}`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Orden FK inverso: hijos primero, cabeceras al final
    const rFisc = await client.query(`DELETE FROM ventas_fiscales   WHERE ticket_id IN ${subq}`, params);
    const rDesc = await client.query(`DELETE FROM ventas_descuentos WHERE ticket_id IN ${subq}`, params);
    const rPago = await client.query(`DELETE FROM ventas_pagos      WHERE ticket_id IN ${subq}`, params);
    const rItem = await client.query(`DELETE FROM ventas_items      WHERE ticket_id IN ${subq}`, params);
    const rTick = await client.query(`DELETE FROM ventas_tickets    WHERE ${ticketWhere}`,       params);

    await client.query('COMMIT');

    console.log(
      `[VENTAS_RESET] OK — tickets: ${rTick.rowCount}, items: ${rItem.rowCount}, ` +
      `pagos: ${rPago.rowCount}, descuentos: ${rDesc.rowCount}, fiscales: ${rFisc.rowCount}`
    );

    res.json({
      ok: true,
      data: {
        ventas_borradas:     rTick.rowCount,
        items_borrados:      rItem.rowCount,
        pagos_borrados:      rPago.rowCount,
        descuentos_borrados: rDesc.rowCount,
        fiscales_borrados:   rFisc.rowCount,
        filtro,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[VENTAS_RESET] Error — ROLLBACK:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    client.release();
  }
});

// ── PATCH /imports/cancelar-procesando ────────────────────────────────────
// Marca como 'error' todos los imports que quedaron en estado 'procesando'
// (ej. cuando el proceso murió antes de poder actualizarlos).

router.patch('/imports/cancelar-procesando', requireAuth, async (req, res) => {
  if (req.user?.rol !== 'admin') return res.status(403).json({ ok: false, error: 'Se requieren permisos de administrador' });
  try {
    const { rowCount } = await pool.query(`
      UPDATE imports_log
      SET status       = 'error',
          error_detail = $1
      WHERE status = 'procesando'
    `, [JSON.stringify({ error: 'Cancelado manualmente: import quedó trabado sin finalizar' })]);
    res.json({ ok: true, cancelados: rowCount });
  } catch (err) {
    console.error('[imports/cancelar-procesando]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /imports (historial) ───────────────────────────────────────────────

router.get('/imports', requireAuth, async (req, res) => {
  try {
    const { local_id } = req.query;
    const params = [];
    let where = '';
    if (local_id) { params.push(local_id); where = 'WHERE il.local_id = $1'; }

    const { rows } = await pool.query(`
      SELECT il.*, l.nombre AS local_nombre, u.nombre AS usuario_nombre
      FROM imports_log il
      JOIN locales l ON l.id = il.local_id
      LEFT JOIN usuarios u ON u.id = il.created_by
      ${where}
      ORDER BY il.created_at DESC
      LIMIT 200
    `, params);
    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error al obtener historial' });
  }
});

// ── GET / (listado paginado) ───────────────────────────────────────────────

router.get('/', requireAuth, async (req, res) => {
  try {
    const { local_id, desde, hasta, estado, fiscal, medio_pago, empleado_id, page = 1, limit = 50 } = req.query;

    const conditions = [];
    const params     = [];
    const p = (val) => { params.push(val); return `$${params.length}`; };

    if (local_id)   conditions.push(`vt.local_id = ${p(local_id)}`);
    if (desde)      conditions.push(`vt.fecha >= ${p(desde)}`);
    if (hasta)      conditions.push(`vt.fecha <= ${p(hasta)}`);
    if (estado)     conditions.push(`vt.estado = ${p(estado)}`);
    if (fiscal !== undefined && fiscal !== '') conditions.push(`vt.fiscal = ${p(fiscal === 'true')}`);
    if (medio_pago) conditions.push(`vt.medio_pago = ${p(medio_pago)}`);
    if (empleado_id) conditions.push(`vt.empleado_id = ${p(empleado_id)}`);

    const where  = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const offset = (Math.max(1, parseInt(page)) - 1) * parseInt(limit);

    const countRes = await pool.query(`SELECT COUNT(*) FROM ventas_tickets vt ${where}`, params);

    const dataParams = [...params, parseInt(limit), offset];
    const { rows } = await pool.query(`
      SELECT vt.*, l.nombre AS local_nombre, e.nombre AS empleado_nombre
      FROM ventas_tickets vt
      JOIN locales l ON l.id = vt.local_id
      LEFT JOIN empleados e ON e.id = vt.empleado_id
      ${where}
      ORDER BY vt.fecha DESC, vt.pos_id DESC
      LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}
    `, dataParams);

    res.json({
      ok: true,
      data: rows,
      meta: { total: parseInt(countRes.rows[0].count), page: parseInt(page), limit: parseInt(limit) },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error al obtener ventas' });
  }
});

// ── GET /resumen ───────────────────────────────────────────────────────────

router.get('/resumen', requireAuth, async (req, res) => {
  try {
    const { local_id, desde, hasta } = req.query;
    if (!local_id || !desde || !hasta)
      return res.status(400).json({ ok: false, error: 'local_id, desde y hasta son requeridos' });

    const [porDia, mixMedios, rankingEmp, totales] = await Promise.all([
      pool.query(`
        SELECT
          fecha,
          COUNT(*)    FILTER (WHERE estado = 'cerrada')                    AS tickets,
          SUM(total)  FILTER (WHERE estado = 'cerrada')                    AS ventas_brutas,
          SUM(total)  FILTER (WHERE estado = 'cerrada' AND fiscal = true)  AS ventas_fiscal,
          SUM(total)  FILTER (WHERE estado = 'cerrada' AND fiscal = false) AS ventas_no_fiscal,
          ROUND(AVG(total) FILTER (WHERE estado = 'cerrada'), 2)           AS ticket_promedio
        FROM ventas_tickets
        WHERE local_id = $1 AND fecha BETWEEN $2 AND $3
        GROUP BY fecha ORDER BY fecha
      `, [local_id, desde, hasta]),

      pool.query(`
        SELECT
          COALESCE(medio_pago, 'Sin especificar') AS medio_pago,
          COUNT(*)   AS tickets,
          SUM(total) AS total
        FROM ventas_tickets
        WHERE local_id = $1 AND fecha BETWEEN $2 AND $3 AND estado = 'cerrada'
        GROUP BY medio_pago ORDER BY total DESC NULLS LAST
      `, [local_id, desde, hasta]),

      pool.query(`
        SELECT
          vt.camarero_pos,
          e.nombre         AS empleado_nombre,
          COUNT(*)         AS tickets,
          SUM(vt.total)    AS total,
          ROUND(AVG(vt.total), 2) AS ticket_promedio
        FROM ventas_tickets vt
        LEFT JOIN empleados e ON e.id = vt.empleado_id
        WHERE vt.local_id = $1 AND vt.fecha BETWEEN $2 AND $3 AND vt.estado = 'cerrada'
          AND vt.camarero_pos IS NOT NULL AND vt.camarero_pos != ''
        GROUP BY vt.camarero_pos, e.nombre
        ORDER BY total DESC NULLS LAST
        LIMIT 15
      `, [local_id, desde, hasta]),

      pool.query(`
        SELECT
          COUNT(*)    FILTER (WHERE estado = 'cerrada')                    AS tickets_total,
          SUM(total)  FILTER (WHERE estado = 'cerrada')                    AS ventas_total,
          SUM(total)  FILTER (WHERE estado = 'cerrada' AND fiscal = true)  AS ventas_fiscal,
          SUM(total)  FILTER (WHERE estado = 'cerrada' AND fiscal = false) AS ventas_no_fiscal,
          ROUND(AVG(total) FILTER (WHERE estado = 'cerrada'), 2)           AS ticket_promedio
        FROM ventas_tickets
        WHERE local_id = $1 AND fecha BETWEEN $2 AND $3
      `, [local_id, desde, hasta]),
    ]);

    res.json({
      ok: true,
      data: {
        totales:           totales.rows[0],
        por_dia:           porDia.rows,
        mix_medios:        mixMedios.rows,
        ranking_empleados: rankingEmp.rows,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error al obtener resumen' });
  }
});

// ── GET /consolidado ───────────────────────────────────────────────────────

router.get('/consolidado', requireAuth, async (req, res) => {
  try {
    const { desde, hasta } = req.query;
    if (!desde || !hasta)
      return res.status(400).json({ ok: false, error: 'desde y hasta son requeridos' });

    const { rows } = await pool.query(`
      SELECT
        l.id                                                                   AS local_id,
        l.nombre                                                               AS local_nombre,
        l.codigo,
        l.tipo,
        COUNT(vt.id)    FILTER (WHERE vt.estado = 'cerrada')                   AS tickets,
        SUM(vt.total)   FILTER (WHERE vt.estado = 'cerrada')                   AS ventas_total,
        SUM(vt.total)   FILTER (WHERE vt.estado = 'cerrada' AND vt.fiscal = true)  AS ventas_fiscal,
        SUM(vt.total)   FILTER (WHERE vt.estado = 'cerrada' AND vt.fiscal = false) AS ventas_no_fiscal,
        ROUND(AVG(vt.total) FILTER (WHERE vt.estado = 'cerrada'), 2)           AS ticket_promedio
      FROM locales l
      LEFT JOIN ventas_tickets vt
        ON vt.local_id = l.id AND vt.fecha BETWEEN $1 AND $2
      WHERE l.activo = true
      GROUP BY l.id, l.nombre, l.codigo, l.tipo
      ORDER BY ventas_total DESC NULLS LAST
    `, [desde, hasta]);

    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error al obtener consolidado' });
  }
});

// ── GET /comparativo ──────────────────────────────────────────────────────

router.get('/comparativo', requireAuth, async (req, res) => {
  try {
    const { desde, hasta, agrupacion = 'dia' } = req.query;
    if (!desde || !hasta)
      return res.status(400).json({ ok: false, error: 'desde y hasta son requeridos' });

    const trunc = agrupacion === 'mes'    ? "DATE_TRUNC('month', fecha)"
                : agrupacion === 'semana' ? "DATE_TRUNC('week', fecha)"
                : 'fecha';

    const { rows } = await pool.query(`
      SELECT
        ${trunc}            AS periodo,
        l.id                AS local_id,
        l.nombre            AS local_nombre,
        l.codigo,
        COUNT(*)   FILTER (WHERE vt.estado = 'cerrada') AS tickets,
        SUM(total) FILTER (WHERE vt.estado = 'cerrada') AS ventas_total
      FROM ventas_tickets vt
      JOIN locales l ON l.id = vt.local_id
      WHERE vt.fecha BETWEEN $1 AND $2
      GROUP BY periodo, l.id, l.nombre, l.codigo
      ORDER BY periodo, l.id
    `, [desde, hasta]);

    res.json({ ok: true, data: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: 'Error al obtener comparativo' });
  }
});

// ── GET /descuentos-resumen ────────────────────────────────────────────────

router.get('/descuentos-resumen', requireAuth, async (req, res) => {
  const TZ = 'America/Argentina/Mendoza';
  try {
    const { local_id, desde: dq, hasta: hq } = req.query;
    if (!local_id) return res.status(400).json({ ok: false, error: 'local_id es requerido' });
    const desde = dq || new Date().toISOString().slice(0, 8) + '01';
    const hasta  = hq || new Date().toISOString().split('T')[0];

    const lr = await pool.query('SELECT id FROM locales WHERE id = $1 AND activo = true', [local_id]);
    if (!lr.rows.length) return res.status(404).json({ ok: false, error: 'Local no encontrado' });

    const params = [local_id, desde, hasta];
    const where  = `local_id = $1 AND DATE(fecha_descuento AT TIME ZONE '${TZ}') BETWEEN $2::date AND $3::date AND cancelado = false`;

    const [totRes, diaRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)                                                                     AS total_descuentos,
          COALESCE(SUM(ABS(valor)), 0)                                                AS monto_total,
          ROUND(AVG(porcentaje) FILTER (WHERE porcentaje IS NOT NULL AND porcentaje != 0), 2)
                                                                                      AS porcentaje_promedio,
          COUNT(*) FILTER (WHERE porcentaje IS NOT NULL AND porcentaje != 0)          AS descuentos_con_porcentaje,
          COUNT(*) FILTER (WHERE (porcentaje IS NULL OR porcentaje = 0) AND valor IS NOT NULL AND valor != 0)
                                                                                      AS descuentos_monto_fijo
        FROM ventas_descuentos
        WHERE ${where}
      `, params),

      pool.query(`
        SELECT
          DATE_TRUNC('day', fecha_descuento AT TIME ZONE '${TZ}')::date AS fecha,
          COUNT(*)                                                        AS descuentos,
          COALESCE(SUM(ABS(valor)), 0)                                   AS monto
        FROM ventas_descuentos
        WHERE ${where} AND fecha_descuento IS NOT NULL
        GROUP BY fecha
        ORDER BY fecha
      `, params),
    ]);

    const t = totRes.rows[0];
    res.json({
      ok: true,
      data: {
        total_descuentos:          Number(t.total_descuentos) || 0,
        monto_total:               Number(t.monto_total) || 0,
        porcentaje_promedio:       Number(t.porcentaje_promedio) || 0,
        descuentos_con_porcentaje: Number(t.descuentos_con_porcentaje) || 0,
        descuentos_monto_fijo:     Number(t.descuentos_monto_fijo) || 0,
        por_dia: diaRes.rows.map(r => ({
          fecha:      r.fecha,
          descuentos: Number(r.descuentos),
          monto:      Number(r.monto),
        })),
      },
    });
  } catch (err) {
    console.error('[ventas/descuentos-resumen]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /fiscales-resumen ──────────────────────────────────────────────────

router.get('/fiscales-resumen', requireAuth, async (req, res) => {
  const TZ = 'America/Argentina/Mendoza';
  try {
    const { local_id, desde: dq, hasta: hq } = req.query;
    if (!local_id) return res.status(400).json({ ok: false, error: 'local_id es requerido' });
    const desde = dq || new Date().toISOString().slice(0, 8) + '01';
    const hasta  = hq || new Date().toISOString().split('T')[0];

    const lr = await pool.query('SELECT id FROM locales WHERE id = $1 AND activo = true', [local_id]);
    if (!lr.rows.length) return res.status(404).json({ ok: false, error: 'Local no encontrado' });

    const params = [local_id, desde, hasta];

    const [fiscRes, tickRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*)                                                           AS total_comprobantes,
          COUNT(*)      FILTER (WHERE letra_doc = 'A')                      AS fa_count,
          COALESCE(SUM(total)     FILTER (WHERE letra_doc = 'A'), 0)        AS fa_monto,
          COALESCE(SUM(total_iva) FILTER (WHERE letra_doc = 'A'), 0)        AS fa_iva,
          COUNT(*)      FILTER (WHERE letra_doc = 'B')                      AS fb_count,
          COALESCE(SUM(total)     FILTER (WHERE letra_doc = 'B'), 0)        AS fb_monto,
          COALESCE(SUM(total_iva) FILTER (WHERE letra_doc = 'B'), 0)        AS fb_iva,
          COUNT(*)      FILTER (WHERE letra_doc NOT IN ('A','B') OR letra_doc IS NULL) AS otros_count,
          COALESCE(SUM(total) FILTER (WHERE letra_doc NOT IN ('A','B') OR letra_doc IS NULL), 0)
                                                                             AS otros_monto,
          COALESCE(SUM(total_iva), 0)                                        AS iva_total_periodo
        FROM ventas_fiscales
        WHERE local_id = $1
          AND DATE(fecha_creacion AT TIME ZONE '${TZ}') BETWEEN $2::date AND $3::date
      `, params),

      pool.query(`
        SELECT
          COALESCE(SUM(total) FILTER (WHERE fiscal = true  AND estado = 'cerrada'), 0) AS ventas_fiscal,
          COALESCE(SUM(total) FILTER (WHERE               estado = 'cerrada'), 0)      AS ventas_total
        FROM ventas_tickets
        WHERE local_id = $1 AND fecha BETWEEN $2::date AND $3::date
      `, params),
    ]);

    const f  = fiscRes.rows[0];
    const vt = tickRes.rows[0];
    const vTotal  = Number(vt.ventas_total)  || 0;
    const vFiscal = Number(vt.ventas_fiscal) || 0;

    res.json({
      ok: true,
      data: {
        total_comprobantes:   Number(f.total_comprobantes) || 0,
        facturas_a:           { count: Number(f.fa_count), monto_total: Number(f.fa_monto), iva_total: Number(f.fa_iva) },
        facturas_b:           { count: Number(f.fb_count), monto_total: Number(f.fb_monto), iva_total: Number(f.fb_iva) },
        otros:                { count: Number(f.otros_count), monto_total: Number(f.otros_monto) },
        monto_no_facturado:   Math.max(0, vTotal - vFiscal),
        porcentaje_facturado: vTotal > 0 ? Math.round(vFiscal / vTotal * 1000) / 10 : 0,
        iva_total_periodo:    Number(f.iva_total_periodo) || 0,
      },
    });
  } catch (err) {
    console.error('[ventas/fiscales-resumen]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ── GET /docenas ───────────────────────────────────────────────────────────
// Total de docenas vendidas por local + desglose por producto y mes.
// Query params: local_id (o local), desde, hasta (YYYY-MM-DD)

router.get('/docenas', requireAuth, async (req, res) => {
  try {
    const { local_id: lid, local, desde: dq, hasta: hq } = req.query;
    const local_id = lid || local;
    if (!local_id) return res.status(400).json({ ok: false, error: 'local_id es requerido' });

    const now   = new Date();
    const desde = dq || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const hasta  = hq || now.toISOString().slice(0, 10);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta))
      return res.status(400).json({ ok: false, error: 'Fechas inválidas (usar YYYY-MM-DD)' });

    const lr = await pool.query(
      'SELECT nombre FROM locales WHERE id = $1 AND activo = true',
      [parseInt(local_id)]
    );
    if (!lr.rows.length) return res.status(404).json({ ok: false, error: 'Local no encontrado' });

    const TZ     = 'America/Argentina/Mendoza';
    const params = [parseInt(local_id), desde, hasta];
    const WHERE  = `vi.local_id = $1 AND DATE(vi.fecha_creacion AT TIME ZONE '${TZ}') BETWEEN $2::date AND $3::date`;

    const [prodRes, mesRes, totRes] = await Promise.all([
      pool.query(`
        SELECT
          vi.producto_nombre_raw                                                     AS nombre,
          COALESCE(SUM(vi.cantidad)             FILTER (WHERE NOT vi.cancelada), 0)  AS unidades,
          COALESCE(SUM(vi.docenas_equivalentes) FILTER (WHERE NOT vi.cancelada), 0)  AS docenas
        FROM ventas_items vi
        WHERE ${WHERE}
        GROUP BY vi.producto_nombre_raw
        ORDER BY docenas DESC, unidades DESC
      `, params),

      pool.query(`
        SELECT
          TO_CHAR(DATE_TRUNC('month', vi.fecha_creacion AT TIME ZONE '${TZ}'), 'YYYY-MM') AS mes,
          COALESCE(SUM(vi.docenas_equivalentes) FILTER (WHERE NOT vi.cancelada), 0)        AS docenas
        FROM ventas_items vi
        WHERE ${WHERE} AND vi.fecha_creacion IS NOT NULL
        GROUP BY mes ORDER BY mes
      `, params),

      pool.query(`
        SELECT COALESCE(SUM(vi.docenas_equivalentes) FILTER (WHERE NOT vi.cancelada), 0) AS total
        FROM ventas_items vi WHERE ${WHERE}
      `, params),
    ]);

    const n = v => Number(v) || 0;

    const porProducto = prodRes.rows
      .filter(r => n(r.docenas) > 0)
      .map(r => ({
        nombre:   r.nombre,
        unidades: n(r.unidades),
        docenas:  Math.round(n(r.docenas) * 10000) / 10000,
      }));

    // Productos vendidos en el período que todavía no tienen docenas definidas.
    const noMatcheados = prodRes.rows
      .filter(r => !estaDefinido(r.nombre))
      .map(r => ({ nombre: r.nombre, unidades: n(r.unidades) }))
      .sort((a, b) => b.unidades - a.unidades);

    res.json({
      ok: true,
      data: {
        local:         lr.rows[0].nombre,
        periodo:       { desde, hasta },
        total_docenas: Math.round(n(totRes.rows[0].total) * 10000) / 10000,
        por_producto:  porProducto,
        por_mes:       mesRes.rows.map(r => ({
          mes:     r.mes,
          docenas: Math.round(n(r.docenas) * 10000) / 10000,
        })),
        no_matcheados: noMatcheados,
      },
    });
  } catch (err) {
    console.error('[ventas/docenas]', err);
    res.status(500).json({ ok: false, error: err.message });
  }
});

module.exports = router;
module.exports.importarVentas = importarVentas;
module.exports.upload = upload;
// Para los scripts de reparación, que releen los Excel guardados con la misma lógica.
module.exports.helpers = { parseExcelDate, parseFiscal, readSheetNorm, normalizeNombre, cruzarPersonas };

