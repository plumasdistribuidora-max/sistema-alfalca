import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';

// Centro de comando (Martín, 10/12/2026): "quiero ver mi conversación con Jarvis, cómo eso activa a Carlos y la
// pantalla real que ve Carlos". Tres columnas: la charla del grupo con Jarvis, la pantalla REAL del Chrome de Pato
// (en vivo o grabada) y los pasos que va dando el bot. Cada paso se puede corregir: la nota le llega a Jarvis.
// Solo la ve Martín (el backend también lo cierra). Ver backend/src/services/comando.js.

const NOMBRE_AGENTE = { jarvis: 'Jarvis', carlos: 'Carlos', analista: 'Analista' };
const SISTEMA = { santander: 'Santander', patagonia: 'Patagonia', icbc: 'ICBC', dux: 'Dux', fudo: 'Fudo', arca: 'ARCA',
  atm: 'ATM', mercadopago: 'Mercado Pago', google: 'Google' };
const quien = c => (c?.sistema === 'fudo' ? 'Walter' : c?.sistema === 'google' ? 'Rita' : NOMBRE_AGENTE[c?.agente] || c?.agente || 'Un bot');
const lugar = c => c?.nombre || SISTEMA[c?.sistema] || c?.sistema || 'un sistema';
const hora = d => (d ? new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) : '');
const horaCorta = d => (d ? new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : '');
const dur = (a, b) => {
  const s = Math.max(0, Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
};

const PASO = {
  pide: ['Pide', '#55585c'], entrando: ['Pato entra', '#8a6d1f'], adentro: ['Adentro', '#3f7d5c'],
  no_entro: ['No entró', '#b2392a'], pantalla: ['Pantalla', '#6b6e72'], va: ['Va a', '#55585c'], clic: ['Clic', '#e8553d'],
  escribe: ['Escribe', '#3f5e7a'], tecla: ['Tecla', '#3f5e7a'], toca: ['Toca', '#e8553d'], completa: ['Completa', '#3f5e7a'],
  lee: ['Lee', '#6b6e72'], foto: ['Foto', '#6b6e72'], baja: ['Baja', '#3f7d5c'], cerrada: ['Sale', '#55585c'],
};

// Las pantallas llegan con la llave del usuario: se bajan como blob (un <img src> no manda la llave).
const blobs = new Map();
async function urlCuadro(corrida, n) {
  const k = `${corrida}/${n}`;
  if (blobs.has(k)) return blobs.get(k);
  const r = await api.get(`/comando/cuadro/${corrida}/${n}`, { responseType: 'blob' });
  const u = URL.createObjectURL(r.data);
  blobs.set(k, u);
  if (blobs.size > 60) { const [k0, u0] = blobs.entries().next().value; URL.revokeObjectURL(u0); blobs.delete(k0); }
  return u;
}

function Punto({ color, vivo }) {
  return (
    <span className="relative inline-flex w-2.5 h-2.5 flex-shrink-0">
      {vivo && <span className="absolute inset-0 rounded-full animate-ping opacity-60 motion-reduce:hidden" style={{ background: color }} />}
      <span className="relative w-2.5 h-2.5 rounded-full" style={{ background: color }} />
    </span>
  );
}

// ── la charla con Jarvis ──
function Charla({ eventos, corridas, onVer }) {
  const caja = useRef(null);
  const [abierta, setAbierta] = useState(null);
  const resultados = useMemo(() => {
    const m = {};
    for (const e of eventos) if (e.tipo === 'resultado' && e.extra?.id) m[e.extra.id] = e;
    return m;
  }, [eventos]);
  const items = eventos.filter(e => (e.fuente === 'jarvis' && e.tipo !== 'resultado') || e.tipo === 'pide');
  useEffect(() => {
    const c = caja.current;
    if (c && c.scrollHeight - c.scrollTop - c.clientHeight < 220) c.scrollTop = c.scrollHeight;
  }, [items.length]);
  useEffect(() => { if (caja.current) caja.current.scrollTop = caja.current.scrollHeight; }, []);
  const corridaDe = at => corridas.find(c => {
    const d = new Date(c.inicio) - new Date(at);
    return d > -5000 && d < 180000;
  });

  return (
    <div ref={caja} className="flex-1 overflow-y-auto px-3 py-3 space-y-2 text-[14px]">
      {!items.length && <p className="text-sm text-ahg-text/50 text-center mt-8">Todavía no llegó nada de la charla.</p>}
      {items.map(e => {
        if (e.tipo === 'martin' || e.tipo === 'otro' || e.tipo === 'jarvis') {
          const mio = e.tipo === 'martin';
          return (
            <div key={e.id} className={`flex ${mio ? 'justify-end' : ''}`}>
              <div className={`max-w-[88%] rounded-2xl px-3 py-2 whitespace-pre-wrap break-words ${mio ? 'bg-ahg-primary text-white rounded-br-md' : 'bg-white border border-violet-200 rounded-bl-md'}`}>
                <span className={`block text-[11px] mb-0.5 ${mio ? 'text-white/70' : 'text-ahg-text/50'}`}>
                  {mio ? 'Vos' : e.tipo === 'jarvis' ? 'Jarvis' : e.extra?.usuario || 'Otro'} · {horaCorta(e.at)}
                </span>
                {e.texto}
                {e.extra?.archivos?.length > 0 && <span className="block text-[12px] mt-1 opacity-70">Adjuntó: {e.extra.archivos.join(', ')}</span>}
              </div>
            </div>
          );
        }
        if (e.tipo === 'herramienta') {
          const r = resultados[e.extra?.id];
          const c = /guardian|banco|consultar|fudo|dux|arca|icbc|patagonia|santander/i.test(e.texto) ? corridaDe(e.at) : null;
          const ab = abierta === e.id;
          return (
            <div key={e.id} className="text-[12.5px] text-ahg-text/70 pl-1">
              <button type="button" onClick={() => setAbierta(ab ? null : e.id)} className="text-left hover:text-ahg-text">
                <span className="text-ahg-text/40">{horaCorta(e.at)}</span> Jarvis usó <b className="font-semibold text-ahg-text">{e.texto}</b>
                {r?.extra?.error && <span className="text-red-700"> · falló</span>}
              </button>
              {c && (
                <button type="button" onClick={() => onVer(c.id)} className="ml-2 text-[#c2452f] font-medium hover:underline">
                  ver la pantalla →
                </button>
              )}
              {ab && (
                <div className="mt-1 rounded-lg bg-violet-50 border border-violet-200 p-2 text-[12px] break-words space-y-1">
                  {e.extra?.datos && e.extra.datos !== '{}' && <p><span className="text-ahg-text/50">Le pasó:</span> {e.extra.datos}</p>}
                  {r && <p><span className="text-ahg-text/50">Le devolvió:</span> {r.texto}</p>}
                </div>
              )}
            </div>
          );
        }
        if (e.tipo === 'pide') {
          return (
            <button key={e.id} type="button" onClick={() => onVer(e.corrida)}
                    className="w-full text-left text-[12.5px] rounded-lg border border-dashed border-violet-300 px-2.5 py-1.5 text-ahg-text/80 hover:bg-violet-50">
              <span className="text-ahg-text/40">{horaCorta(e.at)}</span> Pato abre {e.extra?.nombre || e.extra?.sistema} para {quien(e.extra)} · <span className="text-[#c2452f] font-medium">ver →</span>
            </button>
          );
        }
        if (e.tipo === 'piensa') {
          return <p key={e.id} className="text-[12.5px] italic text-ahg-text/50 line-clamp-3 pl-1">{e.texto}</p>;
        }
        return <p key={e.id} className="text-[12px] text-center text-ahg-text/45">{horaCorta(e.at)} · {e.texto}</p>;
      })}
    </div>
  );
}

// ── la pantalla ──
function Pantalla({ corrida, cuadro, clic, tapada, vacia }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let vivo = true;
    if (!corrida || !cuadro) { setSrc(null); return undefined; }
    urlCuadro(corrida, cuadro.n).then(u => vivo && setSrc(u)).catch(() => {});
    return () => { vivo = false; };
  }, [corrida, cuadro?.n]);
  const m = cuadro?.meta || {};
  const pos = clic && m.deviceWidth && m.deviceHeight
    ? { left: `${(clic.x / m.deviceWidth) * 100}%`, top: `${(clic.y / m.deviceHeight) * 100}%` } : null;

  if (tapada || !src) {
    return (
      <div className="aspect-[1366/900] w-full rounded-lg bg-[#26282a] grid place-items-center text-center px-6">
        <div className="text-white/80">
          {tapada ? (
            <>
              <p className="text-lg font-semibold text-white">Pato está entrando con la clave</p>
              <p className="text-sm mt-1">La pantalla queda tapada hasta que esté adentro.</p>
            </>
          ) : <p className="text-sm">{vacia || 'Sin pantalla para mostrar.'}</p>}
        </div>
      </div>
    );
  }
  return (
    <div className="relative w-full rounded-lg overflow-hidden border border-violet-200 bg-white">
      <img src={src} alt="Pantalla del bot" className="block w-full h-auto select-none" draggable={false} />
      {pos && (
        <span className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none" style={pos}>
          <span className="block w-9 h-9 rounded-full border-[3px] border-[#e8553d] bg-[#e8553d]/20 motion-safe:animate-ping" />
          <span className="absolute inset-0 m-auto w-3 h-3 rounded-full bg-[#e8553d]" />
        </span>
      )}
    </div>
  );
}

// ── los pasos del bot ──
function Pasos({ corrida, pasos, activo, onElegir, notas }) {
  const [abierto, setAbierto] = useState(null);
  const [txt, setTxt] = useState('');
  const [estado, setEstado] = useState({});
  const lista = useRef(null);
  useEffect(() => {
    const el = lista.current?.querySelector('[data-activo="1"]');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [activo]);

  async function mandar(eventoId) {
    if (!txt.trim()) return;
    setEstado(s => ({ ...s, [eventoId || 'general']: 'mandando' }));
    try {
      await api.post('/comando/nota', { corrida: corrida.id, evento_id: eventoId, texto: txt.trim() });
      setEstado(s => ({ ...s, [eventoId || 'general']: 'ok' }));
      setTxt(''); setAbierto(null);
    } catch {
      setEstado(s => ({ ...s, [eventoId || 'general']: 'error' }));
    }
  }
  const caja = id => (
    <div className="mt-2 space-y-2" onClick={e => e.stopPropagation()}>
      <textarea autoFocus value={txt} onChange={e => setTxt(e.target.value)} rows={3}
                placeholder="Qué tendría que hacer distinto. Ej.: que mire también la caja de ahorro."
                className="w-full rounded-lg border border-violet-300 px-2.5 py-2 text-[16px] md:text-sm focus:outline-none focus:ring-2 focus:ring-ahg-primary" />
      <div className="flex gap-2">
        <button type="button" onClick={() => mandar(id)} className="flex-1 min-h-[40px] rounded-lg bg-ahg-primary text-white text-sm font-medium">Mandar a Jarvis</button>
        <button type="button" onClick={() => { setAbierto(null); setTxt(''); }} className="min-h-[40px] px-3 rounded-lg border border-violet-300 text-sm">Cancelar</button>
      </div>
    </div>
  );
  const aviso = id => estado[id] === 'ok' ? <p className="text-[12px] text-[#3f7d5c] mt-1">Le llegó a Jarvis (por el buzón, en un minuto).</p>
    : estado[id] === 'error' ? <p className="text-[12px] text-red-700 mt-1">No se pudo mandar. Probá de nuevo.</p> : null;

  if (!corrida) return <p className="p-4 text-sm text-ahg-text/50">Elegí una corrida para ver sus pasos.</p>;
  return (
    <div ref={lista} className="flex-1 overflow-y-auto">
      <div className="px-3 py-2 border-b border-violet-200">
        {abierto === 'general' ? caja(null) : (
          <button type="button" onClick={() => { setAbierto('general'); setTxt(''); }}
                  className="w-full min-h-[40px] rounded-lg border border-violet-300 text-sm hover:bg-violet-50">
            Corregir todo el circuito
          </button>
        )}
        {aviso('general')}
        {notas?.length > 0 && <p className="text-[12px] text-ahg-text/55 mt-1">{notas.length} corrección{notas.length === 1 ? '' : 'es'} mandada{notas.length === 1 ? '' : 's'} sobre esta corrida.</p>}
      </div>
      <ol>
        {pasos.map(p => {
          const [et, col] = PASO[p.tipo] || [p.tipo, '#6b6e72'];
          const act = activo === p.id;
          return (
            <li key={p.id} data-activo={act ? '1' : '0'}
                className={`px-3 py-2 border-b border-violet-100 cursor-pointer ${act ? 'bg-[#e8553d]/10' : 'hover:bg-violet-50'}`}
                onClick={() => onElegir(p)}>
              <div className="flex items-baseline gap-2">
                <span className="text-[11.5px] tabular-nums text-ahg-text/45 w-[58px] flex-shrink-0">{hora(p.at)}</span>
                <span className="text-[11px] font-semibold uppercase-none px-1.5 rounded text-white flex-shrink-0" style={{ background: col }}>{et}</span>
              </div>
              <p className="text-[13.5px] leading-snug mt-0.5 break-words">{p.texto}</p>
              {act && p.extra?.codigo && (
                <details className="mt-1" onClick={e => e.stopPropagation()}>
                  <summary className="text-[12px] text-ahg-text/55 cursor-pointer">Ver la orden exacta</summary>
                  <pre className="text-[11px] bg-violet-50 rounded p-2 mt-1 whitespace-pre-wrap break-all">{p.extra.codigo}</pre>
                </details>
              )}
              {act && (abierto === p.id ? caja(p.id) : (
                <button type="button" onClick={e => { e.stopPropagation(); setAbierto(p.id); setTxt(''); }}
                        className="mt-1.5 text-[12.5px] font-medium text-[#c2452f] hover:underline">Este paso está mal: corregir</button>
              ))}
              {aviso(p.id)}
            </li>
          );
        })}
      </ol>
      {!pasos.length && <p className="p-4 text-sm text-ahg-text/50">Todavía no hay pasos.</p>}
    </div>
  );
}

export default function CentroComando() {
  const [eventos, setEventos] = useState([]);
  const [activa, setActiva] = useState(null);
  const [corridas, setCorridas] = useState([]);
  const [sel, setSel] = useState(null);           // null = en vivo
  const [det, setDet] = useState(null);           // corrida elegida, con pasos y cuadros
  const [i, setI] = useState(0);                  // cuadro que se ve en la grabación
  const [play, setPlay] = useState(false);
  const [elegido, setElegido] = useState(null);   // el paso que Martín tocó (manda sobre el que sale del cuadro)
  const [error, setError] = useState(null);
  const [vista, setVista] = useState('pantalla'); // en el teléfono: una columna por vez
  const desde = useRef(0);

  // En vivo: cada segundo lo nuevo (cada 5 si la pestaña no se ve).
  useEffect(() => {
    let parar = false, t;
    async function vuelta() {
      try {
        const r = (await api.get('/comando/vivo', { params: { desde: desde.current } })).data;
        if (r.eventos.length) setEventos(ev => [...ev, ...r.eventos].slice(-1500));
        desde.current = r.ultimo_id;
        setActiva(r.activa);
        setError(null);
      } catch (e) {
        setError(e.response?.status === 403 ? 'El Centro de comando es solo de Martín.' : 'Se cortó la conexión; reintento solo.');
      }
      if (!parar) t = setTimeout(vuelta, document.hidden ? 5000 : 1000);
    }
    vuelta();
    return () => { parar = true; clearTimeout(t); };
  }, []);

  const cargarCorridas = useCallback(() => api.get('/comando/corridas').then(r => setCorridas(r.data.corridas)).catch(() => {}), []);
  useEffect(() => { cargarCorridas(); const t = setInterval(cargarCorridas, 15000); return () => clearInterval(t); }, [cargarCorridas]);
  useEffect(() => { if (activa?.id && !corridas.some(c => c.id === activa.id)) cargarCorridas(); }, [activa?.id]); // eslint-disable-line

  // Grabación: la corrida elegida entera.
  useEffect(() => { if (play) setElegido(null); }, [play, i]);
  useEffect(() => {
    setPlay(false); setElegido(null);
    if (!sel) { setDet(null); return; }
    api.get(`/comando/corridas/${sel}`).then(r => { setDet(r.data.corrida); setI(0); }).catch(() => setDet(null));
  }, [sel]);
  useEffect(() => {
    if (!play || !det) return undefined;
    const t = setInterval(() => setI(x => {
      if (x >= det.cuadros.length - 1) { setPlay(false); return x; }
      return x + 1;
    }), 600);
    return () => clearInterval(t);
  }, [play, det]);

  // Si la corrida elegida está en vivo, se vuelve al modo en vivo.
  const enVivo = !sel || (activa && sel === activa.id);
  const mostrada = enVivo ? (activa || corridas[0] || null) : det;
  const pasosVivo = useMemo(() => eventos.filter(e => e.fuente === 'pato' && e.corrida === mostrada?.id), [eventos, mostrada?.id]);
  const [pasosViejos, setPasosViejos] = useState([]);
  useEffect(() => {
    // En vivo sin corrida abierta, la última corrida se muestra con sus pasos guardados.
    if (enVivo && !activa && corridas[0]) {
      api.get(`/comando/corridas/${corridas[0].id}`).then(r => setPasosViejos(r.data.corrida)).catch(() => {});
    }
  }, [enVivo, activa?.id, corridas[0]?.id]); // eslint-disable-line

  const pasos = enVivo ? (activa ? pasosVivo : pasosViejos?.eventos || []) : (det?.eventos || []);
  const cuadros = enVivo ? (activa ? null : pasosViejos?.cuadros || []) : (det?.cuadros || []);
  const cuadro = enVivo && activa ? activa.ultimo : cuadros?.[Math.min(i, (cuadros?.length || 1) - 1)] || (cuadros?.length ? cuadros[cuadros.length - 1] : null);
  const idPantalla = enVivo ? (activa?.id || pasosViejos?.id) : det?.id;

  // El paso que corresponde a lo que se ve: el último anterior al cuadro.
  const pasoActivo = useMemo(() => {
    if (!pasos.length) return null;
    if (elegido && pasos.some(p => p.id === elegido)) return elegido;
    if (enVivo && activa) return pasos[pasos.length - 1].id;
    if (!cuadro) return null;
    const lim = new Date(cuadro.at).getTime() + 999;
    let a = null;
    for (const p of pasos) if (new Date(p.at).getTime() <= lim) a = p.id;
    return a;
  }, [pasos, cuadro, enVivo, activa, elegido]);
  const clic = useMemo(() => {
    const p = pasos.find(x => x.id === pasoActivo);
    if (!p || p.tipo !== 'clic' || p.extra?.x == null) return null;
    if (enVivo && activa && Date.now() - new Date(p.at) > 4000) return null;
    return { x: p.extra.x, y: p.extra.y };
  }, [pasos, pasoActivo, enVivo, activa]);
  const ultimaPantalla = [...pasos].reverse().find(p => p.tipo === 'pantalla' || p.tipo === 'adentro');

  function elegirPaso(p) {
    if (enVivo && activa) return;
    if (enVivo && !activa && pasosViejos?.id) { setSel(pasosViejos.id); return; }
    const t = new Date(p.at).getTime();
    let k = 0;
    (cuadros || []).forEach((c, j) => { if (new Date(c.at).getTime() <= t + 1500) k = j; });
    setPlay(false); setI(k); setElegido(p.id);
  }
  const ver = id => { setSel(id); setVista('pantalla'); };

  const tapada = enVivo && activa && activa.estado === 'entrando' && !activa.ultimo;
  const estadoTxt = activa
    ? `${quien(activa)} está en ${lugar(activa)} · ${activa.tarea || ''} · hace ${dur(activa.inicio)}`
    : 'Ningún bot está adentro de un sistema ahora.';

  return (
    <div className="max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-3">
        <div>
          <h1 className="text-[28px] md:text-[34px] leading-tight font-bold tracking-tight text-ahg-text">Centro de comando</h1>
          <p className="text-[14.5px] text-ahg-text/60 flex items-center gap-2 mt-0.5">
            <Punto color={activa ? '#e8553d' : '#9a9c9e'} vivo={!!activa} />{estadoTxt}
          </p>
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>

      {/* Las corridas de hoy: cada vez que un bot entró a un sistema. */}
      <div className="flex gap-2 overflow-x-auto pb-2 mb-3">
        <button type="button" onClick={() => setSel(null)}
                className={`flex-shrink-0 min-h-[44px] px-3.5 rounded-xl border text-sm font-medium flex items-center gap-2 ${enVivo ? 'bg-ahg-primary text-white border-ahg-primary' : 'bg-white border-violet-300'}`}>
          <Punto color={activa ? '#e8553d' : '#9a9c9e'} vivo={!!activa} /> En vivo
        </button>
        {corridas.map(c => (
          <button key={c.id} type="button" onClick={() => ver(c.id)}
                  className={`flex-shrink-0 min-h-[44px] px-3 rounded-xl border text-left text-[12.5px] leading-tight ${sel === c.id ? 'border-ahg-text bg-violet-50' : 'bg-white border-violet-200 hover:border-violet-400'}`}>
            <span className="block font-semibold text-ahg-text">{quien(c)} · {lugar(c)}</span>
            <span className="text-ahg-text/55">
              {horaCorta(c.inicio)} · {c.fin ? dur(c.inicio, c.fin) : 'ahora'}
              {c.estado === 'no_entro' && <span className="text-red-700"> · no entró</span>}
            </span>
          </button>
        ))}
      </div>

      {/* En el teléfono, una columna por vez */}
      <div className="flex lg:hidden gap-1 mb-2 bg-violet-100 rounded-xl p-1">
        {[['charla', 'Charla'], ['pantalla', 'Pantalla'], ['pasos', 'Pasos']].map(([k, t]) => (
          <button key={k} type="button" onClick={() => setVista(k)}
                  className={`flex-1 min-h-[40px] rounded-lg text-sm font-medium ${vista === k ? 'bg-white shadow-sm' : 'text-ahg-text/60'}`}>{t}</button>
        ))}
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,330px)_minmax(0,1fr)_minmax(0,320px)]">
        <section className={`${vista === 'charla' ? 'flex' : 'hidden'} lg:flex flex-col bg-ahg-bg/60 border border-violet-200 rounded-xl h-[calc(100vh-260px)] min-h-[420px]`}>
          <h2 className="px-3 py-2 border-b border-violet-200 text-sm font-semibold">Tu charla con Jarvis</h2>
          <Charla eventos={eventos} corridas={corridas} onVer={ver} />
        </section>

        <section className={`${vista === 'pantalla' ? 'block' : 'hidden'} lg:block min-w-0`}>
          <div className="bg-white border border-violet-200 rounded-xl p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 mb-2">
              <h2 className="text-[15px] font-semibold">
                {mostrada ? <>Lo que ve {quien(mostrada)} en {lugar(mostrada)}</> : 'Pantalla'}
              </h2>
              <span className="text-[12.5px] text-ahg-text/55 truncate max-w-full">
                {ultimaPantalla?.extra?.url || ultimaPantalla?.texto?.replace(/^Pantalla: /, '') || ''}
              </span>
            </div>
            <Pantalla corrida={idPantalla} cuadro={cuadro} clic={clic} tapada={tapada}
                      vacia={!mostrada ? 'Cuando un bot entre a un banco o a un sistema, acá vas a ver su pantalla.' : 'Esta corrida no tiene pantallas grabadas.'} />
            {!(enVivo && activa) && cuadros?.length > 0 && (
              <div className="flex items-center gap-3 mt-3">
                <button type="button" onClick={() => { if (i >= cuadros.length - 1) setI(0); setPlay(p => !p); if (enVivo && pasosViejos?.id) setSel(pasosViejos.id); }}
                        className="min-h-[44px] px-4 rounded-lg bg-ahg-primary text-white text-sm font-medium flex-shrink-0">
                  {play ? 'Pausa' : 'Ver la grabación'}
                </button>
                <input type="range" min={0} max={cuadros.length - 1} value={Math.min(i, cuadros.length - 1)}
                       onChange={e => { setPlay(false); setElegido(null); setI(Number(e.target.value)); if (enVivo && pasosViejos?.id) setSel(pasosViejos.id); }}
                       className="flex-1 accent-[#e8553d] h-11" aria-label="Momento de la grabación" />
                <span className="text-[12.5px] tabular-nums text-ahg-text/55 flex-shrink-0">{hora(cuadro?.at)}</span>
              </div>
            )}
            {mostrada && (
              <p className="text-[12.5px] text-ahg-text/55 mt-2">
                {quien(mostrada)} pidió «{mostrada.tarea || '?'}» a las {hora(mostrada.inicio)}
                {mostrada.fin ? ` · duró ${dur(mostrada.inicio, mostrada.fin)}` : ''} · solo mirar: desde acá no se puede tocar el sistema.
              </p>
            )}
          </div>
        </section>

        <section className={`${vista === 'pasos' ? 'flex' : 'hidden'} lg:flex flex-col bg-white border border-violet-200 rounded-xl h-[calc(100vh-260px)] min-h-[420px]`}>
          <h2 className="px-3 py-2 border-b border-violet-200 text-sm font-semibold">Qué va haciendo, paso a paso</h2>
          <Pasos corrida={mostrada} pasos={pasos} activo={pasoActivo} onElegir={elegirPaso}
                 notas={enVivo ? pasosViejos?.notas : det?.notas} />
        </section>
      </div>
    </div>
  );
}
