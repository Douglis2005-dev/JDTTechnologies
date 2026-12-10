/**
 * JDT TECHNOLOGICS — Agente de posicionamiento (trabaja junto a Sara, la de SEO)
 *
 * Cada cierto tiempo (Oficina/config.posicionamiento.cadaHoras) revisa en qué puesto de Google sale la página
 * para cada palabra clave y, además, lo que dice Google Search Console (posición media real, clics, impresiones).
 * Si una palabra no está entre los primeros puestos, le crea una tarea a Sara (destino "web"): ella propone el
 * cambio, pasa las pruebas y tú lo apruebas como siempre. Nunca toca la página por su cuenta.
 *
 * Fuentes (las dos son opcionales; usa la que tenga configurada):
 *   - Búsqueda en Google por palabra clave: secreto SERPER_API_KEY del worker (serper.dev, hay plan gratis).
 *   - Search Console: la cuenta de servicio de Firebase (FIREBASE_SERVICE_ACCOUNT) debe estar agregada como
 *     usuario del sitio en Search Console (Configuración → Usuarios y permisos).
 *
 * Estado en Oficina/posicion; configuración (editable desde la oficina) en Oficina/config.posicionamiento.
 * La revisión se hace en rondas de pocas palabras por turno para no pasar el límite de peticiones del worker.
 */

import { firestore, tokenGoogle } from "./firestore.js";
import { pedirCambio } from "./desarrollo.js";

export const ID_AGENTE_POS = "posicionamiento";
const POR_TURNO = 4;          // palabras que se buscan por turno del cron
const MAX_PALABRAS = 20;
const MAX_HISTORIAL = 60;
const SCOPE_GSC = "https://www.googleapis.com/auth/webmasters.readonly";

export const POS_BASE = {
    activo: true,
    cadaHoras: 24,
    sitio: "jdt.technologicsjdt.workers.dev",
    sitioGsc: "",
    palabras: [
        "desarrollo de software a medida Bogotá",
        "desarrollo de aplicaciones móviles Colombia",
        "automatización de procesos para empresas Colombia",
        "desarrollo web a medida Bogotá"
    ],
    meta: 10,
    crearTareas: true,
    maxTareas: 2,
    esperaDias: 14,
    pais: "co",
    idioma: "es"
};

/** Configuración con valores válidos (todo lo que falte o venga raro vuelve al valor base). */
export function reglaPos(config) {
    const c = { ...POS_BASE, ...(config?.posicionamiento || {}) };
    const num = (v, min, max, base) => { v = Number(v); return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : base; };
    const palabras = [...new Set((Array.isArray(c.palabras) ? c.palabras : String(c.palabras || "").split(/\r?\n/))
        .map(p => String(p).trim().replace(/\s+/g, " ")).filter(Boolean))].slice(0, MAX_PALABRAS);
    return {
        activo: c.activo !== false,
        cadaHoras: num(c.cadaHoras, 1, 24 * 14, POS_BASE.cadaHoras),
        sitio: dominioDe(c.sitio) || POS_BASE.sitio,
        sitioGsc: String(c.sitioGsc || "").trim(),
        palabras,
        meta: num(c.meta, 1, 50, POS_BASE.meta),
        crearTareas: c.crearTareas !== false,
        maxTareas: num(c.maxTareas, 0, 5, POS_BASE.maxTareas),
        esperaDias: num(c.esperaDias, 1, 90, POS_BASE.esperaDias),
        pais: String(c.pais || "co").toLowerCase().slice(0, 2),
        idioma: String(c.idioma || "es").toLowerCase().slice(0, 2)
    };
}

/** «https://www.ejemplo.com/ruta» → «ejemplo.com» */
export function dominioDe(t) {
    const s = String(t || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : "";
}

const hostDe = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
const esDelSitio = (url, sitio) => { const h = hostDe(url); return !!h && (h === sitio || h.endsWith("." + sitio)); };
export const slugPalabra = (p) => String(p).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "palabra";

/** Resultado de la búsqueda (formato de Serper: { organic: [{ title, link }] }) → puesto del sitio o null. */
export function posicionEnBusqueda(json, sitio) {
    const org = Array.isArray(json?.organic) ? json.organic : [];
    const i = org.findIndex(r => esDelSitio(r.link, sitio));
    return {
        posicion: i >= 0 ? i + 1 : null,
        url: i >= 0 ? org[i].link : "",
        arriba: org.filter(r => !esDelSitio(r.link, sitio)).slice(0, 3).map(r => ({ titulo: String(r.title || "").slice(0, 90), dominio: hostDe(r.link) }))
    };
}

/** Search Console: filas { keys:[consulta], clicks, impressions, position } → resumen para mostrar y decidir. */
export function resumenGsc(filas, meta = 10) {
    const f = (Array.isArray(filas) ? filas : []).map(r => ({
        consulta: String(r.keys?.[0] || ""), clics: Math.round(r.clicks || 0), impresiones: Math.round(r.impressions || 0), posicion: Math.round((r.position || 0) * 10) / 10
    })).filter(r => r.consulta);
    const consultas = [...f].sort((a, b) => b.impresiones - a.impresiones).slice(0, 15);
    // «Casi arriba»: ya sale en Google, pero fuera de la meta; un empujón basta.
    const oportunidades = f.filter(r => r.posicion > meta && r.posicion <= 30 && r.impresiones >= 3).sort((a, b) => b.impresiones - a.impresiones).slice(0, 8);
    const imp = f.reduce((s, r) => s + r.impresiones, 0);
    const media = imp ? Math.round(f.reduce((s, r) => s + r.posicion * r.impresiones, 0) / imp * 10) / 10 : null;
    return { consultas, oportunidades, impresiones: imp, clics: f.reduce((s, r) => s + r.clics, 0), posicionMedia: media };
}

/**
 * Sin clave de búsqueda, Search Console es la fuente: cada palabra clave toma la posición que Google reporta para esa consulta;
 * si no hay filas, la página todavía no aparece (sin impresiones). Las consultas «casi arriba» (puestos 11–30) se suman solas.
 * Si Search Console falló no se inventa nada.
 */
export function resultadosDeGsc(cfg, g) {
    if (!g || g.error) return [];
    const pos = new Map((g.consultas || []).concat(g.oportunidades || []).map(r => [slugPalabra(r.consulta), r.posicion]));
    const fila = (palabra) => { const x = pos.get(slugPalabra(palabra)); return { palabra, posicion: x ? Math.max(1, Math.round(x)) : null, fuente: "gsc", arriba: [] }; };
    const propias = cfg.palabras.map(fila);
    const ya = new Set(propias.map(r => slugPalabra(r.palabra)));
    const extra = (g.oportunidades || []).filter(r => !ya.has(slugPalabra(r.consulta))).slice(0, 5).map(r => fila(r.consulta));
    return [...propias, ...extra];
}

/** ¿Toca revisar? (por tiempo o porque lo pidieron). */
export function tocaRevisar(st, cfg, ahora = new Date()) {
    if (st?.ronda) return true;
    if (st?.solicitud) return true;
    if (!st?.ultima) return true;
    return ahora - new Date(st.ultima) >= cfg.cadaHoras * 3600 * 1000;
}

/** Palabras que merecen una tarea para Sara: fuera de la meta, sin tarea reciente; las más cercanas primero. */
export function palabrasParaTarea(resultados, tareas, cfg, ahora = new Date()) {
    return resultados
        .filter(r => !r.error && (r.posicion == null || r.posicion > cfg.meta))
        .filter(r => {
            const t = tareas?.[slugPalabra(r.palabra)];
            return !t || ahora - new Date(t) >= cfg.esperaDias * 86400000;
        })
        .sort((a, b) => (a.posicion ?? 999) - (b.posicion ?? 999))
        .slice(0, cfg.maxTareas);
}

/** Un solo pedido para Sara con todas las palabras de la revisión (un cambio, una aprobación). */
export function pedidoParaSara(rs, cfg) {
    const lista = (Array.isArray(rs) ? rs : [rs]).map((r, i) => {
        const donde = r.posicion ? `puesto ${r.posicion}` : r.fuente === "gsc" ? "sin aparecer todavía en Google (Search Console no registra impresiones)" : "fuera de los primeros 100 resultados";
        const arriba = (r.arriba || []).slice(0, 2).map(a => `${a.titulo} (${a.dominio})`).join("; ");
        return `${i + 1}) «${r.palabra}»: ${donde}.` + (arriba ? ` Arriba salen: ${arriba}.` : "");
    }).join(" ");
    return `Nico midió el posicionamiento. La meta es que la página esté entre los ${cfg.meta} primeros de Google y estas búsquedas todavía no llegan: ${lista} `
        + `Propón UN solo cambio concreto en la página (título, descripción, encabezados, texto o una página de servicio) que ayude a estas búsquedas, sin copiar a nadie.`;
}

/* ============================================
   Fuentes de datos
   ============================================ */
async function buscarSerper(env, palabra, cfg) {
    const r = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ q: palabra, gl: cfg.pais, hl: cfg.idioma, num: 100 })
    });
    if (!r.ok) throw Object.assign(new Error(`Serper respondió ${r.status}`), { fatal: [401, 402, 403, 429].includes(r.status) });
    return posicionEnBusqueda(await r.json(), cfg.sitio);
}

async function consultarGsc(env, cfg) {
    const token = await tokenGoogle(env, SCOPE_GSC);
    const fin = new Date(Date.now() - 2 * 86400000), ini = new Date(fin - 27 * 86400000);
    const d = (x) => x.toISOString().slice(0, 10);
    const sitios = cfg.sitioGsc ? [cfg.sitioGsc] : [`https://${cfg.sitio}/`, `sc-domain:${cfg.sitio}`];
    let ultimo = "";
    for (const s of sitios) {
        const r = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(s)}/searchAnalytics/query`, {
            method: "POST",
            headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
            body: JSON.stringify({ startDate: d(ini), endDate: d(fin), dimensions: ["query"], rowLimit: 100 })
        });
        if (r.ok) return { sitio: s, ...resumenGsc((await r.json()).rows, cfg.meta) };
        const det = await r.json().then(j => String(j?.error?.message || "")).catch(() => "");
        if (/has not been used|is disabled|accessNotConfigured/i.test(det))
            ultimo = "Falta activar la API «Google Search Console API» en el proyecto de Google Cloud de la cuenta de servicio (APIs y servicios → Biblioteca → Search Console API → Habilitar).";
        else if (r.status === 403 || r.status === 404)
            ultimo = `Search Console no deja ver «${s}» con la cuenta de servicio (${r.status}${det ? ": " + det.slice(0, 140) : ""}). Revisa que su correo esté en Usuarios y permisos de ESA propiedad.`;
        else ultimo = `Search Console respondió ${r.status}${det ? ": " + det.slice(0, 140) : ""}`;
    }
    return { error: ultimo };
}

async function estadoAgente(fs, estado, burbuja) {
    const a = await fs.get(`Agentes/${ID_AGENTE_POS}`).catch(() => null);
    if (!a) return;   // si no existe el agente no se crea un documento a medias
    await fs.set(`Agentes/${ID_AGENTE_POS}`, { estado, burbuja, actualizadoEn: new Date() }).catch(() => {});
}

/* Cada revisión se ve en la oficina como una tarea (OficinaTareas) con sus pasos, igual que las de equipo. */
const paso = (tarea, estado, resultado = "", agente = ID_AGENTE_POS) => ({ agente, area: "it", tarea, estado, resultado, modelo: "" });
const planDe = (b, g, c, sara = ["pendiente"]) => [
    paso("Buscar cada palabra clave en Google", ...b),
    paso("Consultar Search Console (datos reales de Google)", ...g),
    paso("Pasarle a Sara los cambios que hay que hacer", ...c),
    paso("Proponer el cambio, pasar las pruebas y aplicarlo (con tu aprobación)", ...sara, "seo")
];
async function guardarTarea(fs, id, datos) {
    if (!id) return;
    await fs.set(`OficinaTareas/${id}`, { ...datos, actualizadoEn: new Date() }).catch(() => {});
}

/** Lo que Nico le cuenta al grupo de IT (y a Sara) al terminar una revisión. */
export function mensajeParaGrupo({ resultados, creadas, rechazos = [], g, cfg, hayBusqueda, fatal = "" }) {
    const pos = (r) => r.posicion ? `puesto ${r.posicion}` : r.fuente === "gsc" ? "sin impresiones" : "fuera del top 100";
    const dentro = resultados.filter(r => r.posicion && r.posicion <= cfg.meta).length;
    const partes = [];
    if (fatal) partes.push(`No pude buscar en Google: ${fatal}`);
    else if (!resultados.length) partes.push("Revisé Search Console, pero no tengo palabras clave para medir todavía.");
    else partes.push(`Revisé ${resultados.length} palabras clave${hayBusqueda ? "" : " con Search Console"}: ${dentro} están entre los ${cfg.meta} primeros.`);
    if (g && !g.error) partes.push(`En Google, la página tiene ${g.impresiones ?? 0} impresiones y ${g.clics ?? 0} clics en 28 días.`);
    else if (g?.error) partes.push(`Search Console no respondió: ${g.error}`);
    const mejoras = resultados.filter(r => r.posicion && r.anterior && r.posicion !== r.anterior)
        .map(r => `«${r.palabra}» pasó del #${r.anterior} al #${r.posicion} ${r.posicion < r.anterior ? "▲" : "▼"}`);
    if (mejoras.length) partes.push("Cambios desde la última revisión: " + mejoras.join("; ") + ".");
    if (creadas.length) partes.push(`Sara, te dejé UNA tarea con ${creadas.length} palabra${creadas.length > 1 ? "s" : ""}: ` + creadas.map(n => { const r = resultados.find(x => x.palabra === n); return `«${n}» (${r ? pos(r) : "—"})`; }).join(", ") + ". Propón un solo cambio; yo sigo tu avance en la tarea y vuelvo a medir en la próxima revisión.");
    else if (rechazos.length) partes.push("No pude pasarle tareas a Sara: " + rechazos.join("; "));
    else if (resultados.length && cfg.crearTareas) partes.push("Por ahora no hay nada nuevo para Sara (todo en la meta o ya pedido hace poco).");
    return partes.join(" ");
}

/** Botón «Revisar ahora»: se atiende en el próximo turno del cron (el navegador no espera). */
export async function solicitarPosicion(env, quien = "", fs = firestore(env)) {
    await fs.set("Oficina/posicion", { solicitud: { en: new Date().toISOString(), por: quien } });
    return { encolado: true, mensaje: "Listo: Nico revisa las posiciones en los próximos minutos." };
}

/**
 * Un turno del agente: avanza la ronda de búsquedas y, al terminar, guarda el resultado y le pasa tareas a Sara.
 * "fuentes" permite probarlo sin red.
 */
export async function revisarPosicion(env, fs = firestore(env), opciones = {}) {
    try { return await turnoPosicion(env, fs, opciones); }
    catch (err) {
        // Un fallo no se pierde en los logs: queda escrito donde lo ves (panel Posicionamiento).
        await fs.set("Oficina/posicion", { error: `Nico falló en su turno: ${err.message}`, solicitud: null }).catch(() => {});
        await estadoAgente(fs, "libre", "Tuve un error en mi turno").catch(() => {});
        return { error: err.message };
    }
}

/** «Revisar ahora»: deja la petición y hace el primer turno en el momento (el cron sigue con lo que falte). */
export async function revisarAhora(env, quien = "", fs = firestore(env)) {
    await solicitarPosicion(env, quien, fs);
    const r = await revisarPosicion(env, fs);
    if (!r) return { mensaje: "Nico no tenía nada que revisar (está desactivado en la configuración)." };
    if (r.error && !r.terminada) return { mensaje: `Nico falló: ${r.error}`, error: true };
    if (r.avance) return { mensaje: `Nico va por la palabra ${r.avance} de ${r.total}; sigue en los próximos minutos.` };
    return { mensaje: `Listo: ${r.dentro} de ${r.total} palabras están en la meta` + (r.creadas?.length ? ` y le pasó ${r.creadas.length} tarea(s) a Sara.` : ".") + (r.error ? " Aviso: " + r.error : "") };
}

/** Mientras Sara trabaja, la tarea de Nico muestra en qué va su cambio y se cierra cuando ella termina. */
export async function seguirCambio(fs, st) {
    const seg = st?.seguimiento;
    if (!seg?.cambioId || !seg.tareaId) return null;
    const c = await fs.get(`Propuestas/${seg.cambioId}`).catch(() => null);
    const e = String(c?.estado || "");
    let estado = "trabajando", texto, cierra = null;
    if (!c) { estado = "omitido"; texto = "El cambio ya no existe."; cierra = "terminada"; }
    else if (e === "cambio_aplicado") { estado = "hecho"; texto = `Sara aplicó el cambio${c.commit ? " (commit " + String(c.commit).slice(0, 7) + ")" : ""}: ${String(c.resumen || "").slice(0, 500)}`; cierra = "terminada"; }
    else if (/descartado|rechazado/.test(e)) { estado = "omitido"; texto = "El cambio se descartó o lo rechazaste."; cierra = "terminada"; }
    else if (e === "cambio_error") { estado = "error"; texto = `El cambio falló: ${String(c.error || "").slice(0, 400)}`; cierra = "error"; }
    else if (/listo|mostrado/.test(e)) texto = `Sara terminó la propuesta y las pruebas pasaron: espera tu aprobación en la bandeja de cambios.\n${String(c.resumen || "").slice(0, 500)}`;
    else if (/probando|aplicando/.test(e)) texto = "Sara está probando el cambio en GitHub.";
    else texto = "Sara está analizando el pedido de Nico.";
    if (estado === seg.estado && texto === seg.texto && !cierra) return null;
    const t = await fs.get(`OficinaTareas/${seg.tareaId}`).catch(() => null);
    if (t?.plan?.length >= 4) {
        const plan = t.plan.map((x, i) => i === 3 ? { ...x, estado, resultado: texto } : x);
        await guardarTarea(fs, seg.tareaId, { plan, ...(cierra ? { estado: cierra, resumen: texto } : {}) });
    }
    await fs.set("Oficina/posicion", { seguimiento: cierra ? null : { ...seg, estado, texto } });
    if (cierra) {
        await fs.add("Agentes/grupo-area-it/mensajes", { de: "agente", agente: ID_AGENTE_POS, modelo: "", creadoEn: new Date(),
            texto: `${cierra === "error" ? "Sara no pudo terminar el cambio de posicionamiento." : "Cerré el cambio de posicionamiento con Sara."} ${texto} Vuelvo a medir en la próxima revisión para ver si sirvió.`.slice(0, 1200) }).catch(() => {});
    }
    return { cambio: e, cierra };
}

async function turnoPosicion(env, fs, { ahora = new Date(), fuentes = {} } = {}) {
    const config = (await fs.get("Oficina/config")) || {};
    const cfg = reglaPos(config);
    if (!cfg.activo) return null;
    let st = (await fs.get("Oficina/posicion")) || {};
    await seguirCambio(fs, st).catch(() => {});
    if (!tocaRevisar(st, cfg, ahora)) return null;
    if (st.seguimiento) st = (await fs.get("Oficina/posicion")) || st;

    const buscar = fuentes.buscar || ((p) => buscarSerper(env, p, cfg));
    const gsc = fuentes.gsc || (() => consultarGsc(env, cfg));
    const hayBusqueda = !!(fuentes.buscar || env.SERPER_API_KEY);
    const ronda = st.ronda || { inicio: ahora.toISOString(), hechos: {} };
    await estadoAgente(fs, "trabajando", "Revisando en qué puesto sale la página…");
    const saraAhora = st.seguimiento ? [st.seguimiento.estado || "trabajando", st.seguimiento.texto || ""] : ["pendiente"];
    if (!ronda.tareaId && st.seguimiento?.tareaId) ronda.tareaId = st.seguimiento.tareaId;   // la tarea sigue abierta: se reutiliza
    if (!ronda.tareaId) {
        const manual = !!st.solicitud;
        ronda.tareaId = await fs.add("OficinaTareas", {
            objetivo: `Revisión de posicionamiento (${manual ? "pedida por " + (st.solicitud.por || "ti") : "automática"}): ${cfg.palabras.length} palabra${cfg.palabras.length === 1 ? "" : "s"} clave`,
            estado: "en curso", areas: ["it"], creadoPor: manual ? (st.solicitud.por || "") : "automático", creadoEn: new Date(), actualizadoEn: new Date(),
            plan: planDe(hayBusqueda ? ["trabajando"] : ["omitido", "Falta SERPER_API_KEY"], ["pendiente"], ["pendiente"])
        }).catch(() => "");
    }

    let fatal = "";
    if (hayBusqueda) {
        const faltan = cfg.palabras.filter(p => !ronda.hechos[p]);
        for (const p of faltan.slice(0, POR_TURNO)) {
            try { ronda.hechos[p] = { palabra: p, ...(await buscar(p)) }; }
            catch (err) {
                ronda.hechos[p] = { palabra: p, error: err.message };
                if (err.fatal) { fatal = err.message + " (revisa la clave SERPER_API_KEY o la cuota)."; break; }
            }
        }
        if (!fatal && cfg.palabras.some(p => !ronda.hechos[p])) {
            await fs.set("Oficina/posicion", { ronda, solicitud: null });
            await guardarTarea(fs, ronda.tareaId, { plan: planDe(["trabajando", `${Object.keys(ronda.hechos).length} de ${cfg.palabras.length} palabras revisadas`], ["pendiente"], ["pendiente"], saraAhora) });
            return { avance: Object.keys(ronda.hechos).length, total: cfg.palabras.length };
        }
    }

    // Ronda completa: Search Console, comparación con la vez anterior y tareas para Sara.
    const previos = new Map((st.resultados || []).map(r => [r.palabra, r.posicion ?? null]));
    const g = await gsc().catch(err => ({ error: err.message }));
    const base = hayBusqueda ? cfg.palabras.map(p => ronda.hechos[p]).filter(Boolean) : resultadosDeGsc(cfg, g);
    const resultados = base.map(r => ({ ...r, anterior: previos.has(r.palabra) ? previos.get(r.palabra) : undefined }));

    const dentro = resultados.filter(r => r.posicion && r.posicion <= cfg.meta).length;
    const tareas = { ...(st.tareas || {}) };
    const creadas = [], rechazos = [];
    let seg = st.seguimiento || null, pedidoTxt = "";
    const candidatas = cfg.crearTareas && cfg.maxTareas > 0 && !fatal ? palabrasParaTarea(resultados, tareas, cfg, ahora) : [];
    if (candidatas.length) {
        const crear = fuentes.pedirCambio || pedirCambio;
        pedidoTxt = pedidoParaSara(candidatas, cfg);
        const res = await crear(env, { destino: "web", origen: "posicionamiento", firma: "posicionamiento", pedido: pedidoTxt,
            contexto: JSON.stringify(candidatas.map(r => ({ palabra: r.palabra, posicion: r.posicion, arriba: r.arriba }))).slice(0, 1500) }, fs).catch(err => ({ omitido: err.message }));
        if (res?.id && !res.omitido) {
            for (const r of candidatas) { tareas[slugPalabra(r.palabra)] = ahora.toISOString(); creadas.push(r.palabra); }
            seg = { tareaId: ronda.tareaId, cambioId: res.id, estado: "trabajando", texto: "Sara está analizando el pedido de Nico.", mensaje: pedidoTxt, palabras: creadas.slice() };
        } else {
            rechazos.push(res?.omitido || "no se pudo crear el pedido");
            if (res?.id && !seg) seg = { tareaId: ronda.tareaId, cambioId: res.id, estado: "trabajando", texto: "Sara ya tenía un cambio de posicionamiento abierto." };
        }
    }

    const resumen = hayBusqueda || !g.error ? `${dentro} de ${resultados.length} palabras están entre los ${cfg.meta} primeros${hayBusqueda ? "" : " (según Search Console)"}` : "Sin clave de búsqueda y Search Console no respondió";
    const historial = [...(st.historial || []), { fecha: ahora.toISOString(), dentro, total: resultados.length, posicionMedia: g.posicionMedia ?? null, clics: g.clics ?? null }].slice(-MAX_HISTORIAL);
    await fs.set("Oficina/posicion", {
        ultima: ahora.toISOString(), ronda: null, solicitud: null, resultados, gsc: g, tareas, historial,
        error: fatal || (hayBusqueda ? "" : "Sin SERPER_API_KEY se usa solo Search Console (no se mide el puesto exacto de palabras que aún no aparecen)."),
        resumen, tareasCreadas: creadas, seguimiento: seg
    });
    const lineas = resultados.map(r => `• ${r.palabra}: ${r.error ? "error (" + r.error + ")" : r.posicion ? "puesto " + r.posicion : r.fuente === "gsc" ? "sin impresiones en Google" : "fuera del top 100"}`).join("\n");
    const fmt = (iso) => new Date(iso).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "America/Bogota" });
    const enEspera = resultados.filter(r => tareas[slugPalabra(r.palabra)] && !creadas.includes(r.palabra))
        .map(r => `«${r.palabra}» (pedida el ${fmt(tareas[slugPalabra(r.palabra)])}, la vuelvo a pedir el ${fmt(new Date(new Date(tareas[slugPalabra(r.palabra)]).getTime() + cfg.esperaDias * 86400000))})`);
    let pasoNico;
    if (creadas.length) pasoNico = ["hecho", `Nico le pidió a Sara UN cambio con estas palabras: ${creadas.join(", ")}.\n\nMensaje de Nico para Sara:\n${pedidoTxt}`];
    else if (rechazos.length && seg) pasoNico = ["hecho", `Sara ya tenía abierto un cambio de posicionamiento; lo sigo ahí (${rechazos.join("; ")}).\n\nLo que Nico le quería pedir:\n${pedidoTxt}`];
    else if (rechazos.length) pasoNico = ["error", `No se pudo pedir el cambio: ${rechazos.join("; ")}\n\nLo que Nico le quería pedir a Sara:\n${pedidoTxt}`];
    else if (seg?.mensaje) pasoNico = ["hecho", `Nico ya le pasó esto a Sara y sigue su avance:\n${seg.mensaje}`];
    else pasoNico = ["omitido", !cfg.crearTareas ? "Desactivado en la configuración"
        : enEspera.length ? `Nada nuevo para Sara: ${enEspera.join("; ")}.` : "Nada que pasarle: todo está dentro de la meta."];
    const falla = fatal || (hayBusqueda ? "" : "Sin clave de búsqueda");
    await guardarTarea(fs, ronda.tareaId, {
        estado: fatal ? "error" : seg ? "en curso" : "terminada",
        plan: planDe(hayBusqueda ? [fatal ? "error" : "hecho", fatal || `${resultados.length} palabras revisadas · ${dentro} dentro del top ${cfg.meta}\n${lineas}`] : ["omitido", "Sin SERPER_API_KEY: las posiciones salen de Search Console"],
            [g.error ? "error" : "hecho", g.error || `Posición media ${g.posicionMedia ?? "—"} · ${g.clics ?? 0} clics · ${g.impresiones ?? 0} impresiones (28 días)` + (hayBusqueda ? "" : `\n${lineas}`)],
            pasoNico,
            seg ? [seg.estado, seg.texto] : [creadas.length || rechazos.length ? "omitido" : "omitido", "Sin cambio que hacer en esta revisión"]),
        resumen: `${resumen}.${creadas.length ? " Le pasé un cambio a Sara con " + creadas.length + " palabra(s)." : ""}${g.error ? " Search Console: " + g.error : ""}${falla && !fatal ? " " + falla + "." : ""}`
    });
    // Nico habla en el grupo de IT para que se vea su trabajo y lo que le pasa a Sara.
    await fs.add("Agentes/grupo-area-it/mensajes", { de: "agente", agente: ID_AGENTE_POS, modelo: "", creadoEn: new Date(),
        texto: mensajeParaGrupo({ resultados, creadas, rechazos, g, cfg, hayBusqueda, fatal }).slice(0, 1200) }).catch(() => {});
    await estadoAgente(fs, "libre", creadas.length ? `Le pedí un cambio a Sara (${creadas.length} palabra${creadas.length > 1 ? "s" : ""})` : resumen);
    return { terminada: true, dentro, total: resultados.length, creadas, error: fatal || g.error || "" };
}
