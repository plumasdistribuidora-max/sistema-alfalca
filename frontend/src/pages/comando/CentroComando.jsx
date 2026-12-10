import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import { pasosLegibles } from './describir';
import PantallaJarvis from './PantallaJarvis';
import './comando.css';

// Centro de comando v2 (Martín, 10/12/2026): "quiero un centro de comando donde esté Jarvis, donde me pueda comunicar
// con él además de Telegram, y que si le digo Jarvis tal cosa se vea la pantalla de lo que está pasando: que entra
// Carlos y cómo se va moviendo el bot. Y si le pido dos cosas, que se abran las dos pantallas. Y que si le digo
// mostrame los pasos exactos, me los pase y yo le diga no, hay que hacer esto, y así ir mejorándolo."
//   · Izquierda: la charla con Jarvis. Lo que Martín escribe acá le llega a Jarvis (el relé se lo tipea) y Jarvis
//     contesta con comando_responder. Lo de Telegram también se ve.
//   · Derecha: una pantalla en vivo por cada bot trabajando (Pato abre hasta 3 sistemas a la vez), con su cursor, el
//     subtítulo de lo que hace y sus últimos pasos. Abajo (o sola) la pantalla de Jarvis: el circuito que arma.
//   · Solo Martín (el backend también lo cierra). Las grabaciones viejas están en /comando/grabaciones.

const BOTS = [
  { k: 'carlos', nombre: 'Carlos', color: '#ff8a6b' },
  { k: 'walter', nombre: 'Walter', color: '#5fd3c0' },
  { k: 'rita', nombre: 'Rita', color: '#f0b44c' },
  { k: 'jarvis', nombre: 'Jarvis', color: '#9b8cff' },
  { k: 'analista', nombre: 'Analista', color: '#7cc0ff' },
];
const SISTEMA = { santander: 'Santander', patagonia: 'Patagonia', icbc: 'ICBC', dux: 'Dux', fudo: 'Fudo', arca: 'ARCA',
  atm: 'ATM', mercadopago: 'Mercado Pago', google: 'Google' };
const botDe = c => (c?.sistema === 'fudo' ? 'walter' : c?.sistema === 'google' ? 'rita' : c?.agente) || 'jarvis';
const infoBot = k => BOTS.find(b => b.k === k) || { k, nombre: k ? k[0].toUpperCase() + k.slice(1) : 'Bot', color: '#8b8e93' };
const lugar = c => c?.nombre || SISTEMA[c?.sistema] || c?.sistema || 'un sistema';
const ms = d => new Date(d).getTime();
const hora = (d, seg = false) => (d ? new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', ...(seg ? { second: '2-digit' } : {}), hourCycle: 'h23' }) : '');
const reloj = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const COLOR = { pato: '#9b8cff', clic: '#ff5a3c', toca: '#ff5a3c', busca: '#f0b44c', lee: '#5fa8d3', escribe: '#b48cf0',
  pantalla: '#4cc38a', va: '#4cc38a', mal: '#ff5a3c' };

// Las pantallas llegan con la llave del usuario: se bajan como blob.
const blobs = new Map();
function urlCuadro(corrida, n) {
  const k = `${corrida}/${n}`;
  if (!blobs.has(k)) {
    blobs.set(k, api.get(`/comando/cuadro/${corrida}/${n}`, { responseType: 'blob' }).then(r => URL.createObjectURL(r.data)));
    if (blobs.size > 200) { const [k0, p0] = blobs.entries().next().value; blobs.delete(k0); p0.then(u => URL.revokeObjectURL(u)).catch(() => {}); }
  }
  return blobs.get(k);
}
function useCuadro(corrida, n) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let ok = true;
    if (!corrida || !n) return undefined;
    urlCuadro(corrida, n).then(u => { const im = new Image(); im.src = u; return im.decode().then(() => ok && setSrc(u)); }).catch(() => {});
    return () => { ok = false; };
  }, [corrida, n]);
  return src;
}

function Orbe({ modo = '', chico }) {
  return <div className={`cc-orbe ${modo} ${chico ? 'chico' : ''}`} aria-hidden="true"><span /><span /><span /></div>;
}

// ── una pantalla en vivo ──
function Pantalla({ corrida, eventos, terminada }) {
  const bot = infoBot(botDe(corrida));
  const pasos = useMemo(() => pasosLegibles(eventos), [eventos]);
  const ult = pasos[pasos.length - 1];
  const cursor = useMemo(() => { for (let j = pasos.length - 1; j >= 0; j--) if (pasos[j].x != null) return pasos[j]; return null; }, [pasos]);
  const src = useCuadro(corrida.id, corrida.ultimo?.n);
  const m = corrida.ultimo?.meta || {};
  const tapada = !src && corrida.estado === 'entrando';
  const [t, setT] = useState(Date.now());
  useEffect(() => { if (terminada) return undefined; const x = setInterval(() => setT(Date.now()), 1000); return () => clearInterval(x); }, [terminada]);
  const dur = ((terminada ? ms(terminada.fin) : t) - ms(corrida.inicio)) / 1000;
  const pos = cursor && m.deviceWidth ? { left: `${(cursor.x / m.deviceWidth) * 100}%`, top: `${(cursor.y / (m.deviceHeight || 900)) * 100}%` } : null;
  const ultimos = pasos.filter(p => p.clase !== 'pato').slice(-6).reverse();

  return (
    <div className={`cc-pant ${terminada ? 'hecha' : 'trabaja'}`}>
      <div className="cc-ph">
        <i style={{ background: bot.color }}>{bot.nombre[0]}</i>
        <b>{bot.nombre}</b>
        <span className="cc-ph-d">{lugar(corrida)}{corrida.tarea ? ` · ${corrida.tarea.replace(/_/g, ' ')}` : ''}</span>
        <span className="cc-reloj">{reloj(dur)}</span>
        <span className={`cc-vivo ${terminada ? 'fin' : ''}`}>{terminada ? 'TERMINÓ' : 'EN VIVO'}</span>
      </div>
      <div className="cc-pv">
        {src && <img src={src} alt={`Pantalla de ${bot.nombre}`} draggable={false} />}
        {tapada && (
          <div className="cc-tapa"><div>
            <div className="cc-candado"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg></div>
            <p>Pato entra con la clave</p><small>La pantalla queda tapada hasta que esté adentro</small>
          </div></div>
        )}
        {!src && !tapada && <div className="cc-tapa claro"><small>Esperando la primera pantalla…</small></div>}
        {src && pos && (
          <div className="cc-cur" style={{ ...pos, '--c': bot.color }}>
            {ult?.clase === 'clic' && ult.id === cursor.id && <span key={cursor.id} className="cc-ping" />}
            <svg viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.3-3.4-6.7L4 20z" fill={bot.color} stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" /></svg>
            <span className="cc-et">{bot.nombre}</span>
          </div>
        )}
        {terminada && (
          <div className="cc-listo"><div>
            <div className="cc-chk">✓</div><b>{bot.nombre} terminó</b>
            <small>{reloj(dur)} · {pasos.length} pasos</small>
          </div></div>
        )}
      </div>
      <div className="cc-sub">
        <em style={{ background: COLOR[ult?.clase] || '#8b8e93' }} />
        <p key={ult?.id}>{ult ? ult.txt : 'Esperando a Pato…'}{ult?.veces > 1 ? ` ×${ult.veces}` : ''}</p>
      </div>
      <div className="cc-huella">{ultimos.map(p => <span key={p.id}>{p.txt}</span>)}</div>
    </div>
  );
}

// ── el circuito que arma Jarvis, en grande ──
function Miniatura({ paso }) {
  const src = useCuadro(paso.corrida, paso.n);
  const pos = paso.x != null && paso.ancho ? { left: `${(paso.x / paso.ancho) * 100}%`, top: `${(paso.y / (paso.alto || 900)) * 100}%` } : null;
  return (
    <div className="cc-im">
      {src ? <img src={src} alt="" /> : <small>{paso.n ? 'cargando…' : 'sin pantalla'}</small>}
      {src && pos && <span className="cc-punto" style={pos} />}
    </div>
  );
}

function Circuito({ id, onCerrar, onVersion }) {
  const [c, setC] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let ok = true; setC(null); setError(null);
    api.get(`/comando/circuitos/${id}`).then(r => ok && setC(r.data.circuito)).catch(() => ok && setError('No pude abrir el circuito.'));
    return () => { ok = false; };
  }, [id]);
  if (error) return <div className="cc-circ"><p className="cc-mut">{error}</p></div>;
  if (!c) return <div className="cc-circ"><p className="cc-mut">Abriendo el circuito…</p></div>;
  const pasos = c.pasos || [];
  const vueltas = pasos.filter(p => p.marca === 'vuelta').length;
  let num = 0;
  return (
    <div className="cc-circ">
      <div className="cc-circ-tit">
        <Orbe chico />
        <div>
          <h3>{c.nombre}</h3>
          <p className="cc-mut">Versión {c.version} · {c.estado === 'aplicado' ? 'el bot ya trabaja así' : c.estado === 'descartado' ? 'descartada' : 'propuesta, todavía no aplicada'}
            {vueltas ? ` · ${vueltas} vuelta${vueltas > 1 ? 's' : ''}` : ''} · {hora(c.creado_at)}</p>
          {c.nota && <p className="cc-nota">{c.nota}</p>}
        </div>
        <button type="button" className="cc-x" onClick={onCerrar} aria-label="Cerrar el circuito">×</button>
      </div>
      {c.versiones?.length > 1 && (
        <div className="cc-versiones">
          {c.versiones.map(v => (
            <button key={v.id} type="button" className={v.id === c.id ? 'act' : ''} onClick={() => onVersion(v.id)}>
              Versión {v.version}{v.estado === 'aplicado' ? ' ✓' : ''}
            </button>
          ))}
        </div>
      )}
      <div className="cc-flujo">
        {pasos.map((p, i) => {
          if (p.marca !== 'fuera') num++;
          return (
            <div key={i} className={`cc-pz ${p.marca || ''}`} style={{ animationDelay: `${i * 60}ms` }}>
              <b>{p.marca === 'fuera' ? '–' : p.marca === 'nuevo' ? `+${num}` : num}</b>
              {p.marca === 'vuelta' && <span className="cc-tag">vuelta</span>}
              {p.marca === 'nuevo' && <span className="cc-tag verde">nuevo</span>}
              {(p.n || p.marca !== 'nuevo') && <Miniatura paso={p} />}
              <p>{p.texto}</p>
            </div>
          );
        })}
      </div>
      <p className="cc-mut cc-pie">Para corregirlo, escribile a Jarvis qué hacer distinto: guarda la versión nueva y te la muestra acá.</p>
    </div>
  );
}

// ── la charla ──
function Charla({ eventos, esperando, onCircuito, circAbierto, corridasPorId }) {
  const caja = useRef(null);
  const resultados = useMemo(() => {
    const m = {};
    for (const e of eventos) if (e.tipo === 'resultado' && e.extra?.id) m[e.extra.id] = e;
    return m;
  }, [eventos]);
  const items = useMemo(() => eventos.filter(e => ['martin', 'otro', 'jarvis', 'herramienta', 'circuito', 'pide'].includes(e.tipo)), [eventos]);
  useEffect(() => { const c = caja.current; if (c) c.scrollTop = c.scrollHeight; }, [items.length, esperando]);

  // Las herramientas seguidas van juntas en una sola línea: "usó 3 herramientas".
  const bloques = [];
  for (const e of items) {
    const ult = bloques[bloques.length - 1];
    if (e.tipo === 'herramienta' && ult?.tipo === 'herramientas') { ult.lista.push(e); continue; }
    bloques.push(e.tipo === 'herramienta' ? { tipo: 'herramientas', id: `h${e.id}`, lista: [e], at: e.at } : e);
  }

  return (
    <div ref={caja} className="cc-msgs">
      {bloques.map(e => {
        if (e.tipo === 'martin' || e.tipo === 'otro' || e.tipo === 'jarvis') {
          const mio = e.tipo === 'martin';
          const canal = e.extra?.desde === 'web' || e.extra?.canal === 'web' ? '' : ' · Telegram';
          return (
            <div key={e.id} className={`cc-m ${mio ? 'yo' : 'j'}`}>
              <small>{mio ? 'Vos' : e.tipo === 'jarvis' ? 'Jarvis' : e.extra?.usuario || 'Otro'} · {hora(e.at)}{canal}</small>
              {e.texto}
            </div>
          );
        }
        if (e.tipo === 'pide') {
          const c = corridasPorId[e.corrida];
          const b = infoBot(botDe(e.extra));
          return (
            <Link key={e.id} to={`/comando/grabaciones?corrida=${e.corrida}`} className="cc-tarea">
              <i style={{ background: b.color }}>{b.nombre[0]}</i>
              <div><b>{b.nombre}</b> → {e.extra?.nombre || SISTEMA[e.extra?.sistema] || e.extra?.sistema}
                <br /><span className="cc-mut">{(e.extra?.tarea || '').replace(/_/g, ' ')} · {hora(e.at)}</span></div>
              <span className={`cc-est ${c && !c.fin ? 'corre' : ''}`}>{c && !c.fin ? 'trabajando…' : 'ver grabación'}</span>
            </Link>
          );
        }
        if (e.tipo === 'circuito') {
          return (
            <button key={e.id} type="button" className={`cc-tarea circ ${circAbierto === e.extra?.circuito ? 'act' : ''}`} onClick={() => onCircuito(e.extra?.circuito)}>
              <i style={{ background: '#9b8cff' }}>J</i>
              <div><b>{e.extra?.nombre || 'Circuito'}</b><br /><span className="cc-mut">versión {e.extra?.version} · {hora(e.at)}</span></div>
              <span className="cc-est">ver en pantalla</span>
            </button>
          );
        }
        // herramientas
        return (
          <details key={e.id} className="cc-herr">
            <summary>{hora(e.at)} · Jarvis usó {e.lista.length === 1 ? <b>{e.lista[0].texto}</b> : `${e.lista.length} herramientas`}
              {e.lista.some(h => resultados[h.extra?.id]?.extra?.error) && <span className="cc-rojo"> · falló algo</span>}</summary>
            {e.lista.map(h => (
              <div key={h.id} className="cc-herr-d">
                <b>{h.texto}</b>
                {h.extra?.datos && h.extra.datos !== '{}' && <p>Le pasó: {h.extra.datos}</p>}
                {resultados[h.extra?.id] && <p>Le devolvió: {resultados[h.extra.id].texto}</p>}
              </div>
            ))}
          </details>
        );
      })}
      {esperando && <div className="cc-pensando"><em><i /><i /><i /></em>Jarvis está pensando</div>}
      {!bloques.length && <p className="cc-mut cc-centro">Todavía no hay charla.</p>}
    </div>
  );
}

function Entrada({ onMandar, enviando }) {
  const [txt, setTxt] = useState('');
  const [oye, setOye] = useState(false);
  const rec = useRef(null);
  const ocupado = useRef(false);
  const SR = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  async function mandar() {
    const t = txt.trim();
    if (!t || enviando || ocupado.current) return;
    ocupado.current = true; setTxt('');
    try { if (!(await onMandar(t))) setTxt(t); } finally { ocupado.current = false; }
  }
  function dictar() {
    if (!SR) return;
    if (oye) { rec.current?.stop(); return; }
    const r = new SR(); r.lang = 'es-AR'; r.interimResults = true; r.continuous = false;
    const base = txt ? `${txt.trim()} ` : '';
    r.onresult = ev => setTxt(base + [...ev.results].map(x => x[0].transcript).join(''));
    r.onend = () => setOye(false); r.onerror = () => setOye(false);
    rec.current = r; setOye(true); r.start();
  }
  return (
    <div className="cc-entrada">
      <textarea value={txt} rows={1} placeholder="Decile algo a Jarvis…" onChange={e => setTxt(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) mandar(); } }} aria-label="Mensaje para Jarvis" />
      {SR && (
        <button type="button" className={`cc-mic ${oye ? 'oye' : ''}`} onClick={dictar} aria-label={oye ? 'Dejar de escuchar' : 'Dictar'}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        </button>
      )}
      <button type="button" className="cc-mandar" onClick={mandar} disabled={!txt.trim() || enviando} aria-label="Mandar a Jarvis">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="#fff"><path d="M3 20l18-8L3 4v6l12 2-12 2z" /></svg>
      </button>
    </div>
  );
}

export default function CentroComando() {
  const [eventos, setEventos] = useState([]);
  const [activas, setActivas] = useState([]);
  const [terminadas, setTerminadas] = useState([]);   // las que acaban de terminar: se ven unos segundos más
  const [previos, setPrevios] = useState({});         // corrida -> sus eventos de antes de abrir la página
  const [circ, setCirc] = useState(null);
  const [jarvisCerrada, setJarvisCerrada] = useState(-1);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState(null);
  const desde = useRef(0);
  const activasRef = useRef([]);
  const circVisto = useRef(0);

  useEffect(() => {
    let parar = false, tm;
    async function vuelta() {
      try {
        const r = (await api.get('/comando/vivo', { params: { desde: desde.current } })).data;
        if (r.eventos.length) setEventos(ev => { const ya = new Set(ev.map(e => e.id)); const nv = r.eventos.filter(e => !ya.has(e.id)); return nv.length ? [...ev, ...nv].slice(-4000) : ev; });
        desde.current = Math.max(desde.current, r.ultimo_id || 0);
        const nuevas = r.activas || (r.activa ? [r.activa] : []);
        const ids = new Set(nuevas.map(a => a.id));
        const se_fueron = activasRef.current.filter(a => !ids.has(a.id));
        if (se_fueron.length) {
          const fin = new Date().toISOString();
          setTerminadas(t => [...t, ...se_fueron.map(a => ({ ...a, fin }))]);
          se_fueron.forEach(a => setTimeout(() => setTerminadas(t => t.filter(x => x.id !== a.id)), 9000));
        }
        activasRef.current = nuevas;
        setActivas(nuevas);
        setError(null);
      } catch (e) {
        setError(e.response?.status === 403 ? 'El Centro de comando es solo de Martín.' : 'Se cortó la conexión; reintento solo.');
      }
      if (!parar) tm = setTimeout(vuelta, document.hidden ? 5000 : 500);
    }
    vuelta();
    return () => { parar = true; clearTimeout(tm); };
  }, []);

  // Una corrida que ya estaba andando al abrir la página: se traen sus pasos de antes.
  useEffect(() => {
    for (const a of activas) {
      if (previos[a.id]) continue;
      setPrevios(p => ({ ...p, [a.id]: [] }));
      api.get(`/comando/corridas/${a.id}`).then(r => setPrevios(p => ({ ...p, [a.id]: r.data.corrida.eventos }))).catch(() => {});
    }
  }, [activas]); // eslint-disable-line

  // Un circuito nuevo de Jarvis se abre solo en la pantalla grande.
  useEffect(() => {
    const ult = [...eventos].reverse().find(e => e.tipo === 'circuito');
    if (!ult || ult.id <= circVisto.current) return;
    const primera = circVisto.current === 0;
    circVisto.current = ult.id;
    if (!primera || Date.now() - ms(ult.at) < 30 * 60 * 1000) setCirc(ult.extra?.circuito);
  }, [eventos]);

  const evsDe = useCallback(id => {
    const vistos = new Set(), out = [];
    for (const e of [...(previos[id] || []), ...eventos.filter(x => x.corrida === id && x.fuente === 'pato')]) {
      if (vistos.has(e.id)) continue; vistos.add(e.id); out.push(e);
    }
    return out.sort((a, b) => a.id - b.id);
  }, [previos, eventos]);

  const charla = useMemo(() => eventos.filter(e => e.fuente === 'jarvis' || e.tipo === 'pide'), [eventos]);
  const corridasPorId = useMemo(() => {
    const m = {};
    for (const a of activas) m[a.id] = a;
    for (const e of eventos) if (e.tipo === 'cerrada' && e.corrida) m[e.corrida] = { ...(m[e.corrida] || {}), fin: e.at };
    return m;
  }, [activas, eventos]);

  // ¿Jarvis está pensando? Desde que Martín escribió hasta que Jarvis contesta (como mucho 3 minutos).
  const ultimoMio = [...charla].reverse().find(e => e.tipo === 'martin');
  const ultimoJarvis = [...charla].reverse().find(e => e.tipo === 'jarvis');
  const ultimaHerr = [...charla].reverse().find(e => e.tipo === 'herramienta');
  const esperando = !!ultimoMio && (!ultimoJarvis || ultimoJarvis.id < ultimoMio.id) && Date.now() - ms(ultimoMio.at) < 180000;
  const hablando = ultimoJarvis && Date.now() - ms(ultimoJarvis.at) < 2500;
  const trabajando = activas.length > 0;
  const modoOrbe = esperando || (ultimaHerr && Date.now() - ms(ultimaHerr.at) < 8000) ? 'piensa' : hablando ? 'habla' : '';
  const estadoJarvis = esperando ? 'Pensando…' : trabajando ? `Mirando a ${activas.length === 1 ? infoBot(botDe(activas[0])).nombre : `${activas.length} bots`}` : 'Escuchando';

  async function mandar(t) {
    setEnviando(true);
    try { await api.post('/comando/mensaje', { texto: t }); return true; }
    catch { setError('No pude mandarle el mensaje a Jarvis. Probá de nuevo.'); return false; }
    finally { setEnviando(false); }
  }

  // La pantalla de Jarvis: lo que hizo desde el último mensaje de Martín (por la página o por Telegram).
  const desdeJarvis = ultimoMio?.id ?? 0;
  const pasosJarvis = charla.some(e => e.tipo === 'herramienta' && e.id > desdeJarvis);
  const verJarvis = pasosJarvis && jarvisCerrada !== desdeJarvis;

  const pantallas = [...activas.map(a => ({ a, fin: null })), ...terminadas.filter(t => !activas.some(a => a.id === t.id)).map(t => ({ a: t, fin: t }))];
  const botsOn = new Set(activas.map(botDe));

  return (
    <div className="cc">
      <header className="cc-top">
        <div>
          <h1>Centro de comando</h1>
          <p className="cc-mut">{trabajando ? `${activas.length} bot${activas.length > 1 ? 's' : ''} trabajando ahora` : 'Todo tranquilo'}{error && <span className="cc-rojo"> · {error}</span>}</p>
        </div>
        <div className="cc-equipo">
          {BOTS.filter(b => b.k !== 'analista' && b.k !== 'jarvis').map(b => (
            <span key={b.k} className={`cc-bot ${botsOn.has(b.k) ? 'on' : ''}`}><i style={{ background: b.color }}>{b.nombre[0]}</i>{b.nombre}<b /></span>
          ))}
          <span className={`cc-bot ${trabajando ? 'on' : ''}`}><i style={{ background: '#9b8cff' }}>P</i>Pato<b /></span>
          <Link to="/comando/grabaciones" className="cc-link">Grabaciones</Link>
        </div>
      </header>

      <section className="cc-charla">
        <div className="cc-jarvis">
          <Orbe modo={modoOrbe} />
          <div><h2>Jarvis</h2><p className="cc-mut">{estadoJarvis}</p></div>
        </div>
        <Charla eventos={charla} esperando={esperando} onCircuito={setCirc} circAbierto={circ} corridasPorId={corridasPorId} />
        <Entrada onMandar={mandar} enviando={enviando} />
      </section>

      <main className="cc-sala">
        <div className="cc-sala-tit"><b>Pantallas en vivo</b><span className="cc-mut">{pantallas.length + (verJarvis ? 1 : 0) ? `${activas.length + (verJarvis ? 1 : 0)} abierta${activas.length + (verJarvis ? 1 : 0) === 1 ? '' : 's'}` : 'ninguna'}</span></div>
        {verJarvis && <PantallaJarvis eventos={charla} desde={desdeJarvis} esperando={esperando} onCerrar={() => setJarvisCerrada(desdeJarvis)} />}
        {pantallas.length > 0 && (
          <div className={`cc-grilla n${Math.min(pantallas.length, 3)}`}>
            {pantallas.map(({ a, fin }) => <Pantalla key={a.id} corrida={a} eventos={evsDe(a.id)} terminada={fin} />)}
          </div>
        )}
        {circ && <Circuito id={circ} onCerrar={() => setCirc(null)} onVersion={setCirc} />}
        {!pantallas.length && !circ && !verJarvis && (
          <div className="cc-vacia"><div>
            <Orbe />
            <h3>Pedile algo a Jarvis</h3>
            <p className="cc-mut">Cuando Jarvis trabaja, su pantalla se abre acá sola: lo que consulta, busca y lee. Si manda a un bot a un sistema, se abre también la pantalla del bot.</p>
            <p className="cc-mut">Para ver cómo hizo algo: «Jarvis, mostrame los pasos exactos de…»</p>
          </div></div>
        )}
        <p className="cc-mut cc-legal">Solo mirar: desde acá no se toca ningún sistema. Mientras Pato escribe la clave, la pantalla queda tapada.</p>
      </main>
    </div>
  );
}
