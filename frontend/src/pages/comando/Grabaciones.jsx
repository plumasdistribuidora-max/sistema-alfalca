import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../api';
import { pasosLegibles, camino as armarCamino } from './describir';

// Grabaciones del Centro de comando (Martín, 10/12/2026; desde la v2 es la página de las grabaciones). Lo principal es la pantalla: el monitor grande con lo que ve el bot, su
// cursor moviéndose a donde hace clic y un subtítulo con lo que está haciendo, en criollo. Debajo, el camino que
// eligió (cada lugar al que fue, marcando cuando vuelve al mismo: ahí están las vueltas). Al costado, los pasos y la
// charla con Jarvis. Todo se puede volver a ver como un video. Solo la ve Martín (el backend también lo cierra).

const NOMBRE_AGENTE = { jarvis: 'Jarvis', carlos: 'Carlos', analista: 'Analista' };
const SISTEMA = { santander: 'Santander', patagonia: 'Patagonia', icbc: 'ICBC', dux: 'Dux', fudo: 'Fudo', arca: 'ARCA',
  atm: 'ATM', mercadopago: 'Mercado Pago', google: 'Google' };
const quien = c => (c?.sistema === 'fudo' ? 'Walter' : c?.sistema === 'google' ? 'Rita' : NOMBRE_AGENTE[c?.agente] || c?.agente || 'El bot');
const lugar = c => c?.nombre || SISTEMA[c?.sistema] || c?.sistema || 'un sistema';
const ms = d => new Date(d).getTime();
const hora = (d, seg = true) => (d ? new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', ...(seg ? { second: '2-digit' } : {}), hourCycle: 'h23' }) : '');
const reloj = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const COLOR = { pato: '#8b8e93', clic: '#ff5a3c', toca: '#ff5a3c', busca: '#f0b44c', lee: '#5fa8d3', escribe: '#b48cf0',
  pantalla: '#4cc38a', va: '#4cc38a', mal: '#ff5a3c' };
const CORAL = '#ff5a3c';

// Las pantallas llegan con la llave del usuario: se bajan como blob (un <img src> no manda la llave).
const blobs = new Map();
function urlCuadro(corrida, n) {
  const k = `${corrida}/${n}`;
  if (!blobs.has(k)) {
    blobs.set(k, api.get(`/comando/cuadro/${corrida}/${n}`, { responseType: 'blob' }).then(r => URL.createObjectURL(r.data)));
    if (blobs.size > 150) { const [k0, p0] = blobs.entries().next().value; blobs.delete(k0); p0.then(u => URL.revokeObjectURL(u)).catch(() => {}); }
  }
  return blobs.get(k);
}

// ── el monitor ──
function Monitor({ corrida, cuadro, siguientes, paso, cursor, vivo, tapada, titulo, url, pie }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let ok = true;
    if (!corrida || !cuadro) { setSrc(null); return undefined; }
    // Se cambia recién cuando la imagen nueva está lista: así no parpadea.
    urlCuadro(corrida, cuadro.n).then(u => { const im = new Image(); im.src = u; return im.decode().then(() => ok && setSrc(u)); }).catch(() => {});
    (siguientes || []).forEach(c => urlCuadro(corrida, c.n).catch(() => {}));
    return () => { ok = false; };
  }, [corrida, cuadro?.n]); // eslint-disable-line
  const m = cuadro?.meta || {};
  const pos = cursor && m.deviceWidth ? { left: `${(cursor.x / m.deviceWidth) * 100}%`, top: `${(cursor.y / (m.deviceHeight || 900)) * 100}%` } : null;
  const clic = paso?.clase === 'clic' && cursor?.id === paso.id;

  return (
    <div className="rounded-2xl bg-[#0b0c0d] ring-1 ring-white/10 shadow-[0_30px_80px_-30px_rgba(0,0,0,.8)] overflow-hidden">
      <div className="flex items-center gap-3 px-4 h-11 border-b border-white/10">
        {vivo
          ? <span className="flex items-center gap-1.5 text-[11.5px] font-bold tracking-wide text-white bg-[#e5322d] rounded px-2 py-0.5"><span className="w-1.5 h-1.5 rounded-full bg-white motion-safe:animate-pulse" />EN VIVO</span>
          : <span className="text-[11.5px] font-semibold text-white/60 bg-white/10 rounded px-2 py-0.5">GRABACIÓN</span>}
        <span className="text-[14px] font-semibold text-white truncate">{titulo}</span>
        <span className="ml-auto text-[12.5px] text-white/45 truncate hidden sm:block">{url}</span>
      </div>
      <div className="relative bg-[#1a1b1d]">
        {src && !tapada
          ? <img src={src} alt="Pantalla del bot" className="block w-full h-auto select-none" draggable={false} />
          : (
            <div className="aspect-[1366/860] grid place-items-center text-center px-6">
              {tapada ? (
                <div>
                  <div className="mx-auto mb-4 w-14 h-14 rounded-full border-2 border-white/20 grid place-items-center">
                    <svg viewBox="0 0 24 24" className="w-6 h-6 text-white/70" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
                  </div>
                  <p className="text-[20px] font-semibold text-white">Pato está entrando con la clave</p>
                  <p className="text-[14px] text-white/55 mt-1">La pantalla queda tapada hasta que esté adentro.</p>
                </div>
              ) : <p className="text-[15px] text-white/50 max-w-sm">{pie}</p>}
            </div>
          )}
        {src && !tapada && pos && (
          <div className="absolute pointer-events-none transition-[left,top] duration-700 ease-[cubic-bezier(.2,.7,.2,1)] motion-reduce:transition-none" style={pos}>
            {clic && <span key={paso.id} className="absolute -left-6 -top-6 w-12 h-12 rounded-full border-[3px] motion-safe:animate-ping" style={{ borderColor: CORAL }} />}
            <svg viewBox="0 0 24 24" className="w-7 h-7 -ml-[3px] -mt-[2px] drop-shadow-[0_2px_4px_rgba(0,0,0,.5)]"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.3-3.4-6.7L4 20z" fill={CORAL} stroke="white" strokeWidth="1.5" strokeLinejoin="round" /></svg>
          </div>
        )}
      </div>
      <div className="flex items-start gap-3 px-4 py-3 min-h-[64px] border-t border-white/10 bg-[#111214]">
        {paso ? (
          <>
            <span className="mt-1.5 w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: COLOR[paso.clase] || '#8b8e93' }} />
            <p className="flex-1 text-[18px] md:text-[20px] leading-snug font-medium text-white">
              {paso.txt}{paso.veces > 1 && <span className="text-white/50"> ×{paso.veces}</span>}
            </p>
            <span className="text-[12.5px] tabular-nums text-white/45 mt-1.5 flex-shrink-0">{hora(paso.at)}</span>
          </>
        ) : <p className="text-[15px] text-white/45">Esperando que el bot haga algo…</p>}
      </div>
    </div>
  );
}

// ── el camino: dónde fue y dónde volvió ──
function Camino({ paradas, activa, onIr, resumen }) {
  const caja = useRef(null);
  useEffect(() => {
    const c = caja.current, el = c?.querySelector('[data-activa="1"]');
    if (el) c.scrollTo({ left: el.offsetLeft - c.clientWidth / 2 + el.offsetWidth / 2, behavior: 'smooth' });
  }, [activa]);
  if (!paradas.length) return null;
  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-2">
        <h2 className="text-[15px] font-semibold text-white">El camino que eligió</h2>
        <p className="text-[13px] text-white/55">{resumen}</p>
      </div>
      <div ref={caja} className="relative flex items-stretch overflow-x-auto pb-2">
        {paradas.map((p, k) => {
          const repetida = p.total > 1;
          const act = activa === k;
          return (
            <div key={`${p.id}-${k}`} className="flex items-center flex-shrink-0">
              {k > 0 && <span className="w-5 h-[2px] bg-white/15" />}
              <button type="button" data-activa={act ? '1' : '0'} onClick={() => onIr(p.desde)}
                      className={`text-left rounded-xl px-3 py-2 min-h-[56px] border transition-colors ${act ? 'border-[#ff5a3c] bg-[#ff5a3c]/15' : repetida ? 'border-[#f0b44c]/50 bg-[#f0b44c]/10 hover:bg-[#f0b44c]/20' : 'border-white/10 bg-white/[.04] hover:bg-white/10'}`}>
                <span className="block text-[13.5px] font-semibold text-white whitespace-nowrap max-w-[220px] truncate">
                  {p.pantalla ? '' : '› '}{p.nombre}
                </span>
                <span className="block text-[11.5px] text-white/55 whitespace-nowrap">
                  {reloj(p.seg)}{p.paginas > 1 ? ` · ${p.paginas} páginas` : ''}
                  {repetida && <span className="text-[#f0b44c] font-semibold"> · {p.vez}.ª de {p.total} veces</span>}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── los pasos ──
function Pasos({ pasos, activo, onIr, corrida, notas }) {
  const lista = useRef(null);
  const [abierto, setAbierto] = useState(null);
  const [txt, setTxt] = useState('');
  const [estado, setEstado] = useState({});
  useEffect(() => {
    const c = lista.current, el = c?.querySelector('[data-activo="1"]');
    if (!el) return;
    const arriba = el.offsetTop, abajo = arriba + el.offsetHeight;
    if (arriba < c.scrollTop || abajo > c.scrollTop + c.clientHeight) c.scrollTo({ top: arriba - c.clientHeight / 3 });
  }, [activo]);
  async function mandar(id) {
    if (!txt.trim()) return;
    const ev = pasos.find(p => p.id === id);
    setEstado(s => ({ ...s, [id || 'g']: 'mandando' }));
    try {
      await api.post('/comando/nota', { corrida: corrida.id, evento_id: id, texto: ev ? `${txt.trim()}\n(El paso, en criollo: «${ev.txt}»)` : txt.trim() });
      setEstado(s => ({ ...s, [id || 'g']: 'ok' })); setTxt(''); setAbierto(null);
    } catch { setEstado(s => ({ ...s, [id || 'g']: 'error' })); }
  }
  const caja = id => (
    <div className="mt-2 space-y-2" onClick={e => e.stopPropagation()}>
      <textarea autoFocus value={txt} onChange={e => setTxt(e.target.value)} rows={3}
                placeholder="Qué tendría que hacer distinto. Ej.: no pases por Créditos, andá directo a Cheques."
                className="w-full rounded-lg bg-[#0b0c0d] border border-white/20 text-white placeholder-white/35 px-2.5 py-2 text-[16px] md:text-sm focus:outline-none focus:ring-2 focus:ring-[#ff5a3c]" />
      <div className="flex gap-2">
        <button type="button" onClick={() => mandar(id)} className="flex-1 min-h-[40px] rounded-lg bg-[#ff5a3c] text-white text-sm font-semibold">Mandar a Jarvis</button>
        <button type="button" onClick={() => { setAbierto(null); setTxt(''); }} className="min-h-[40px] px-3 rounded-lg border border-white/20 text-sm text-white/80">Cancelar</button>
      </div>
    </div>
  );
  const aviso = id => estado[id] === 'ok' ? <p className="text-[12px] text-[#4cc38a] mt-1">Le llegó a Jarvis (por el buzón, en un minuto).</p>
    : estado[id] === 'error' ? <p className="text-[12px] text-[#ff5a3c] mt-1">No se pudo mandar. Probá de nuevo.</p> : null;

  if (!corrida) return <p className="p-4 text-sm text-white/50">Cuando un bot entre a un sistema, acá aparece qué va haciendo.</p>;
  return (
    <div ref={lista} className="relative flex-1 overflow-y-auto">
      <div className="p-3 border-b border-white/10">
        {abierto === 'g' ? caja(null) : (
          <button type="button" onClick={() => { setAbierto('g'); setTxt(''); }}
                  className="w-full min-h-[40px] rounded-lg border border-white/20 text-sm text-white/85 hover:bg-white/5">Corregir todo el camino</button>
        )}
        {aviso('g')}
        {notas?.length > 0 && <p className="text-[12px] text-white/45 mt-1.5">Ya mandaste {notas.length} corrección{notas.length === 1 ? '' : 'es'} sobre esta corrida.</p>}
      </div>
      <ol className="py-1">
        {pasos.map(p => {
          const act = activo === p.id;
          return (
            <li key={p.id} data-activo={act ? '1' : '0'} onClick={() => onIr(p.at)}
                className={`relative pl-8 pr-3 py-2 cursor-pointer ${act ? 'bg-white/[.07]' : 'hover:bg-white/[.04]'}`}>
              <span className="absolute left-3 top-[14px] w-2 h-2 rounded-full" style={{ background: COLOR[p.clase] || '#8b8e93' }} />
              <div className="flex items-baseline gap-2">
                <p className={`flex-1 text-[13.5px] leading-snug ${act ? 'text-white font-medium' : 'text-white/75'}`}>
                  {p.txt}{p.veces > 1 && <span className="text-[#f0b44c] font-semibold"> ×{p.veces}</span>}
                </p>
                <span className="text-[11px] tabular-nums text-white/35 flex-shrink-0">{hora(p.at)}</span>
              </div>
              {act && p.eventos[0]?.extra?.codigo && (
                <details className="mt-1" onClick={e => e.stopPropagation()}>
                  <summary className="text-[11.5px] text-white/40 cursor-pointer">La orden exacta que mandó</summary>
                  <pre className="text-[11px] text-white/70 bg-black/40 rounded p-2 mt-1 whitespace-pre-wrap break-all">{p.eventos.map(e => e.extra?.codigo).filter(Boolean).slice(0, 2).join('\n\n')}</pre>
                </details>
              )}
              {act && (abierto === p.id ? caja(p.id) : (
                <button type="button" onClick={e => { e.stopPropagation(); setAbierto(p.id); setTxt(''); }}
                        className="mt-1 text-[12.5px] font-semibold text-[#ff5a3c] hover:underline">Este paso está mal: corregir</button>
              ))}
              {aviso(p.id)}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ── la charla con Jarvis ──
function Charla({ eventos, onVer }) {
  const caja = useRef(null);
  const resultados = useMemo(() => {
    const m = {};
    for (const e of eventos) if (e.tipo === 'resultado' && e.extra?.id) m[e.extra.id] = e;
    return m;
  }, [eventos]);
  const items = eventos.filter(e => ['martin', 'otro', 'jarvis', 'herramienta', 'aviso'].includes(e.tipo) || e.tipo === 'pide');
  useEffect(() => { const c = caja.current; if (c) c.scrollTop = c.scrollHeight; }, [items.length]);
  return (
    <div ref={caja} className="flex-1 overflow-y-auto p-3 space-y-2">
      {items.map(e => {
        if (['martin', 'otro', 'jarvis'].includes(e.tipo)) {
          const mio = e.tipo === 'martin';
          return (
            <div key={e.id} className={`flex ${mio ? 'justify-end' : ''}`}>
              <div className={`max-w-[90%] rounded-2xl px-3 py-2 text-[13.5px] whitespace-pre-wrap break-words ${mio ? 'bg-[#ff5a3c] text-white rounded-br-md' : 'bg-white/[.08] text-white/90 rounded-bl-md'}`}>
                <span className={`block text-[11px] mb-0.5 ${mio ? 'text-white/75' : 'text-white/45'}`}>{mio ? 'Vos' : e.tipo === 'jarvis' ? 'Jarvis' : e.extra?.usuario || 'Otro'} · {hora(e.at, false)}</span>
                {e.texto}
              </div>
            </div>
          );
        }
        if (e.tipo === 'pide') {
          return (
            <button key={e.id} type="button" onClick={() => onVer(e.corrida)}
                    className="w-full text-left text-[12.5px] rounded-lg border border-[#ff5a3c]/40 px-2.5 py-1.5 text-white/80 hover:bg-[#ff5a3c]/10">
              {hora(e.at, false)} · {quien(e.extra)} entra a {e.extra?.nombre || e.extra?.sistema} <span className="text-[#ff5a3c] font-semibold">ver la pantalla →</span>
            </button>
          );
        }
        if (e.tipo === 'herramienta') {
          const r = resultados[e.extra?.id];
          return (
            <details key={e.id} className="text-[12px] text-white/50 pl-1">
              <summary className="cursor-pointer hover:text-white/80">{hora(e.at, false)} · Jarvis usó <b className="text-white/80">{e.texto}</b>{r?.extra?.error && <span className="text-[#ff5a3c]"> · falló</span>}</summary>
              <div className="mt-1 rounded bg-black/40 p-2 break-words space-y-1">
                {e.extra?.datos && e.extra.datos !== '{}' && <p>Le pasó: {e.extra.datos}</p>}
                {r && <p>Le devolvió: {r.texto}</p>}
              </div>
            </details>
          );
        }
        return <p key={e.id} className="text-[11.5px] text-center text-white/35 line-clamp-2">{hora(e.at, false)} · {e.texto}</p>;
      })}
      {!items.length && <p className="text-sm text-white/45 text-center mt-8">Todavía no llegó nada de la charla.</p>}
    </div>
  );
}

export default function Grabaciones() {
  const [params] = useSearchParams();
  const [eventos, setEventos] = useState([]);
  const [activa, setActiva] = useState(null);
  const [corridas, setCorridas] = useState([]);
  const [sel, setSel] = useState(params.get('corrida') || null);         // corrida elegida; null = la que está en vivo (o la última)
  const [det, setDet] = useState(null);         // la corrida grabada, con sus eventos y cuadros
  const [t, setT] = useState(null);             // el momento que se está mirando de la grabación (ms)
  const [play, setPlay] = useState(false);
  const [vel, setVel] = useState(2);
  const [lado, setLado] = useState('pasos');
  const [error, setError] = useState(null);
  const desde = useRef(0);

  // En vivo: lo nuevo cada 0,4 s (cada 5 s si la pestaña no se ve).
  useEffect(() => {
    let parar = false, tm;
    async function vuelta() {
      try {
        const r = (await api.get('/comando/vivo', { params: { desde: desde.current } })).data;
        if (r.eventos.length) setEventos(ev => [...ev, ...r.eventos].slice(-3000));
        desde.current = r.ultimo_id;
        setActiva(r.activa);
        setError(null);
      } catch (e) {
        setError(e.response?.status === 403 ? 'El Centro de comando es solo de Martín.' : 'Se cortó la conexión; reintento solo.');
      }
      if (!parar) tm = setTimeout(vuelta, document.hidden ? 5000 : 400);
    }
    vuelta();
    return () => { parar = true; clearTimeout(tm); };
  }, []);

  const cargarCorridas = useCallback(() => api.get('/comando/corridas').then(r => setCorridas(r.data.corridas)).catch(() => {}), []);
  useEffect(() => { cargarCorridas(); const x = setInterval(cargarCorridas, 15000); return () => clearInterval(x); }, [cargarCorridas]);
  useEffect(() => { if (activa?.id) cargarCorridas(); }, [activa?.id]); // eslint-disable-line

  const enVivo = !sel && !!activa;
  const idGrab = sel || (!activa ? corridas[0]?.id : null);
  useEffect(() => {
    setPlay(false);
    if (!idGrab) { setDet(null); return; }
    api.get(`/comando/corridas/${idGrab}`).then(r => {
      const c = r.data.corrida;
      setDet(c);
      setT(c.cuadros.length ? ms(c.cuadros[0].at) : ms(c.inicio));
    }).catch(() => setDet(null));
  }, [idGrab]);

  const corrida = enVivo ? activa : det;
  const evsCorrida = useMemo(() => (enVivo ? eventos.filter(e => e.fuente === 'pato' && e.corrida === activa.id) : det?.eventos || []),
    [enVivo, eventos, activa?.id, det]); // eslint-disable-line
  const pasos = useMemo(() => pasosLegibles(evsCorrida), [evsCorrida]);
  const cuadros = det?.cuadros || [];
  const fin = corrida?.fin || (pasos.length ? pasos[pasos.length - 1].hasta || pasos[pasos.length - 1].at : null);
  const inicio = cuadros.length ? ms(cuadros[0].at) : corrida ? ms(corrida.inicio) : 0;
  const finMs = fin ? Math.max(ms(fin), cuadros.length ? ms(cuadros[cuadros.length - 1].at) : 0) : inicio;

  // Reproducción a velocidad real (×vel): avanza el reloj de la grabación.
  useEffect(() => {
    if (!play || enVivo) return undefined;
    let ult = performance.now(), id;
    const paso = ahora => {
      setT(x => {
        const n = (x ?? inicio) + (ahora - ult) * vel;
        if (n >= finMs) { setPlay(false); return finMs; }
        return n;
      });
      ult = ahora; id = requestAnimationFrame(paso);
    };
    id = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(id);
  }, [play, vel, enVivo, inicio, finMs]);

  const ahora = enVivo ? Date.now() : (t ?? inicio);
  const iCuadro = useMemo(() => {
    let k = -1;
    for (let j = 0; j < cuadros.length; j++) { if (ms(cuadros[j].at) <= ahora + 200) k = j; else break; }
    return k < 0 && cuadros.length ? 0 : k;
  }, [cuadros, ahora]);
  const cuadro = enVivo ? activa?.ultimo : cuadros[iCuadro];
  const iPaso = useMemo(() => {
    if (enVivo) return pasos.length - 1;
    let k = -1;
    for (let j = 0; j < pasos.length; j++) { if (ms(pasos[j].at) <= ahora + 300) k = j; else break; }
    return k;
  }, [pasos, ahora, enVivo]);
  const paso = pasos[iPaso] || null;
  // El cursor del bot: el último lugar donde hizo clic hasta este momento.
  const cursor = useMemo(() => {
    for (let j = iPaso; j >= 0; j--) if (pasos[j]?.x != null) return { x: pasos[j].x, y: pasos[j].y, id: pasos[j].id };
    return null;
  }, [pasos, iPaso]);
  const paradas = useMemo(() => armarCamino(pasos, fin), [pasos, fin]);
  const iParada = useMemo(() => { let k = -1; paradas.forEach((p, j) => { if (ms(p.desde) <= ahora + 300) k = j; }); return k; }, [paradas, ahora]);
  const resumen = useMemo(() => {
    if (!paradas.length || !corrida) return '';
    const rep = Object.entries(paradas.reduce((a, p) => ({ ...a, [p.nombre]: p.total }), {})).filter(([, n]) => n > 1)
      .sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, v]) => `${v} veces a ${n}`);
    const pags = paradas.reduce((s, p) => s + (p.paginas || 0), 0);
    return [`${reloj((finMs - ms(corrida.inicio)) / 1000)} en total`, `${paradas.length} paradas`,
      rep.length ? `volvió ${rep.join(', ')}` : 'sin volver atrás', pags ? `${pags} páginas de tablas` : null].filter(Boolean).join(' · ');
  }, [paradas, corrida, finMs]);
  const ultPantalla = [...pasos.slice(0, iPaso + 1)].reverse().find(p => p.clase === 'pantalla');
  const tapada = enVivo && activa.estado === 'entrando' && !activa.ultimo;

  const ir = at => { setPlay(false); if (enVivo && activa) setSel(activa.id); setT(ms(at)); };
  const ver = id => { setSel(id); setLado('pasos'); };

  return (
    <div className="-m-4 md:-m-6 min-h-[calc(100%+2rem)] md:min-h-[calc(100%+3rem)] bg-[#141517] text-white px-3 py-4 md:px-6 md:py-5">
      <div className="max-w-[1600px] mx-auto">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4">
          <Link to="/comando" className="text-[13.5px] text-white/60 hover:text-white">← Centro de comando</Link>
          <h1 className="text-[22px] md:text-[26px] font-bold tracking-tight">Grabaciones</h1>
          <span className="flex items-center gap-2 text-[13.5px] text-white/65">
            <span className={`w-2 h-2 rounded-full ${activa ? 'bg-[#e5322d] motion-safe:animate-pulse' : 'bg-white/30'}`} />
            {activa ? `${quien(activa)} está en ${lugar(activa)} ahora` : 'Ningún bot está adentro de un sistema'}
          </span>
          {error && <span className="text-[13px] text-[#ff5a3c]">{error}</span>}
        </div>

        <div className="flex gap-2 overflow-x-auto pb-3 mb-1">
          <button type="button" onClick={() => setSel(null)}
                  className={`flex-shrink-0 min-h-[44px] px-4 rounded-xl text-[13.5px] font-semibold flex items-center gap-2 ${!sel ? 'bg-white text-[#141517]' : 'bg-white/[.06] text-white/80 hover:bg-white/10'}`}>
            <span className={`w-2 h-2 rounded-full ${activa ? 'bg-[#e5322d]' : 'bg-current opacity-40'}`} />{activa ? 'En vivo' : 'Lo último'}
          </button>
          {corridas.map(c => (
            <button key={c.id} type="button" onClick={() => ver(c.id)}
                    className={`flex-shrink-0 min-h-[44px] px-3 rounded-xl text-left text-[12.5px] leading-tight ${sel === c.id ? 'bg-white text-[#141517]' : 'bg-white/[.06] text-white hover:bg-white/10'}`}>
              <span className="block font-semibold">{quien(c)} · {lugar(c)}</span>
              <span className="opacity-60">{hora(c.inicio, false)} · {c.fin ? reloj((ms(c.fin) - ms(c.inicio)) / 1000) : 'ahora'}{c.estado === 'no_entro' ? ' · no entró' : ''}</span>
            </button>
          ))}
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0">
            <Monitor corrida={corrida?.id} cuadro={cuadro} siguientes={cuadros.slice(iCuadro + 1, iCuadro + 6)} paso={paso} cursor={cursor}
                     vivo={enVivo} tapada={tapada}
                     titulo={corrida ? `${quien(corrida)} en ${lugar(corrida)}${corrida.tarea ? ` · ${corrida.tarea.replace(/_/g, ' ')}` : ''}` : 'Sin bots trabajando'}
                     url={ultPantalla ? ultPantalla.txt.replace(/^Llega a /, '') : ''}
                     pie={corrida ? 'Esta corrida no tiene pantallas grabadas.' : 'Cuando un bot entre a un banco o a un sistema, acá vas a ver su pantalla en vivo.'} />

            {!enVivo && corrida && (
              <div className="flex flex-wrap items-center gap-3 mt-3">
                <button type="button" onClick={() => { if ((t ?? inicio) >= finMs - 50) setT(inicio); setPlay(p => !p); }}
                        className="min-h-[44px] min-w-[44px] px-4 rounded-xl bg-white text-[#141517] text-[14px] font-semibold flex items-center gap-2">
                  {play ? <svg viewBox="0 0 24 24" className="w-4 h-4"><path d="M7 5h3v14H7zM14 5h3v14h-3z" fill="currentColor" /></svg>
                    : <svg viewBox="0 0 24 24" className="w-4 h-4"><path d="M7 4l13 8-13 8z" fill="currentColor" /></svg>}
                  {play ? 'Pausa' : 'Ver cómo lo hizo'}
                </button>
                <div className="flex rounded-xl bg-white/[.06] p-1">
                  {[1, 2, 4, 8].map(v => (
                    <button key={v} type="button" onClick={() => setVel(v)}
                            className={`min-h-[36px] px-2.5 rounded-lg text-[12.5px] font-semibold ${vel === v ? 'bg-white/20 text-white' : 'text-white/55'}`}>×{v}</button>
                  ))}
                </div>
                <div className="relative flex-1 min-w-[200px] h-11 flex items-center">
                  <div className="absolute inset-x-0 h-1.5 rounded-full bg-white/10" />
                  {pasos.map(p => (
                    <span key={p.id} className="absolute w-[3px] h-3 rounded-sm -translate-x-1/2 opacity-70"
                          style={{ left: `${((ms(p.at) - inicio) / Math.max(1, finMs - inicio)) * 100}%`, background: COLOR[p.clase] || '#8b8e93' }} />
                  ))}
                  <input type="range" min={inicio} max={finMs} step={100} value={Math.min(finMs, Math.max(inicio, t ?? inicio))}
                         onChange={e => { setPlay(false); setT(Number(e.target.value)); }}
                         className="relative w-full accent-[#ff5a3c] bg-transparent" aria-label="Momento de la grabación" />
                </div>
                <span className="text-[13px] tabular-nums text-white/60">{reloj(((t ?? inicio) - inicio) / 1000)} / {reloj((finMs - inicio) / 1000)}</span>
              </div>
            )}

            <Camino paradas={paradas} activa={iParada} onIr={ir} resumen={resumen} />
          </div>

          <aside className="flex flex-col rounded-2xl bg-[#1c1d20] ring-1 ring-white/10 h-[min(78vh,860px)] min-h-[420px] overflow-hidden">
            <div className="flex p-1.5 gap-1 border-b border-white/10">
              {[['pasos', 'Qué va haciendo'], ['charla', 'Charla con Jarvis']].map(([k, tx]) => (
                <button key={k} type="button" onClick={() => setLado(k)}
                        className={`flex-1 min-h-[40px] rounded-lg text-[13.5px] font-semibold ${lado === k ? 'bg-white/10 text-white' : 'text-white/50 hover:text-white/80'}`}>{tx}</button>
              ))}
            </div>
            {lado === 'pasos'
              ? <Pasos pasos={pasos} activo={paso?.id} onIr={ir} corrida={corrida} notas={det?.notas} />
              : <Charla eventos={eventos} onVer={ver} />}
          </aside>
        </div>
        <p className="text-[12px] text-white/35 mt-4">Solo mirar: desde acá no se puede tocar ningún sistema. Mientras Pato escribe la clave, la pantalla queda tapada.</p>
      </div>
    </div>
  );
}
