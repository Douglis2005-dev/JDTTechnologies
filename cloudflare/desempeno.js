/**
 * Memoria y hoja de vida de los agentes de IT (desarrollador, SEO y QA).
 *
 * Los modelos no cambian por dentro: «aprender» aquí es (1) guardar cada error como una lección corta que el
 * agente lee antes de volver a trabajar, y (2) llevar la cuenta de aciertos por agente y por modelo, para que la
 * oficina le dé primero el trabajo al modelo que mejor rinde y el dueño vea en quién confiar.
 *
 * Lecciones:  OficinaLecciones/{huella}  { tipo: "codigo"|"seo", para: "dev"|"qa", texto, origen, veces, fecha, cambio, pedido }
 *             (las viejas, sin «para», son del desarrollador). La huella evita repetir la misma lección: si vuelve
 *             a pasar, sube «veces» y se refresca la fecha.
 * Hoja de vida: OficinaDesempeno/{agenteId}  contadores + modelos{id: {intentos, aciertos}}, y un resumen en
 *             Agentes/{id}.desempeno para pintarlo junto al nombre.
 */

const MAX_TEXTO = 400;
const MIN_MUESTRA = 3;   // intentos de un modelo antes de dejar que su historial lo suba o lo baje en la lista

/** Huella estable de una lección: sin números, rutas ni mayúsculas, para que el mismo error cuente una vez. */
export function huellaLeccion(tipo, para, texto) {
    const base = `${tipo}|${para}|` + String(texto).toLowerCase()
        .normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[\w./-]*\/[\w./-]+/g, "")     // rutas
        .replace(/\d+([.,]\d+)?/g, "#")
        .replace(/[^a-z#]+/g, " ").trim().slice(0, 160);
    let h = 5381;
    for (let i = 0; i < base.length; i++) h = ((h << 5) + h + base.charCodeAt(i)) >>> 0;
    return "l" + h.toString(36);
}

export async function registrarLeccion(fs, { tipo, para = "dev", texto, origen, cambio = "", pedido = "" }) {
    texto = String(texto || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXTO);
    if (!texto || !tipo) return null;
    const id = huellaLeccion(tipo, para, texto);
    const antes = await fs.get(`OficinaLecciones/${id}`).catch(() => null);
    await fs.set(`OficinaLecciones/${id}`, { tipo, para, texto, origen, cambio, pedido: String(pedido).slice(0, 300), veces: (antes?.veces || 0) + 1, fecha: new Date() });
    return id;
}

/** Las lecciones más recientes de un agente, listas para el prompt. Las que se repiten van marcadas. */
export async function leerLecciones(fs, tipo, para = "dev", n = 8) {
    const todas = await fs.where("OficinaLecciones", "tipo", tipo, 60).catch(() => []);
    return todas.filter(l => (l.para || "dev") === para)
        .sort((a, b) => new Date(b.fecha || 0) - new Date(a.fecha || 0))
        .slice(0, n)
        .map(l => `- ${l.texto}${l.origen ? ` (${l.origen}${l.veces > 1 ? `, ${l.veces} veces` : ""})` : ""}`)
        .join("\n");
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

const EVENTOS = {
    acierto:      { intentos: 1, aciertos: 1 },   // su cambio pasó QA y las pruebas
    devueltoQA:   { intentos: 1, devueltosQA: 1 },
    falloPruebas: { intentos: 1, fallosPruebas: 1 },
    aprobado:     { aprobados: 1 },               // el dueño lo pasó a main
    rechazado:    { rechazados: 1 },
    qaAcierto:    { revisados: 1, qaAciertos: 1 }, // lo que aprobó pasó las pruebas / lo que devolvió no llegó roto
    qaFallo:      { revisados: 1, qaFallos: 1 }    // aprobó algo que falló o que el dueño rechazó
};

/** Suma un evento a la hoja de vida del agente (y del modelo que hizo el trabajo, si se sabe). */
export async function anotar(fs, agenteId, evento, modelo = "") {
    const suma = EVENTOS[evento];
    if (!agenteId || !suma) return null;
    const d = (await fs.get(`OficinaDesempeno/${agenteId}`).catch(() => null)) || {};
    const nuevo = { ...pick(d), actualizadoEn: new Date() };
    for (const [k, v] of Object.entries(suma)) nuevo[k] = (d[k] || 0) + v;
    const modelos = { ...(d.modelos || {}) };
    if (modelo && suma.intentos) {
        const m = modelos[clave(modelo)] || { id: modelo, intentos: 0, aciertos: 0 };
        modelos[clave(modelo)] = { id: modelo, intentos: m.intentos + 1, aciertos: m.aciertos + (suma.aciertos || 0) };
    }
    nuevo.modelos = modelos;
    await fs.set(`OficinaDesempeno/${agenteId}`, nuevo);
    await fs.set(`Agentes/${agenteId}`, { desempeno: resumen(nuevo) }).catch(() => {});
    return nuevo;
}

const CONTADORES = ["intentos", "aciertos", "devueltosQA", "fallosPruebas", "aprobados", "rechazados", "revisados", "qaAciertos", "qaFallos"];
const pick = (d) => Object.fromEntries(CONTADORES.map(k => [k, d[k] || 0]));
const clave = (modelo) => String(modelo).replace(/[^\w-]+/g, "_").slice(0, 120);

/** Lo que se ve junto al nombre: «4/6 a la primera» o, para QA, «9/10 bien revisados». */
export function resumen(d) {
    if (d.revisados && !d.intentos) return { aciertos: d.qaAciertos || 0, total: d.revisados, texto: `${d.qaAciertos || 0}/${d.revisados} bien revisados` };
    if (!d.intentos) return { aciertos: 0, total: 0, texto: "" };
    return { aciertos: d.aciertos || 0, total: d.intentos, texto: `${d.aciertos || 0}/${d.intentos} cambios a la primera` };
}

/**
 * Ordena la cadena de modelos del agente por su historial: los que tienen ≥3 intentos van por tasa de acierto
 * (con un empujón bayesiano para que 1/1 no gane a 8/10); los nuevos conservan su lugar relativo detrás de los que
 * rinden bien y delante de los que rinden mal. Nunca quita modelos: solo cambia el orden.
 */
export function ordenarPorDesempeno(ids, d) {
    const ms = d?.modelos || {};
    const tasa = (id) => { const m = ms[clave(id)]; return m && m.intentos >= MIN_MUESTRA ? (m.aciertos + 1) / (m.intentos + 2) : null; };
    const neutro = 0.5;
    return ids.map((id, i) => ({ id, i, t: tasa(id) ?? neutro }))
        .sort((a, b) => (b.t - a.t) || (a.i - b.i))
        .map(x => x.id);
}

export async function desempenoDe(fs, agenteId) {
    return agenteId ? fs.get(`OficinaDesempeno/${agenteId}`).catch(() => null) : null;
}
