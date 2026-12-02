/**
 * Memoria y hoja de vida de TODOS los agentes de la oficina (contenido, IT y los que se creen después).
 *
 * Los modelos no cambian por dentro: «aprender» aquí es (1) guardar cada error como una lección corta que el
 * agente lee en cada llamada, y (2) llevar la cuenta de aciertos por agente y por modelo, para que la oficina le
 * dé primero el trabajo al modelo que mejor rinde y el dueño vea en quién confiar.
 *
 * Todo va por PUESTO (el rol escrito como slug: «guionista-de-reels», «qa-tester», «prospeccion-de-clientes»…).
 * Así un agente nuevo con un puesto que ya existe hereda lo aprendido, y uno con un puesto nuevo arranca su propia
 * memoria sin configurar nada.
 *
 * Lecciones:    OficinaLecciones/{huella}  { puesto, texto, origen, veces, fecha, ref }
 *               (las viejas del desarrollador, con tipo "codigo"/"seo" y sin puesto, también se leen).
 * Hoja de vida: OficinaDesempeno/{agenteId}     contadores del agente (lo que se ve junto a su nombre)
 *               OficinaDesempeno/p-{puesto}     modelos{id: {intentos, aciertos}} del puesto (orden de la cadena)
 *               y un resumen en Agentes/{id}.desempeno.
 */

const MAX_TEXTO = 400;
const MAX_EN_PROMPT = 6;
const MIN_MUESTRA = 3;   // intentos de un modelo antes de dejar que su historial lo suba o lo baje en la lista

export const slug = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

/** El puesto de un agente: su rol en slug (o su id si no tiene rol). */
export function puestoDe(ag) {
    if (!ag) return "";
    if (typeof ag === "string") return ag;
    return ag.puesto || slug(ag.rol) || slug(ag.id);
}
const esDevP = (p) => /desarroll/.test(p);
const esSeoP = (p) => /(^|-)seo(-|$)/.test(p);

/** Huella estable de una lección: sin números, rutas ni mayúsculas, para que el mismo error cuente una vez. */
export function huellaLeccion(puesto, texto) {
    const base = `${puesto}|` + String(texto).toLowerCase()
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[\w./-]*\/[\w./-]+/g, "")     // rutas
        .replace(/\d+([.,]\d+)?/g, "#")
        .replace(/[^a-z#]+/g, " ").trim().slice(0, 160);
    let h = 5381;
    for (let i = 0; i < base.length; i++) h = ((h << 5) + h + base.charCodeAt(i)) >>> 0;
    return "l" + h.toString(36);
}

export async function registrarLeccion(fs, { puesto, texto, origen = "", ref = "", pedido = "" }) {
    puesto = puestoDe(puesto);
    texto = String(texto || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXTO);
    if (!texto || !puesto) return null;
    const id = huellaLeccion(puesto, texto);
    const antes = await fs.get(`OficinaLecciones/${id}`).catch(() => null);
    await fs.set(`OficinaLecciones/${id}`, { puesto, texto, origen, ref, pedido: String(pedido).slice(0, 300), veces: (antes?.veces || 0) + 1, fecha: new Date() });
    olvidarCache(fs, puesto);
    return id;
}

// Una invocación del worker puede llamar varias veces al mismo agente: las lecciones se leen una vez por puesto.
const cache = new WeakMap();
const olvidarCache = (fs, puesto) => cache.get(fs)?.delete(puesto);

async function leccionesDe(fs, puesto) {
    let m = cache.get(fs);
    if (!m) { m = new Map(); cache.set(fs, m); }
    if (m.has(puesto)) return m.get(puesto);
    const promesa = (async () => {
        const propias = await fs.where("OficinaLecciones", "puesto", puesto, 60).catch(() => []);
        // Lecciones de antes de este sistema (solo del desarrollador y la SEO, sin puesto).
        const tipoViejo = esDevP(puesto) ? "codigo" : esSeoP(puesto) ? "seo" : "";
        const viejas = tipoViejo ? (await fs.where("OficinaLecciones", "tipo", tipoViejo, 30).catch(() => [])).filter(l => !l.puesto && (l.para || "dev") === "dev") : [];
        return [...propias, ...viejas].sort((a, b) => new Date(b.fecha || 0) - new Date(a.fecha || 0));
    })();
    m.set(puesto, promesa);
    return promesa;
}

/** Las lecciones más recientes de un puesto, una por línea. Las que se repiten van marcadas. */
export async function leerLecciones(fs, puesto, n = MAX_EN_PROMPT) {
    return (await leccionesDe(fs, puestoDe(puesto))).slice(0, n)
        .map(l => `- ${l.texto}${l.origen ? ` (${l.origen}${l.veces > 1 ? `, ${l.veces} veces` : ""})` : ""}`)
        .join("\n");
}

/** Bloque listo para el prompt de sistema de cualquier agente (vacío si aún no tiene lecciones). */
export async function memoria(fs, ag, n = MAX_EN_PROMPT) {
    if (!fs || !ag) return "";
    const l = await leerLecciones(fs, ag, n).catch(() => "");
    return l ? `LO QUE YA APRENDISTE (errores que te marcaron el dueño, QA, las pruebas o el validador; no los repitas):\n${l}` : "";
}

/** La línea del error que importa de una salida de pruebas larga (pytest, Traceback). */
export function lineaDeError(salida) {
    const lineas = String(salida || "").split("\n").map(l => l.trim()).filter(Boolean);
    const clave = [...lineas].reverse().find(l => /^E\s+\w*(Error|Exception)\b/.test(l))
        || [...lineas].reverse().find(l => /\b\w*(Error|Exception):/.test(l))
        || [...lineas].reverse().find(l => /^FAILED\b/.test(l))
        || lineas.at(-1) || "";
    return clave.replace(/^E\s+/, "").slice(0, 220);
}

/**
 * ¿El mensaje del dueño corrige al agente o le deja una regla? Devuelve el texto de la lección o "".
 * «recuerda: …», «regla: …», «de ahora en adelante …» se guardan tal cual; una corrección («no, eso está mal…»)
 * solo cuenta si el agente acababa de contestar algo que no era una pregunta (un «no» a «¿lo hago?» no es error).
 */
export function leccionDeChat(texto, anteriorDelAgente = "") {
    const t = String(texto || "").trim();
    const regla = t.match(/^(?:recuerda|aprende|regla|anota|de ahora en adelante|a partir de ahora)\b\s*(?:que\b)?\s*[:,-]?\s*(.+)/is);
    if (regla && regla[1].trim().length >= 6) return regla[1].trim();
    if (t.length < 12 || !anteriorDelAgente || /\?\s*$/.test(String(anteriorDelAgente).trim())) return "";
    if (/^(no\b|nop\b|mal\b|eso no|est[aá] mal|incorrect|te equivocaste|equivocad|corrige|corr[ií]gelo|no es as[ií]|te dije|ya te dije|otra vez|de nuevo te|por qu[eé] (hiciste|cambiaste|pusiste)|¿por qu[eé] (hiciste|cambiaste|pusiste))/i.test(t))
        return `El dueño te corrigió: «${t.replace(/\s+/g, " ").slice(0, 260)}»`;
    return "";
}

const EVENTOS = {
    acierto:      { intentos: 1, aciertos: 1 },    // código: pasó QA y las pruebas
    devueltoQA:   { intentos: 1, devueltosQA: 1 },
    falloPruebas: { intentos: 1, fallosPruebas: 1 },
    aprobado:     { aprobados: 1 },                // el dueño lo pasó a main
    rechazado:    { rechazados: 1 },
    qaAcierto:    { revisados: 1, qaAciertos: 1 }, // lo que aprobó pasó las pruebas
    qaFallo:      { revisados: 1, qaFallos: 1 },   // aprobó algo que falló o que el dueño rechazó
    piezaAprobada:  { piezas: 1, piezasAprobadas: 1 },   // contenido: el dueño publicó la pieza en la que trabajó
    piezaRechazada: { piezas: 1, piezasRechazadas: 1 },
    respuesta:    { respuestas: 1 },               // chat
    corregido:    { corregidas: 1 }
};

/** Suma un evento a la hoja de vida del agente (y al modelo del puesto que hizo el trabajo, si se sabe). */
export async function anotar(fs, ag, evento, modelo = "") {
    const suma = EVENTOS[evento];
    const agenteId = typeof ag === "string" ? ag : ag?.id;
    if (!agenteId || !suma) return null;
    const d = (await fs.get(`OficinaDesempeno/${agenteId}`).catch(() => null)) || {};
    const nuevo = { ...contadores(d), actualizadoEn: new Date() };
    for (const [k, v] of Object.entries(suma)) nuevo[k] = (d[k] || 0) + v;
    await fs.set(`OficinaDesempeno/${agenteId}`, nuevo);
    await fs.set(`Agentes/${agenteId}`, { desempeno: resumen(nuevo) }).catch(() => {});
    const puesto = typeof ag === "object" ? puestoDe(ag) : "";
    if (modelo && suma.intentos && puesto) {
        const p = (await fs.get(`OficinaDesempeno/p-${puesto}`).catch(() => null)) || {};
        const modelos = { ...(p.modelos || {}) };
        const m = modelos[clave(modelo)] || { id: modelo, intentos: 0, aciertos: 0 };
        modelos[clave(modelo)] = { id: modelo, intentos: m.intentos + 1, aciertos: m.aciertos + (suma.aciertos || 0) };
        await fs.set(`OficinaDesempeno/p-${puesto}`, { puesto, modelos, actualizadoEn: new Date() });
    }
    return nuevo;
}

const CONTADORES = Object.keys(Object.assign({}, ...Object.values(EVENTOS)));
const contadores = (d) => Object.fromEntries(CONTADORES.map(k => [k, d[k] || 0]));
const clave = (modelo) => String(modelo).replace(/[^\w-]+/g, "_").slice(0, 120);

/** Lo que se ve junto al nombre, según el trabajo que hace el agente. */
export function resumen(d) {
    const r = (aciertos, total, texto) => ({ aciertos, total, texto });
    if (d.intentos) return r(d.aciertos || 0, d.intentos, `${d.aciertos || 0}/${d.intentos} cambios a la primera`);
    if (d.revisados) return r(d.qaAciertos || 0, d.revisados, `${d.qaAciertos || 0}/${d.revisados} bien revisados`);
    if (d.piezas) return r(d.piezasAprobadas || 0, d.piezas, `${d.piezasAprobadas || 0}/${d.piezas} piezas aprobadas`);
    if (d.respuestas) {
        const bien = Math.max(0, d.respuestas - (d.corregidas || 0));
        return r(bien, d.respuestas, `${bien}/${d.respuestas} respuestas sin corrección`);
    }
    return r(0, 0, "");
}

/**
 * Ordena la cadena de modelos por el historial del puesto: los que tienen ≥3 intentos van por tasa de acierto
 * (con un empujón bayesiano para que 1/1 no gane a 8/10); los nuevos quedan en el medio. Nunca quita modelos.
 */
export function ordenarPorDesempeno(ids, d) {
    const ms = d?.modelos || {};
    const tasa = (id) => { const m = ms[clave(id)]; return m && m.intentos >= MIN_MUESTRA ? (m.aciertos + 1) / (m.intentos + 2) : null; };
    return ids.map((id, i) => ({ id, i, t: tasa(id) ?? 0.5 }))
        .sort((a, b) => (b.t - a.t) || (a.i - b.i))
        .map(x => x.id);
}

/** La cadena del agente ya ordenada por lo que ha rendido su puesto. */
export async function cadenaOrdenada(fs, ag, ids) {
    const puesto = puestoDe(ag);
    if (!fs || !puesto || ids.length < 2) return ids;
    const d = await fs.get(`OficinaDesempeno/p-${puesto}`).catch(() => null);
    return ordenarPorDesempeno(ids, d);
}
