/**
 * Cuotas de los modelos: que ningún agente se quede sin responder mientras quede UN modelo con cupo.
 *
 * 1) Cadena completa: después de los modelos del agente se prueban todos los del catálogo (Oficina/config.modelos).
 * 2) Memoria de cuotas: cuando un modelo responde «sin cuota», se anota hasta cuándo (Oficina/cuotas) y los
 *    siguientes pedidos lo saltan al instante, sin gastar tiempo ni peticiones en él. Si el proveedor dice cuánto
 *    esperar, se usa eso; si es la cuota del día, hasta el reinicio de ese proveedor.
 *    OpenRouter comparte UNA cuota diaria entre todos los modelos «:free»: se anota para todos a la vez.
 */

const TTL_CACHE_MS = 30000;
let cache = { cuotas: null, catalogo: null, ahorro: null, reparto: null, leido: 0 };

const claveCampo = (id) => String(id).replace(/[^\w]+/g, "_").slice(0, 140);
const POOL_OPENROUTER_FREE = "pool_openrouter_free";
const esOpenRouterGratis = (id) => /^openrouter:/.test(id) && (/:free$/.test(id) || id === "openrouter:openrouter/free");

/** Siguiente hora en UTC (p. ej. 0 = medianoche UTC) a partir de ahora. */
function proximaHoraUTC(h) {
    const d = new Date(); d.setUTCMinutes(5, 0, 0);
    d.setUTCHours(h);
    if (d.getTime() <= Date.now()) d.setUTCDate(d.getUTCDate() + 1);
    return d;
}

/** «try again in 7m12.5s», «retry in 34s», "retryDelay": "34s" → milisegundos (o 0). */
export function esperaIndicada(msg) {
    const m = String(msg).match(/(?:try again in|retry in|retry after|retryDelay"?\s*:\s*"?)\s*((?:\d+h)?\s*(?:\d+m(?!s))?\s*(?:[\d.]+s)?)/i);
    if (!m || !m[1].trim()) return 0;
    const h = +(m[1].match(/(\d+)h/)?.[1] || 0), mi = +(m[1].match(/(\d+)m(?!s)/)?.[1] || 0), s = +(m[1].match(/([\d.]+)s/)?.[1] || 0);
    return ((h * 60 + mi) * 60 + s) * 1000;
}

/**
 * ¿Este error deja al modelo sin cupo por un rato? Devuelve [{campo, hasta, motivo}] para anotar, o [].
 * «Request too large» (HTTP 413) no es falta de cuota: ese pedido no cabe en ese modelo, pero otro sí.
 */
export function clasificarError(id, mensaje) {
    const msg = String(mensaje || "");
    // Modelo que ya no existe (404) o que el proveedor tiene caído («DEGRADED»): se salta un buen rato en vez de gastar
    // un intento en cada pedido (en las piezas se veía «tras 3 fallidos» casi en cada paso).
    if (/HTTP 404/.test(msg) && /model_not_found|does not exist|not found|no endpoints|unavailable for free/i.test(msg))
        return [{ campo: claveCampo(id), id, hasta: new Date(Date.now() + 12 * 3600000).toISOString(), motivo: "el modelo no existe (quítalo del catálogo)" }];
    if (/DEGRADED|temporarily unavailable|service unavailable/i.test(msg) && !/HTTP 429/.test(msg))
        return [{ campo: claveCampo(id), id, hasta: new Date(Date.now() + 20 * 60000).toISOString(), motivo: "proveedor caído" }];
    if (!/HTTP 429|quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(msg) || /HTTP 413|too large/i.test(msg)) return [];
    const proveedor = id.split(":")[0];
    const diaria = /per.?day|daily|RPD|TPD|requests per day|tokens per day|free-models-per-day|exceeded your current quota|PerDay|neurons|daily free allocation/i.test(msg);
    const espera = esperaIndicada(msg);
    let hasta;
    if (espera > 0) hasta = new Date(Date.now() + espera + 2000);
    else if (diaria) hasta = proveedor === "openrouter" || proveedor === "cloudflare" ? proximaHoraUTC(0) : proveedor === "gemini" ? proximaHoraUTC(8) : new Date(Date.now() + 60 * 60000);
    else hasta = new Date(Date.now() + 60000);   // límite por minuto sin tiempo indicado
    const motivo = diaria ? "cuota del día" : "límite por minuto";
    const out = [{ campo: claveCampo(id), id, hasta: hasta.toISOString(), motivo }];
    if (esOpenRouterGratis(id) && /free-models-per-day|free model/i.test(msg)) out.push({ campo: POOL_OPENROUTER_FREE, id: "openrouter (todos los :free)", hasta: hasta.toISOString(), motivo });
    return out;
}

/** Hasta cuándo está sin cupo este modelo (Date) o null si se puede usar. */
export function agotadoHasta(cuotas, id) {
    const fechas = [cuotas?.[claveCampo(id)]?.hasta, esOpenRouterGratis(id) ? cuotas?.[POOL_OPENROUTER_FREE]?.hasta : null]
        .filter(Boolean).map(h => new Date(h)).filter(d => d.getTime() > Date.now());
    return fechas.length ? new Date(Math.max(...fechas)) : null;
}

/** Lee cuotas y catálogo (con caché corta por isolate: no cuesta peticiones en cada llamada a un modelo). */
export async function leerEstado(fs) {
    if (!fs) return { cuotas: {}, catalogo: [], ahorro: reglaAhorro(null) };
    if (cache.cuotas && Date.now() - cache.leido < TTL_CACHE_MS) return cache;
    const [cuotas, config] = await Promise.all([
        fs.get("Oficina/cuotas").catch(() => null),
        fs.get("Oficina/config").catch(() => null)
    ]);
    cache = { cuotas: cuotas || {}, catalogo: Array.isArray(config?.modelos) ? config.modelos : [], ahorro: reglaAhorro(config?.ahorro), reparto: config?.reparto || null, leido: Date.now() };
    return cache;
}

export async function anotarCuotas(fs, entradas) {
    if (!entradas.length) return;
    const datos = Object.fromEntries(entradas.map(e => [e.campo, { id: e.id, hasta: e.hasta, motivo: e.motivo }]));
    if (cache.cuotas) Object.assign(cache.cuotas, datos);
    if (fs) await fs.set("Oficina/cuotas", { ...datos, actualizadoEn: new Date() }).catch(() => {});
}

/**
 * Los modelos del agente primero (en su orden) y después el resto del catálogo, para no rendirse mientras
 * quede alguno con cupo. Los que ya se sabe que están sin cuota van al final (se saltan al probar).
 */
export function cadenaCompleta(modelos, catalogo, cuotas, maximo = 14) {
    const vistos = new Set(modelos.map(m => m.id));
    const resto = (catalogo || []).filter(m => m?.id && !vistos.has(m.id)).map(m => ({ id: m.id, limiteDia: m.limiteDia || 0 }));
    const todos = [...modelos, ...resto];
    const libres = todos.filter(m => !agotadoHasta(cuotas, m.id));
    const agotados = todos.filter(m => agotadoHasta(cuotas, m.id));
    return [...libres, ...agotados].slice(0, maximo);
}

/**
 * Reparto de modelos (⚙ → Modelos → Sugerir modelos por agente): cada modelo tiene un dueño, para que varios agentes trabajen
 * a la vez sin gastarse la misma cuota. Orden para el agente que llama:
 *   1) los suyos · 2) los que no son de nadie (cada agente empieza por uno distinto) · 3) como último recurso, y para que el
 *   trabajo no se detenga, uno prestado: el que más cupo tenga libre · 4) los que no sirven para trabajo fijo.
 */
export function ordenarConReparto(modelos, catalogo, reparto, agente, uso = {}, maximo = 14) {
    const dueno = new Map((reparto?.duenos || []).map(d => [d.modelo, d.agente]));
    const limite = new Map([...(catalogo || []), ...modelos].filter(m => m?.id).map(m => [m.id, m.limiteDia || 0]));
    const enCatalogo = new Set((catalogo || []).map(m => m?.id));
    const pedidos = modelos.map(m => m.id);
    const suyos = pedidos.filter(id => dueno.get(id) === agente);
    const reserva = (reparto?.reserva || []).filter(id => enCatalogo.has(id) && !dueno.has(id));
    const giro = reserva.length ? [...String(agente || "")].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % reserva.length : 0;
    const libre = (id) => (limite.get(id) || 8) - (uso?.[claveCampo(id)] || 0);
    const prestados = [...dueno.keys()].filter(id => dueno.get(id) !== agente && (enCatalogo.has(id) || pedidos.includes(id))).sort((a, b) => libre(b) - libre(a));
    const resto = [...pedidos, ...enCatalogo].filter(id => id && !dueno.has(id));
    return [...new Set([...suyos, ...reserva.slice(giro), ...reserva.slice(0, giro), ...prestados, ...resto])].slice(0, maximo).map(id => ({ id, limiteDia: limite.get(id) || 0 }));
}
export const repartoActivo = (reparto) => reparto?.activo === true && Array.isArray(reparto.duenos) && reparto.duenos.length > 0;

/** Tope de tokens por pedido que un modelo ya nos dijo (Groq: «Limit 8000»), para recortar ANTES de llamarlo. */
export function topeTokens(cuotas, id) { return cuotas?.["tope_" + claveCampo(id)]?.limite || 0; }
export async function anotarTope(fs, id, limite) {
    const campo = "tope_" + claveCampo(id);
    const dato = { id, limite };
    if (cache.cuotas) cache.cuotas[campo] = dato;
    if (fs) await fs.set("Oficina/cuotas", { [campo]: dato }).catch(() => {});
}

export const _reiniciarCache = () => { cache = { cuotas: null, catalogo: null, ahorro: null, reparto: null, leido: 0 }; usoCache = { dia: "", datos: {}, leido: 0 }; usoLeyendo = null; };

/* ---------- Uso del día en Firestore (OficinaUso/{día de Bogotá}) ----------
 * Sin KV, los «límites diarios» del catálogo no se contaban y nada frenaba el gasto. Ahora se cuentan aquí, sin configurar nada.
 * Es un conteo aproximado (dos pedidos a la vez pueden contarse como uno), suficiente para frenar a tiempo. */
const diaBogota = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
let usoCache = { dia: "", datos: {}, leido: 0 };
let usoLeyendo = null;   // lectura en curso: las consultas simultáneas (el modo ahorro mira todos los modelos a la vez) la comparten
export async function usoDelDia(fs) {
    const dia = diaBogota();
    if (usoCache.dia === dia && Date.now() - usoCache.leido < 20000) return usoCache.datos;
    if (usoLeyendo?.dia === dia) return usoLeyendo.promesa;
    const promesa = (async () => {
        const d = fs ? await fs.get(`OficinaUso/${dia}`).catch(() => null) : null;
        const datos = {};
        for (const [k, v] of Object.entries(d || {})) if (typeof v === "number") datos[k] = v;
        usoCache = { dia, datos, leido: Date.now() };
        return datos;
    })();
    usoLeyendo = { dia, promesa };
    try { return await promesa; } finally { if (usoLeyendo?.promesa === promesa) usoLeyendo = null; }
}
export async function sumarUsoDia(fs, ...ids) {
    const datos = await usoDelDia(fs), ks = [...new Set(ids.filter(Boolean).map(claveCampo))];
    for (const k of ks) datos[k] = (datos[k] || 0) + 1;
    if (!fs || !ks.length) return;
    // Suma atómica en Firestore: antes cada ejecución escribía SU total (con hasta 20 s de atraso) y el cron y el chat se pisaban,
    // así que el uso se contaba de menos y los límites diarios y el modo ahorro frenaban tarde.
    // El modelo y el agente van juntos en una sola petición: contar también al agente no gasta otra.
    const ruta = `OficinaUso/${usoCache.dia}`;
    if (fs.incrementarVarios) await fs.incrementarVarios(ruta, Object.fromEntries(ks.map(k => [k, 1]))).catch(() => {});
    else if (fs.incrementar) await Promise.all(ks.map(k => fs.incrementar(ruta, k, 1).catch(() => {})));
    else await fs.set(ruta, Object.fromEntries(ks.map(k => [k, datos[k]]))).catch(() => {});
}
/** El uso guardado de los últimos días, del más viejo a hoy: [{ dia, uso: { campo: llamadas } }] (gráficas de «Resumen»). */
export async function usoPorDias(fs, dias = 14) {
    const n = Math.max(1, Math.min(300, Math.floor(+dias) || 300));
    const desde = new Date(Date.now() - 5 * 3600 * 1000 - (n - 1) * 86400000).toISOString().slice(0, 10);
    const docs = await (fs.desdeId ? fs.desdeId("OficinaUso", desde).catch(() => fs.list("OficinaUso", { limite: 300 })) : fs.list("OficinaUso", { limite: 300 }));
    return (docs || []).filter(d => /^\d{4}-\d\d-\d\d$/.test(d.id) && d.id >= desde).sort((a, b) => a.id.localeCompare(b.id))
        .map(({ id, ...d }) => ({ dia: id, uso: Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v === "number")) }));
}
export const usoDeCampo = (datos, id) => datos?.[claveCampo(id)] || 0;

/**
 * Modo ahorro: protege la cuota gratuita del día.
 * Cada llamada trae una prioridad: «alta» (alguien está esperando en el chat), «normal» (producir y revisar) o «baja»
 * (reparar y reintentar en bucle). Cuando ya se gastó cierto porcentaje de lo que dan HOY los modelos gratuitos, se
 * frenan primero las de prioridad baja y después las normales, y se guarda lo que queda para el chat. Además cada
 * agente puede tener un tope de llamadas al día. Todo se cambia desde ⚙ → Modelos → Ahorro de cuotas.
 */
export const AHORRO_BASE = { activo: true, bajaDesde: 60, normalDesde: 90, presupuesto: {} };
export function reglaAhorro(a) {
    const n = (v, d) => Number.isFinite(+v) && v !== "" && v !== null && v !== undefined ? Math.max(0, Math.min(100, +v)) : d;
    const presupuesto = {};
    for (const [k, v] of Object.entries(a?.presupuesto || {})) if (Number.isFinite(+v) && +v > 0) presupuesto[k] = Math.floor(+v);
    return { activo: a?.activo !== false, bajaDesde: n(a?.bajaDesde, AHORRO_BASE.bajaDesde), normalDesde: n(a?.normalDesde, AHORRO_BASE.normalDesde), presupuesto };
}
/** ¿Se frena esta llamada? usado/capacidad = llamadas de hoy y llamadas que dan hoy los modelos con límite (0 = sin dato). */
export function decidirAhorro(regla, { prioridad = "normal", agente = "", usado = 0, capacidad = 0, usoAgente = 0 }) {
    if (!regla?.activo) return null;
    const tope = agente && regla.presupuesto?.[agente];
    if (tope && usoAgente >= tope) return `${agente} ya usó sus ${tope} llamadas de hoy (tope diario del agente)`;
    if (prioridad === "alta" || !capacidad) return null;
    const pct = Math.round(usado / capacidad * 100);
    const desde = prioridad === "baja" ? regla.bajaDesde : regla.normalDesde;
    if (desde < 100 && pct >= desde) return `ya se gastó el ${pct}% de la cuota gratuita de hoy y se guarda lo que queda para el chat (las tareas ${prioridad === "baja" ? "de reparación y reintento" : "normales"} esperan hasta mañana)`;
    return null;
}

/** ¿El error vino de que se acabó la cuota de los modelos (y no de algo que repetir no arregla)? */
export function esErrorDeCuota(texto) {
    return /cuota|modo ahorro|sin cupo|límite diario|l[ií]mite de uso|\b429\b|rate.?limit|quota|saturad|exhaust|agotad/i.test(String(texto || ""));
}
