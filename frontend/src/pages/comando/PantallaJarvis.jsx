import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

// La pantalla propia de Jarvis (Martín, 10/12/2026: "yo quiero que todo lo que le pida abra una pantalla; si Jarvis es
// un bot, que abra una pantalla"). No es un navegador: se dibuja con lo que Jarvis REALMENTE consultó y leyó (el relé
// manda cada herramienta con su entrada y su resultado). Datos de Alfalca/Plumas → la tabla que leyó; Google → la
// búsqueda y sus resultados; una página → lo que sacó de ella; un compañero (Walter, Rita, Dux…) → qué le pidió y qué
// le contestó.

const NO_SE_MUESTRA = new Set(['comando_responder', 'reply', 'react', 'edit_message', 'download_attachment', 'ToolSearch',
  'TodoWrite', 'Skill']);

const EQUIPO = [
  [/^walter_/, 'Walter', 'tareas de Alfalca', '#5fd3c0'],
  [/^rita_/, 'Rita', 'reseñas de Google', '#f0b44c'],
  [/^(carlos_|cobrador_|cobranzas_)/, 'Carlos', 'cobranzas', '#ff8a6b'],
  [/^(guardian_|banco_)/, 'Pato', 'bancos', '#9b8cff'],
  [/^arca_/, 'Javier', 'ARCA', '#7cc0ff'],
  [/^dux_/, 'Dux', 'el sistema de Plumas', '#8fb3ff'],
  [/^cashflow_/, 'Caja', 'cheques y caja de Tomako', '#c9a26b'],
  [/^ines_/, 'Inés', 'la biblioteca', '#e08bd0'],
  [/^lola_/, 'Lola', 'Instagram de Plumas', '#f28fb0'],
  [/^manana_/, 'Tu mañana', 'la página de la mañana', '#9b8cff'],
  [/^comando_/, 'Centro de comando', 'grabaciones y circuitos', '#9b8cff'],
];
const TABLAS = { ventas_tickets: 'ventas', ventas_items: 'productos vendidos', locales: 'locales', tareas: 'tareas',
  productos: 'productos', maestro_docenas: 'docenas por producto', turnos: 'turnos', empleados: 'personas',
  compras: 'compras', gastos: 'gastos', parametros: 'parámetros' };

function parsear(txt) {
  if (txt == null) return null;
  let x = txt;
  for (let i = 0; i < 3 && typeof x === 'string'; i++) {
    const t = x.trim();
    if (!/^[[{]/.test(t)) break;
    try { x = JSON.parse(t.replace(/\n\[(Hay más|El resultado).*$/s, '')); } catch { break; }
  }
  if (x && !Array.isArray(x) && typeof x === 'object' && 'result' in x) return parsear(x.result);
  return x;
}

// Las herramientas del conector devuelven {"result": "…"}: se muestra solo el texto.
function limpio(t) {
  if (t == null) return '';
  const x = parsear(t);
  return typeof x === 'string' ? x : String(t);
}

const humano = n => n.replace(/^mcp__\w+?__/, '').replace(/_/g, ' ');
const dominio = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

export function describirHerramienta(nombre, entrada = {}) {
  const sql = entrada?.sql || '';
  if (nombre === 'consultar_alfalca' || nombre === 'consultar_plumas') {
    const tablas = [...new Set([...sql.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_.]*)/gi)].map(m => m[1].split('.').pop().toLowerCase()))];
    const lindas = tablas.map(t => TABLAS[t] || t.replace(/_/g, ' '));
    const fechas = [...new Set(sql.match(/\d{4}-\d{2}-\d{2}/g) || [])].map(f => f.split('-').reverse().slice(0, 2).join('/'));
    const sis = nombre === 'consultar_alfalca' ? 'Alfalca' : 'Plumas';
    return { tipo: 'datos', sis, chips: [...lindas.slice(0, 4), ...fechas.slice(0, 3)],
      titulo: `Busca en ${sis}${lindas.length ? `: ${lindas.slice(0, 3).join(', ')}` : ''}` };
  }
  if (nombre === 'WebSearch') return { tipo: 'web', titulo: `Busca en Google «${entrada.query || ''}»` };
  if (nombre === 'WebFetch' || ((nombre === 'Agent' || nombre === 'Task') && /web-fetch|https?:\/\//.test(JSON.stringify(entrada)))) {
    const url = entrada.url || (JSON.stringify(entrada).match(/https?:\/\/[^\s"\\)]+/) || [''])[0];
    return { tipo: 'pagina', url, titulo: url ? `Lee la página ${dominio(url)}` : 'Lee una página de internet' };
  }
  if (nombre === 'Read') return { tipo: 'archivo', titulo: `Lee ${String(entrada.file_path || '').split('/').pop() || 'un archivo'}` };
  if (nombre === 'Grep' || nombre === 'Glob') return { tipo: 'archivo', titulo: 'Busca en sus notas' };
  if (nombre === 'Bash') return { tipo: 'otro', titulo: 'Usa la terminal del servidor' };
  for (const [re, quien, de, color] of EQUIPO) {
    if (re.test(nombre)) return { tipo: 'equipo', quien, de, color, titulo: `Le pide a ${quien}: ${humano(nombre.replace(re, ''))}` };
  }
  return { tipo: 'otro', titulo: `Usa ${humano(nombre)}` };
}

const fmt = v => {
  if (v == null) return '';
  if (typeof v === 'number') return v.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(v).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' });
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v).toLocaleString('es-AR', { maximumFractionDigits: 2 });
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};
const esNum = v => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16);

function Datos({ paso }) {
  const filas = Array.isArray(paso.datos) ? paso.datos : null;
  const cols = filas?.length ? Object.keys(filas[0] || {}).slice(0, 8) : [];
  const muestra = filas ? filas.slice(0, 40) : [];
  return (
    <div className="pj-sis">
      <div className="pj-menu"><b>{paso.d.sis === 'Plumas' ? 'plumas' : 'alfalca'}</b><span>Lo que Jarvis está leyendo</span></div>
      <div className="pj-cuerpo">
        <div className="pj-chips">{paso.d.chips.map((c, i) => <span key={i} style={{ animationDelay: `${i * 120}ms` }}>{c}</span>)}</div>
        {paso.error && <p className="pj-err">La base contestó con un error: {String(paso.res).slice(0, 300)}</p>}
        {!paso.listo && <p className="pj-espera">Esperando lo que contesta la base…</p>}
        {filas && !filas.length && <p className="pj-espera">No encontró nada con esa búsqueda.</p>}
        {muestra.length > 0 && (
          <div className="pj-tabla">
            <table>
              <thead><tr>{cols.map(c => <th key={c} className={esNum(muestra[0][c]) ? 'n' : ''}>{c.replace(/_/g, ' ')}</th>)}</tr></thead>
              <tbody>
                {muestra.map((f, i) => (
                  <tr key={i} style={{ animationDelay: `${Math.min(i, 20) * 70}ms` }} data-foco={i === muestra.length - 1 ? '' : undefined}>
                    {cols.map(c => <td key={c} className={esNum(f[c]) ? 'n' : ''}>{fmt(f[c])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {filas.length > muestra.length && <p className="pj-mas">… y {filas.length - muestra.length} filas más</p>}
          </div>
        )}
        {paso.listo && !filas && !paso.error && <pre className="pj-texto">{String(paso.res).slice(0, 3000)}</pre>}
        {paso.entrada?.sql && <details className="pj-sql"><summary>Ver la consulta exacta</summary><pre>{paso.entrada.sql}</pre></details>}
      </div>
    </div>
  );
}

function Web({ paso, leidas }) {
  const res = String(paso.res || '');
  let links = [];
  const m = res.match(/Links:\s*(\[.*?\])\s*(?:\n|$)/s);
  if (m) { try { links = JSON.parse(m[1]); } catch { links = []; } }
  return (
    <div className="pj-goo">
      <div className="pj-buscador" data-foco={links.length ? undefined : ''}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#777" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
        <span>{paso.entrada?.query}</span>
      </div>
      {!paso.listo && <p className="pj-espera claro">Buscando…</p>}
      <div className="pj-res">
        {links.slice(0, 8).map((l, i) => {
          const leida = leidas.has(l.url);
          return (
            <div key={i} className={leida ? 'mira' : ''} style={{ animationDelay: `${i * 90}ms` }} data-foco={leida || (!leidas.size && i === 0) ? '' : undefined}>
              <small>{dominio(l.url)}</small><a href={l.url} target="_blank" rel="noreferrer">{l.title}</a>
              {leida && <em>la abrió</em>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Pagina({ paso }) {
  return (
    <div className="pj-pag">
      <div className="pj-url">{paso.d.url || 'página de internet'}</div>
      {!paso.listo ? <p className="pj-espera claro">Abriendo la página…</p> : (
        <div className="pj-leido" data-foco="">
          <b>LO QUE SACÓ DE LA PÁGINA</b>
          <p>{String(paso.res).slice(0, 2500)}</p>
        </div>
      )}
    </div>
  );
}

function Equipo({ paso }) {
  const d = paso.d;
  const ent = Object.entries(paso.entrada || {}).filter(([, v]) => v !== '' && v != null).slice(0, 6);
  return (
    <div className="pj-mesa">
      <div className={`pj-comp ${paso.listo ? 'ok' : 'act'}`} data-foco="">
        <h4><i style={{ background: d.color || '#8b8e93' }}>{(d.quien || 'J')[0]}</i>{d.quien || 'Herramienta'}<span>{d.de}</span>
          <em>{paso.listo ? (paso.error ? 'falló' : '✓ contestó') : 'preguntando…'}</em></h4>
        {ent.length > 0 && <div className="pj-pide">Le pide: {ent.map(([k, v]) => <span key={k}><b>{k.replace(/_/g, ' ')}</b> {fmt(v).slice(0, 160)}</span>)}</div>}
        {paso.listo && <pre className={`pj-texto ${paso.error ? 'err' : ''}`}>{String(paso.res).slice(0, 2500)}</pre>}
      </div>
    </div>
  );
}

function Lienzo({ paso, leidas }) {
  const caja = useRef(null);
  const [pos, setPos] = useState(null);
  useLayoutEffect(() => {
    const c = caja.current; if (!c) return undefined;
    const ubicar = () => {
      const f = c.querySelectorAll('[data-foco]'); const el = f[f.length - 1];
      if (!el) { setPos(null); return; }
      const a = c.getBoundingClientRect(), b = el.getBoundingClientRect();
      setPos({ left: Math.min(b.left - a.left + Math.min(b.width / 2, 70), a.width - 30), top: Math.min(b.top - a.top + Math.min(b.height / 2, 18), a.height - 30) });
    };
    ubicar();
    const t = setTimeout(ubicar, 900);
    return () => clearTimeout(t);
  }, [paso.id, paso.listo]);
  const oscuro = paso.d.tipo === 'equipo' || paso.d.tipo === 'otro' || paso.d.tipo === 'archivo';
  return (
    <div ref={caja} className={`pj-lienzo ${oscuro ? 'oscuro' : ''}`} key={paso.id}>
      {paso.d.tipo === 'datos' && <Datos paso={paso} />}
      {paso.d.tipo === 'web' && <Web paso={paso} leidas={leidas} />}
      {paso.d.tipo === 'pagina' && <Pagina paso={paso} />}
      {oscuro && <Equipo paso={paso} />}
      {pos && (
        <div className="pj-cur" style={pos}>
          <svg viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.3-3.4-6.7L4 20z" fill="#9b8cff" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg>
          <b>Jarvis</b>
        </div>
      )}
    </div>
  );
}

const reloj = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export default function PantallaJarvis({ eventos, desde, esperando, onCerrar }) {
  const pasos = useMemo(() => {
    const res = {};
    for (const e of eventos) if (e.tipo === 'resultado' && e.extra?.id) res[e.extra.id] = e;
    return eventos.filter(e => e.tipo === 'herramienta' && e.id > desde && !NO_SE_MUESTRA.has(e.texto)).map(e => {
      const r = res[e.extra?.id];
      let entrada = e.extra?.entrada;
      if (!entrada) { try { entrada = JSON.parse(e.extra?.datos || '{}'); } catch { entrada = {}; } }
      const texto = r ? (r.extra?.completo ?? r.texto) : null;
      return { id: e.id, at: e.at, nombre: e.texto, entrada, d: describirHerramienta(e.texto, entrada), listo: !!r,
        error: !!r?.extra?.error || /^(ERROR|NO SE GUARDÓ)/.test(limpio(texto)), res: limpio(texto), datos: r ? parsear(texto) : null, fin: r?.at };
    });
  }, [eventos, desde]);
  const [sel, setSel] = useState(null);
  useEffect(() => { setSel(null); }, [desde]);
  const [ahora, setAhora] = useState(Date.now());
  const vivo = esperando || pasos.some(p => !p.listo);
  useEffect(() => { if (!vivo) return undefined; const t = setInterval(() => setAhora(Date.now()), 1000); return () => clearInterval(t); }, [vivo]);
  if (!pasos.length) return null;
  const actual = pasos.find(p => p.id === sel) || pasos[pasos.length - 1];
  const ult = pasos[pasos.length - 1];
  const dur = ((vivo ? ahora : new Date(ult.fin || ult.at).getTime()) - new Date(pasos[0].at).getTime()) / 1000;
  const leidas = new Set(pasos.filter(p => p.d.tipo === 'pagina' && p.d.url).map(p => p.d.url));

  return (
    <div className={`pj ${vivo ? 'trabaja' : ''}`}>
      <div className="cc-ph">
        <div className="cc-orbe chico" aria-hidden="true"><span /><span /><span /></div>
        <b>Jarvis</b>
        <span className="cc-ph-d">{pasos.length} paso{pasos.length > 1 ? 's' : ''}</span>
        <span className="cc-reloj">{reloj(dur)}</span>
        <span className={`cc-vivo ${vivo ? '' : 'fin'}`}>{vivo ? 'EN VIVO' : 'TERMINÓ'}</span>
        <button type="button" className="pj-x" onClick={onCerrar} aria-label="Cerrar la pantalla de Jarvis">×</button>
      </div>
      <div className="pj-pasos">
        {pasos.map(p => (
          <button key={p.id} type="button" onClick={() => setSel(p.id === ult.id ? null : p.id)}
                  className={p.id === actual.id ? 'act' : p.listo ? (p.error ? 'mal' : 'ok') : ''} title={p.d.titulo}>{p.d.titulo}</button>
        ))}
        {sel && <button type="button" className="pj-seguir" onClick={() => setSel(null)}>Volver a lo último</button>}
      </div>
      <Lienzo paso={actual} leidas={leidas} />
      <div className="cc-sub">
        <em style={{ background: '#9b8cff' }} className={vivo ? 'late' : ''} />
        <p key={actual.id}>{actual.d.titulo}{!actual.listo ? '…' : ''}</p>
      </div>
    </div>
  );
}
