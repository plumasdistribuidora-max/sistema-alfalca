// Traduce a criollo lo que hace un bot adentro de un sistema (Centro de comando).
// Pato anota la orden tal cual (la "orden exacta" que manda el bot al Chrome); acá se la lee como la leería una
// persona: "Busca «Saldos y movimientos»", "Pasa a la página siguiente", "Cierra un cartel si aparece"…
// Así se ve el camino que eligió el bot y dónde da vueltas.

const deJs = s => {
  try { return JSON.parse(`"${s.replace(/"/g, '\\"')}"`); } catch { return s; }
};
const limpiarRe = s => deJs(s).replace(/^\^|\$$/g, '').replace(/\\s\*|\\s\+/g, ' ').replace(/\\/g, '').trim();

// "empresas.santander.com.ar/cheques/echeq/recibidos#/echeq/recibidos" → "Cheques › Echeq › Recibidos"
export function nombrePantalla(url) {
  if (!url) return '';
  const sinHost = String(url).replace(/^https?:\/\//, '').replace(/^[^/#]*/, '');
  const [ruta, hash] = sinHost.split('#');
  const partes = (hash && hash.length > 2 ? hash : ruta).split(/[/?&=]/)
    .filter(x => x && !/^\d+$/.test(x) && x.length < 40 && !/^(empresas|home|index\.\w+)$/i.test(x));
  const uniq = partes.filter((x, i) => x !== partes[i - 1]);
  if (!uniq.length) return 'Inicio';
  return uniq.slice(-3).map(x => x.replace(/[-_]/g, ' ').replace(/^./, c => c.toUpperCase())).join(' › ');
}

export function describir(e) {
  const c = e.extra?.codigo || '';
  const t = e.texto || '';
  if (e.tipo === 'pantalla') return { txt: `Llega a ${nombrePantalla(t.replace(/^Pantalla: /, ''))}`, clase: 'pantalla' };
  if (e.tipo === 'va') return { txt: `Va directo a ${nombrePantalla(t.replace(/^Va a /, ''))}`, clase: 'va' };
  if (e.tipo === 'clic') return { txt: 'Hace clic', clase: 'clic' };
  if (e.tipo === 'escribe') return { txt: t, clase: 'escribe' };
  if (e.tipo === 'tecla') return { txt: t, clase: 'escribe' };
  if (e.tipo === 'pide') return { txt: 'Pide permiso a Pato para entrar', clase: 'pato' };
  if (e.tipo === 'entrando') return { txt: 'Pato entra con la clave (pantalla tapada)', clase: 'pato' };
  if (e.tipo === 'adentro') return { txt: 'Pato confirmó que está adentro y le pasa el control', clase: 'pato' };
  if (e.tipo === 'no_entro') return { txt: t, clase: 'mal' };
  if (e.tipo === 'cerrada') return { txt: t.replace(/^Sesión cerrada/, 'Sale del sistema'), clase: 'pato' };
  if (e.tipo === 'foto') return { txt: 'Saca una foto de la pantalla', clase: 'lee' };
  if (e.tipo === 'baja') return { txt: t, clase: 'lee' };
  if (!c) return { txt: t, clase: e.tipo };

  let m;
  if ((m = /location\.href\s*=\s*['"`]([^'"`]+)/.exec(c))) return { txt: `Va directo a ${nombrePantalla(m[1])}`, clase: 'va' };
  if (/siguiente|next/i.test(c) && /click\(/.test(c)) return { txt: 'Pasa a la página siguiente', clase: 'toca', grupo: 'siguiente' };
  if ((m = /textContent\.trim\(\)\s*===\s*['"`]([^'"`]+)/.exec(c)) && /click\(/.test(c)) return { txt: `Cierra el cartel «${m[1]}»`, clase: 'toca' };
  if (/modalOverlay|x cerrar/i.test(c)) return { txt: 'Se fija si hay un cartel para cerrar', clase: 'lee', grupo: 'cartel' };
  if (/companies-dropdown/.test(c)) return { txt: 'Mira qué empresa está elegida', clase: 'lee' };
  if ((m = /new RegExp\(\s*(["'])(.+?)\1/.exec(c))) return { txt: `Busca «${limpiarRe(m[2])}»`, clase: 'busca', objetivo: limpiarRe(m[2]) };
  if ((m = /querySelector\(\s*['"`]#?([^'"`]+)['"`]\).*getBoundingClientRect/.exec(c))) {
    const n = /burger|menu/i.test(m[1]) ? 'el menú' : `«${m[1]}»`;
    return { txt: `Busca dónde está ${n}`, clase: 'busca', objetivo: n };
  }
  if ((m = /^\s*\/(.+?)\/\.test\(document\.body\.innerText\)/.exec(c))) {
    return { txt: `Se fija si la pantalla dice «${limpiarRe(m[1]).replace(/\[\.\]/g, '.')}»`, clase: 'lee' };
  }
  if (/tbody tr.*\.length\s*>/.test(c)) return { txt: 'Espera que cargue la tabla', clase: 'lee', grupo: 'espera-tabla' };
  if (/tbody tr/.test(c) && /\.map\(/.test(c)) return { txt: 'Copia la tabla', clase: 'lee', grupo: 'tabla' };
  if (/table tbody tr td/.test(c)) return { txt: 'Revisa la primera fila de la tabla', clase: 'lee' };
  if (/^\s*document\.body\.innerText\s*$/.test(c)) return { txt: 'Copia todo el texto de la pantalla', clase: 'lee' };
  if (/\.click\(/.test(c)) return { txt: t.replace(/^Toca/, 'Toca'), clase: 'toca' };
  if (/\.value\s*=/.test(c)) return { txt: t, clase: 'escribe' };
  return { txt: t.replace(/^Lee la pantalla/, 'Mira la pantalla'), clase: 'lee' };
}

// Los pasos de una corrida en criollo: junta "Busca X" + "Hace clic" en "Hace clic en X" y las repeticiones
// seguidas en una sola línea con ×N. Cada paso guarda los eventos originales (para la hora y la corrección).
export function pasosLegibles(eventos) {
  const out = [];
  for (const e of eventos) {
    const d = describir(e);
    const prev = out[out.length - 1];
    if (d.clase === 'clic' && prev?.clase === 'busca' && new Date(e.at) - new Date(prev.at) < 8000) {
      prev.txt = `Hace clic en ${prev.objetivo?.startsWith('el ') || prev.objetivo?.startsWith('«') ? prev.objetivo : `«${prev.objetivo}»`}`;
      prev.clase = 'clic'; prev.x = e.extra?.x; prev.y = e.extra?.y; prev.eventos.push(e); prev.id = e.id; prev.at = e.at;
      continue;
    }
    // Copiar la tabla y pasar de página, una y otra vez: un solo paso con la cantidad de páginas.
    const deTabla = d.grupo === 'tabla' || d.grupo === 'siguiente' || d.txt === 'Revisa la primera fila de la tabla';
    if (deTabla && prev?.grupo === 'paginado') {
      if (d.grupo === 'siguiente') prev.paginas++;
      prev.txt = prev.paginas ? `Copia la tabla página por página (${prev.paginas + 1} páginas)` : 'Copia la tabla';
      prev.eventos.push(e); prev.hasta = e.at; continue;
    }
    if (d.grupo === 'tabla') {
      out.push({ ...d, grupo: 'paginado', paginas: 0, id: e.id, at: e.at, veces: 1, eventos: [e] });
      continue;
    }
    if (prev && prev.txt === d.txt && d.clase !== 'clic') { prev.veces++; prev.eventos.push(e); prev.hasta = e.at; continue; }
    out.push({ ...d, id: e.id, at: e.at, veces: 1, eventos: [e], x: e.extra?.x, y: e.extra?.y });
  }
  return out;
}

// El camino: cada lugar al que llegó (una pantalla nueva o un botón del menú que tocó), cuánto se quedó y cuántas
// páginas copió ahí. "vez" cuenta las veces que volvió al mismo lugar: ahí están las vueltas.
export function camino(pasos, fin) {
  const paradas = [];
  for (const p of pasos) {
    let nombre = null;
    if (p.clase === 'pantalla') nombre = p.txt.replace(/^Llega a /, '');
    else if (p.clase === 'clic' && /^Hace clic en «/.test(p.txt)) nombre = p.txt.replace(/^Hace clic en «|»$/g, '');
    if (nombre) {
      const ult = paradas[paradas.length - 1];
      if (ult && ult.nombre === nombre) continue;
      paradas.push({ nombre, desde: p.at, id: p.id, paginas: 0, pantalla: p.clase === 'pantalla' });
      continue;
    }
    if (!paradas.length && p.clase !== 'pato') paradas.push({ nombre: 'Inicio', desde: p.at, id: p.id, paginas: 0, pantalla: true });
    const t = paradas[paradas.length - 1];
    if (t && p.grupo === 'paginado') t.paginas += p.paginas + 1;
  }
  const vistas = {};
  paradas.forEach((t, i) => {
    t.hasta = paradas[i + 1]?.desde || fin || t.desde;
    t.seg = Math.max(0, Math.round((new Date(t.hasta) - new Date(t.desde)) / 1000));
    vistas[t.nombre] = (vistas[t.nombre] || 0) + 1;
    t.vez = vistas[t.nombre];
  });
  paradas.forEach(t => { t.total = vistas[t.nombre]; });
  return paradas;
}
