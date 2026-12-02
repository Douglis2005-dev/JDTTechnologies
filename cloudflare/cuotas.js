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
let cache = { cuotas: null, catalogo: null, leido: 0 };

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
    if (!/HTTP 429|quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(msg) || /HTTP 413|too large/i.test(msg)) return [];
    const proveedor = id.split(":")[0];
    const diaria = /per.?day|daily|RPD|TPD|requests per day|tokens per day|free-models-per-day|exceeded your current quota|PerDay/i.test(msg);
    const espera = esperaIndicada(msg);
    let hasta;
    if (espera > 0) hasta = new Date(Date.now() + espera + 2000);
    else if (diaria) hasta = proveedor === "openrouter" ? proximaHoraUTC(0) : proveedor === "gemini" ? proximaHoraUTC(8) : new Date(Date.now() + 60 * 60000);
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
    if (!fs) return { cuotas: {}, catalogo: [] };
    if (cache.cuotas && Date.now() - cache.leido < TTL_CACHE_MS) return cache;
    const [cuotas, config] = await Promise.all([
        fs.get("Oficina/cuotas").catch(() => null),
        fs.get("Oficina/config").catch(() => null)
    ]);
    cache = { cuotas: cuotas || {}, catalogo: Array.isArray(config?.modelos) ? config.modelos : [], leido: Date.now() };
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

/** Tope de tokens por pedido que un modelo ya nos dijo (Groq: «Limit 8000»), para recortar ANTES de llamarlo. */
export function topeTokens(cuotas, id) { return cuotas?.["tope_" + claveCampo(id)]?.limite || 0; }
export async function anotarTope(fs, id, limite) {
    const campo = "tope_" + claveCampo(id);
    const dato = { id, limite };
    if (cache.cuotas) cache.cuotas[campo] = dato;
    if (fs) await fs.set("Oficina/cuotas", { [campo]: dato }).catch(() => {});
}

export const _reiniciarCache = () => { cache = { cuotas: null, catalogo: null, leido: 0 }; };
