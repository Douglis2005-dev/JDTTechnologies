/**
 * JDT TECHNOLOGICS — Oficina de agentes: chats, grupos y tareas de equipo procesados en el worker.
 *
 * Antes lo hacía el navegador: si cerrabas la página o el celular se bloqueaba, la llamada al modelo
 * se cortaba («Failed to fetch»). Ahora la página solo guarda tu mensaje y crea un PEDIDO; el worker
 * lo trabaja por fases y guarda cada respuesta en Firestore (la página las ve llegar en vivo).
 *
 *   POST /pedidos            { tipo: "chat", agente }                 -> responde el agente
 *                            { tipo: "grupo", grupo }                 -> contesta el líder, llama a otros, escribe a otra área
 *                            { tipo: "equipo", objetivo, areas? }     -> tarea de equipo (plan por área, pasos y resumen)
 *   POST /pedidos/:id/seguir -> avanza la siguiente fase
 *
 * Cada llamada HTTP avanza UNA fase (así cada fase tiene su propio límite de peticiones de Cloudflare).
 * Con la página abierta, la página pide «seguir» hasta terminar; si la cierras, el cron de cada minuto
 * sigue con una fase por turno. Un pedido tomado queda bloqueado BLOQUEO_MIN minutos (si una llamada
 * se corta a la mitad, el cron lo retoma después).
 *
 * Datos (servidor): OficinaPedidos/{id} { tipo, estado: pendiente|hecho|error, fase, ..., tomadoEn, intentos }
 * Lo que ve la página: Agentes/{id}/mensajes, Agentes/grupo-<id>/mensajes, OficinaTareas/{id} y el estado de cada agente.
 */
import { memoria, cadenaOrdenada, registrarLeccion, anotar, leccionDeChat } from "./desempeno.js";
import { firestore } from "./firestore.js";
import { chatConCadena, unirSistema } from "./oficina.js";
import { pedirCambio, pedirMuestra } from "./desarrollo.js";
import { reposDelAgente } from "./repos.mjs";
import { instruccionesArea, reglaJefes } from "./produccion.js";
import { auditarHtml } from "./seo-reglas.mjs";
import { avisar } from "./avisos.js";
import { esErrorDeCuota } from "./cuotas.js";
import {
    REGLAS_OFICINA, REGLAS_DESARROLLADOR, FORMATO_DESARROLLADOR, REGLAS_SEO, FORMATO_SEO, SCRIPTS, HORARIO_BASE, AREAS_BASE
} from "../JDTTechnologies/wwwroot/js/admin-oficina-textos.js";

const COL = "OficinaPedidos";
const BLOQUEO_MIN = 1.5;   // un pedido tomado se bloquea este rato; si la página se cierra a mitad de una fase, el cron lo retoma pronto
const MAX_INTENTOS = 3;
const MAX_LLAMADOS = 2;
const LIMITE_MODELO_MS = 100000;
const RAW_CONTENIDO = "https://raw.githubusercontent.com/Douglis2005-dev/jdt-contenido/main/";
const SITIO = "https://jdt.technologicsjdt.workers.dev";
const MAX_MATERIAL = 21000;

const recortar = (t, n) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const CAMPOS_RESPUESTA = ["respuesta", "texto", "mensaje", "reply", "answer", "response", "content"];
/**
 * Algunos modelos envuelven su JSON en una llave inventada ({".json": {"respuesta": …}}, {"data": {…}}): se
 * desenvuelve mientras haya una sola llave cuyo valor sea otro objeto, para que la respuesta no salga cruda.
 */
export function desenvolver(d) {
    for (let i = 0; i < 3 && d && typeof d === "object" && !Array.isArray(d); i++) {
        const llaves = Object.keys(d);
        if (llaves.length !== 1 || CAMPOS_RESPUESTA.includes(llaves[0]) || !d[llaves[0]] || typeof d[llaves[0]] !== "object" || Array.isArray(d[llaves[0]])) break;
        d = d[llaves[0]];
    }
    return d && typeof d === "object" ? d : {};
}
const leerJSON = (t) => { try { return desenvolver(JSON.parse(String(t).replace(/^```(?:json)?\s*|\s*```$/g, "").match(/\{[\s\S]*\}/)?.[0] || "{}")); } catch { return {}; } };

/**
 * Lo que dice un agente, listo para mostrar: si el modelo devolvió JSON en vez de texto, se toma su respuesta;
 * y se quita el «[Douglas] » que a veces copian del formato de los grupos.
 */
export function textoAgente(t) {
    let texto = String(t ?? "").trim();
    if (/^(```|\{)/.test(texto)) {
        const d = leerJSON(texto);
        const campo = CAMPOS_RESPUESTA.find(k => typeof d[k] === "string" && d[k].trim());
        if (campo) texto = d[campo].trim();
    }
    return texto.replace(/^\[[^\]\n]{1,40}\]\s*/, "").trim();
}
const minutosDesde = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? (Date.now() - d.getTime()) / 60000 : Infinity; };
const conEstado = (msg, status) => { const e = new Error(msg); e.status = status; return e; };
const rutaChat = (tipo, id) => tipo === "grupo" ? `Agentes/grupo-${id}/mensajes` : `Agentes/${id}/mensajes`;

/* ============================================
   API: crear y avanzar pedidos
   ============================================ */
export async function crearPedido(env, body, quien = "", fs = firestore(env)) {
    const tipo = body?.tipo;
    if (tipo === "chat" || tipo === "grupo") {
        const ref = String(tipo === "chat" ? body.agente : body.grupo || "").trim();
        if (!/^[\w-]{1,80}$/.test(ref)) throw conEstado("Falta el agente o el grupo", 400);
        // Un solo pedido abierto por chat: si ya hay uno, ese contestará también lo nuevo.
        const abierto = (await fs.where(COL, "clave", `${tipo}:${ref}`, 5)).find(p => p.estado === "pendiente");
        if (abierto) return { id: abierto.id, estado: "pendiente", fase: abierto.fase, reusado: true };
        const id = await fs.add(COL, { tipo, ref, clave: `${tipo}:${ref}`, estado: "pendiente", fase: "inicio", quien, intentos: 0, creadoEn: new Date(), actualizadoEn: new Date() });
        return { id, estado: "pendiente", fase: "inicio" };
    }
    if (tipo === "equipo") {
        const objetivo = String(body.objetivo || "").trim().slice(0, 400);
        if (!objetivo) throw conEstado("Escribe el objetivo de la tarea", 400);
        const of = await cargarOficina(fs);
        const grupos = gruposEquipo(of, Array.isArray(body.areas) ? body.areas.map(String) : []);
        if (!grupos.length) throw conEstado("Cada área necesita un líder y al menos un agente que trabaje.", 409);
        const tarea = { objetivo, estado: "planeando", plan: [], areas: grupos.map(g => g.id), creadoPor: quien, creadoEn: new Date(), actualizadoEn: new Date(),
            ...(body.origen && typeof body.origen === "object" ? { origen: body.origen } : {}) };
        const tareaId = await fs.add("OficinaTareas", tarea);
        const id = await fs.add(COL, { tipo, ref: tareaId, clave: `equipo:${tareaId}`, estado: "pendiente", fase: "planear:0", grupos, quien, intentos: 0, creadoEn: new Date(), actualizadoEn: new Date() });
        return { id, tarea: tareaId, estado: "pendiente", fase: "planear:0" };
    }
    throw conEstado("Tipo de pedido desconocido", 400);
}

/** Avanza UNA fase del pedido (si nadie más lo está trabajando). */
export async function avanzarPedido(env, id, fs = firestore(env)) {
    const p = await fs.get(`${COL}/${id}`);
    if (!p) throw conEstado("El pedido no existe", 404);
    if (p.estado !== "pendiente") return { id, estado: p.estado };
    if (p.pausado) return { id, estado: "pendiente", pausado: true };
    if (p.tomadoEn && minutosDesde(p.tomadoEn) < BLOQUEO_MIN) return { id, estado: "pendiente", fase: p.fase, ocupado: true };
    // Un pedido que se tomó varias veces sin terminar es uno que tumba al worker (CPU, límite de peticiones):
    // se cierra con aviso en vez de reintentarlo para siempre y tapar la cola de todos los chats.
    const tomas = (p.tomas || 0) + 1;
    if (tomas > MAX_TOMAS) {
        const msg = `El pedido se cortó ${MAX_TOMAS} veces sin terminar (el worker se quedó sin tiempo o sin peticiones). Escríbele de nuevo.`;
        await fs.set(`${COL}/${id}`, { estado: "error", ultimoError: msg, tomadoEn: null, actualizadoEn: new Date() });
        await fallo(fs, await cargarOficina(fs), p, msg).catch(() => {});
        return { id, estado: "error", error: msg };
    }
    // Cada toma lleva su propio sello: si esta ejecución se cortó o tardó más que el bloqueo y otra ya retomó el pedido,
    // la vieja no debe escribir una segunda respuesta (vigente() lo comprueba antes de guardar).
    const sello = Math.random().toString(36).slice(2, 10);
    // Candado condicional: si otra ejecución (el cron o la página) tomó el pedido entre la lectura y esta escritura, se cede
    // aquí mismo en vez de llamar a los modelos dos veces (antes las dos gastaban cuota y solo una guardaba).
    const fsCand = fs.setSiNoCambio ? fs : null;
    if (fsCand && !(await fsCand.setSiNoCambio(`${COL}/${id}`, { tomadoEn: new Date(), tomas, sello }, p._actualizado))) return { id, estado: "pendiente", fase: p.fase, ocupado: true };
    if (!fsCand) await fs.set(`${COL}/${id}`, { tomadoEn: new Date(), tomas, sello });
    p.vigente = async () => (await fs.get(`${COL}/${id}`).catch(() => null))?.sello === sello;
    const of = await cargarOficina(fs);
    try {
        const r = await FASES[p.tipo](env, fs, of, p);
        const fin = !r?.siguiente;
        if (!(await p.vigente())) return { id, estado: "pendiente", fase: p.fase, cedido: true };   // otra ejecución retomó el pedido
        await fs.set(`${COL}/${id}`, { ...(r?.datos || {}), fase: fin ? "fin" : r.siguiente, estado: fin ? "hecho" : "pendiente", tomadoEn: null, intentos: 0, tomas: 0, actualizadoEn: new Date() });
        if (fin) await avisoFinal(env, fs, of, p);
        return { id, estado: fin ? "hecho" : "pendiente", fase: fin ? "fin" : r.siguiente };
    } catch (err) {
        const intentos = (p.intentos || 0) + 1;
        const msg = String(err.message || err);
        if (intentos < MAX_INTENTOS) {
            await fs.set(`${COL}/${id}`, { intentos, tomas: 0, ultimoError: msg.slice(0, 800), tomadoEn: null, actualizadoEn: new Date() });
            return { id, estado: "pendiente", fase: p.fase, reintento: intentos, error: msg.slice(0, 300) };
        }
        await fs.set(`${COL}/${id}`, { estado: "error", ultimoError: msg.slice(0, 800), tomadoEn: null, actualizadoEn: new Date() });
        await fallo(fs, of, p, msg).catch(() => {});
        await avisar(env, { titulo: "La oficina no pudo terminar algo", cuerpo: msg, etiqueta: `${p.tipo}-${p.ref}` }, fs);
        return { id, estado: "error", error: msg.slice(0, 300) };
    }
}

/** El pedido (cola) que lleva una tarea de equipo. */
async function pedidoDeTarea(fs, id) {
    const lista = await fs.where(COL, "ref", id, 10).catch(() => []);
    return lista.filter(x => x.tipo === "equipo").sort((a, b) => new Date(b.creadoEn) - new Date(a.creadoEn))[0] || null;
}

/** «Pausar» una tarea de equipo: su cola se queda quieta hasta «Continuar». */
export async function pausarTarea(env, id, fs = firestore(env)) {
    const t = await fs.get(`OficinaTareas/${id}`);
    if (!t) throw conEstado("La tarea no existe", 404);
    const ped = await pedidoDeTarea(fs, id);
    if (!ped || ped.estado !== "pendiente") throw conEstado("Esta tarea no está avanzando; no hay nada que pausar", 409);
    await fs.set(`${COL}/${ped.id}`, { pausado: true });
    await fs.set(`OficinaTareas/${id}`, { pausada: true, actualizadoEn: new Date() });
    return { pausada: true };
}

export async function continuarTarea(env, id, fs = firestore(env)) {
    const t = await fs.get(`OficinaTareas/${id}`);
    if (!t) throw conEstado("La tarea no existe", 404);
    const ped = await pedidoDeTarea(fs, id);
    if (ped) await fs.set(`${COL}/${ped.id}`, { pausado: false, tomadoEn: null });
    await fs.set(`OficinaTareas/${id}`, { pausada: false, actualizadoEn: new Date() });
    return { pausada: false };
}

/**
 * «Reintentar» una tarea de equipo que se cayó por la cuota de los modelos: sigue desde el paso donde quedó.
 * Si la falla fue de otra cosa devuelve { reanudada: false } y la página sigue con su comportamiento de siempre (tarea nueva).
 */
export async function reanudarTarea(env, id, fs = firestore(env)) {
    const t = await fs.get(`OficinaTareas/${id}`);
    if (!t) throw conEstado("La tarea no existe", 404);
    const ped = await pedidoDeTarea(fs, id);
    if (!ped) return { reanudada: false, motivo: "No se encontró el pedido de esta tarea" };
    const plan = Array.isArray(t.plan) ? t.plan : [];
    const reinicio = { intentos: 0, tomas: 0, tomadoEn: null, ultimoError: "", pausado: false, actualizadoEn: new Date() };
    // Caso 1: el pedido entero se cortó por la cuota en una fase; se retoma en esa misma fase.
    if (ped.estado === "error" && esErrorDeCuota(ped.ultimoError)) {
        await fs.set(`${COL}/${ped.id}`, { ...reinicio, estado: "pendiente" });
        await fs.set(`OficinaTareas/${id}`, { estado: plan.length ? "en curso" : "planeando", pausada: false, actualizadoEn: new Date() });
        return { reanudada: true, desde: ped.fase };
    }
    // Caso 2: la tarea terminó, pero algunos pasos fallaron por la cuota; se rehacen solo esos.
    const caidos = plan.map((x, i) => ({ x, i })).filter(({ x }) => x.estado === "error" && esErrorDeCuota(x.resultado));
    if (caidos.length && ped.estado !== "pendiente") {
        for (const { x } of caidos) Object.assign(x, { estado: "pendiente", resultado: "", modelo: "" });
        await fs.set(`OficinaTareas/${id}`, { plan, estado: "en curso", pausada: false, actualizadoEn: new Date() });
        await fs.set(`${COL}/${ped.id}`, { ...reinicio, estado: "pendiente", fase: `paso:${caidos[0].i}` });
        return { reanudada: true, desde: `paso:${caidos[0].i}`, pasos: caidos.length };
    }
    return { reanudada: false, motivo: "La falla no fue por la cuota de los modelos" };
}

/**
 * La página se cerró a mitad de una fase: Cloudflare solo deja seguir ~30 s después de que se va el navegador y una respuesta
 * de modelo puede tardar más. Se suelta el bloqueo para que el cron retome el pedido en el siguiente minuto (sin esperar a que venza).
 */
export async function liberarPedido(env, id, fs = firestore(env)) {
    const p = await fs.get(`${COL}/${id}`);
    if (p && p.estado === "pendiente" && p.tomadoEn) await fs.set(`${COL}/${id}`, { tomadoEn: null });
}

/** Cron: una fase de un pedido pendiente por turno (el más viejo que no esté tomado). */
export async function atenderPedidos(env, fs = firestore(env)) {
    const pendientes = (await fs.where(COL, "estado", "pendiente", 20).catch(() => []))
        .filter(p => !p.pausado && (!p.tomadoEn || minutosDesde(p.tomadoEn) >= BLOQUEO_MIN))
        .sort((a, b) => new Date(a.creadoEn) - new Date(b.creadoEn));
    if (!pendientes.length) return null;
    return avanzarPedido(env, pendientes[0].id, fs);
}

/* ============================================
   La oficina tal como está (para prompts y decisiones)
   ============================================ */
// Lo único que el chat usa de cada propuesta o cambio (estadoReal, erroresRecientes).
const CAMPOS_PROPUESTA = ["clase", "estado", "tema.titulo", "nota", "creadaEn", "error", "errores", "pedido", "destino", "propuestaId"];
const MAX_TOMAS = 4;   // veces que un pedido se puede tomar sin terminar (el worker se cortó) antes de darlo por fallido

async function cargarOficina(fs) {
    const [agentes, config, docs, tareas, prod, chats] = await Promise.all([
        fs.list("Agentes").catch(() => []),
        fs.get("Oficina/config").then(c => c || {}).catch(() => ({})),
        fs.list("Propuestas", { orden: "creadaEn desc", limite: 15, campos: CAMPOS_PROPUESTA }).catch(() => []),
        fs.list("OficinaTareas", { orden: "creadoEn desc", limite: 6, campos: ["objetivo", "estado", "plan"] }).catch(() => []),
        fs.get("Oficina/produccion").then(c => c || {}).catch(() => ({})),
        fs.get("Oficina/chats").then(c => c || {}).catch(() => ({}))
    ]);
    return {
        agentes: agentes.filter(a => a.activo !== false).sort((a, b) => (b.esJefe === true) - (a.esJefe === true) || (a.orden ?? 99) - (b.orden ?? 99)),
        config, propuestas: docs.filter(p => p.clase !== "cambio"), cambios: docs.filter(p => p.clase === "cambio"), tareas, prod, chats,
        fs   // para que cada agente lea su memoria al contestar
    };
}

export const esDev = (a) => !!a && (a.id === "desarrollador" || /desarroll/i.test(a.rol || ""));
export const esSeo = (a) => !!a && a.id !== "posicionamiento" && (a.id === "seo" || /\bseo\b/i.test(a.rol || ""));
const esTecnico = (a) => esDev(a) || esSeo(a);
const areasDe = (of) => Array.isArray(of.config.areas) && of.config.areas.length ? of.config.areas : AREAS_BASE;
function areaDe(of, a) {
    const ids = areasDe(of).map(x => x.id);
    if (a?.area && ids.includes(a.area)) return a.area;
    return esTecnico(a) && ids.includes("it") ? "it" : ids[0];
}
const nombreArea = (of, id) => areasDe(of).find(x => x.id === id)?.nombre || id;
const miembrosArea = (of, id) => of.agentes.filter(a => areaDe(of, a) === id);
function liderArea(of, id) {
    const ar = areasDe(of).find(x => x.id === id);
    const ms = miembrosArea(of, id);
    return ms.find(a => a.id === ar?.lider) || ms.find(a => a.esJefe) || ms[0] || null;
}
const cuandoAsignar = (a) => (a.cuando || "").trim() || (esDev(a) ? "errores y fallos de ejecución de los scripts, y cambios a los scripts y plantillas de jdt-contenido (ve los errores reales y el código, y crea tareas de código que se prueban en GitHub)" : "");
const reglasGenerales = (of) => (of.config.reglas?.generales || "").trim() || REGLAS_OFICINA;
const reglasDev = (of) => (of.config.reglas?.desarrollador || "").trim() || REGLAS_DESARROLLADOR;

const ESTADO_PROP = { produciendo: "el equipo la está armando", validando: "revisando con los scripts", previsualizando: "generando el video de muestra", pendiente: "lista para que la veas y apruebes", publicando: "subiendo al repositorio", publicada: "publicada en el repositorio", rechazada: "rechazada", descartada: "no pasó la validación", error_previa: "no se pudo generar la muestra", error_publicar: "no se pudo subir al repositorio", error: "falló la producción" };
const ESTADO_CAMBIO = { cambio_en_curso: "en trabajo", cambio_probando: "probando en GitHub", cambio_listo: "listo para que lo revises", cambio_mostrado: "muestra lista", cambio_aplicando: "pasando a main", cambio_aplicado: "aplicado en main", cambio_rechazado: "rechazado", cambio_descartado: "no hacía falta tocar código", cambio_error: "no se pudo" };
const DIAS = [[1, "Lun"], [2, "Mar"], [3, "Mié"], [4, "Jue"], [5, "Vie"], [6, "Sáb"], [0, "Dom"]];
const horaTxt = (h) => h === 0 ? "12 a. m." : h < 12 ? `${h} a. m.` : h === 12 ? "12 m." : `${h - 12} p. m.`;
const fecha = (v) => { const d = new Date(v); return isNaN(d) ? "" : d.toLocaleString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); };
const dia = (v) => { const d = new Date(v); return isNaN(d) ? "" : d.toLocaleDateString("es-CO", { timeZone: "America/Bogota" }); };

/** Lo que de verdad pasa en la oficina (mismo bloque que armaba la página): así nadie inventa avances. */
function estadoReal(of, agente) {
    const ahora = new Date().toLocaleString("es-CO", { timeZone: "America/Bogota", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
    const h = { ...HORARIO_BASE, ...(of.config.produccion || {}) };
    const horario = h.activa === false || !h.horas?.length || !h.dias?.length ? "La producción automática está pausada."
        : `El equipo produce solo ${h.dias.length === 7 ? "todos los días" : DIAS.filter(([n]) => h.dias.map(Number).includes(n)).map(([, t]) => t).join(", ")} a las ${[...h.horas].map(Number).sort((a, b) => a - b).map(horaTxt).join(", ")}.`;
    const equipo = areasDe(of).flatMap(ar => {
        const ms = miembrosArea(of, ar.id);
        if (!ms.length) return [];
        return [`Área ${ar.nombre} (líder: ${liderArea(of, ar.id)?.nombre || "sin líder"}):`, ...ms.map(a => `- ${a.nombre}${a.id === agente.id ? " (tú)" : ""}, ${a.rol}: ${a.estado || "libre"}${a.burbuja ? ` («${recortar(a.burbuja, 60)}»)` : ""}`)];
    });
    const hoy = dia(new Date());
    const linea = (p) => "- " + [fecha(p.creadaEn), `«${p.tema?.titulo || "tema aún sin elegir"}»`, ESTADO_PROP[p.estado] || p.estado, p.nota ? `nota del revisor ${p.nota}/10` : "",
        /error|descartada/.test(p.estado || "") && p.error ? `error: ${recortar(p.error, 120)}` : ""].filter(Boolean).join(" · ");
    const deHoy = of.propuestas.filter(p => dia(p.creadaEn) === hoy);
    const bandeja = !of.propuestas.length ? ["La bandeja de aprobación está vacía."] : [
        deHoy.length ? `Propuestas creadas hoy (${deHoy.length}):` : "Hoy todavía no se ha creado ninguna propuesta.", ...deHoy.slice(0, 8).map(linea),
        ...(of.propuestas.some(p => dia(p.creadaEn) !== hoy) ? ["Últimas de días anteriores:", ...of.propuestas.filter(p => dia(p.creadaEn) !== hoy).slice(0, 4).map(linea)] : []),
        `Esperan tu aprobación: ${of.propuestas.filter(p => p.estado === "pendiente").length}.`];
    const u = of.prod.ultimoHorario;
    if (u?.en) bandeja.push(`Último turno automático (${fecha(u.en)}): ${u.iniciada ? "el equipo arrancó" : "no arrancó: " + (u.motivo || "sin motivo")}.`);
    const tareas = of.tareas.slice(0, 5).map(t => `- «${recortar(t.objetivo, 80)}»: ${t.estado || "?"}${t.plan?.length ? `, ${t.plan.filter(p => p.estado === "hecho").length} de ${t.plan.length} pasos` : ""}`);
    const cambios = of.cambios.slice(0, 6).map(c => `- ${c.destino === "web" ? "[SEO de la página] " : c.destino === "repo" ? `[${c.repoCfg?.repo || "repositorio"}] ` : ""}«${recortar(c.pedido, 80)}»: ${ESTADO_CAMBIO[c.estado] || c.estado}`);
    return [`ESTADO REAL DE LA OFICINA (${ahora}, hora de Bogotá). Es lo único que sabes del trabajo del equipo:`, horario,
        "Equipo ahora:", ...equipo, "Bandeja de aprobación (Reels y banners):", ...bandeja,
        tareas.length ? "Tareas de equipo recientes:" : "No hay tareas de equipo registradas.", ...tareas,
        ...(cambios.length ? ["Tareas de código y SEO (más nuevas primero):", ...cambios] : ["No hay tareas de código registradas."])
    ].join("\n").slice(0, 5000);
}

/** Llama al modelo del agente con sus reglas, las de su área y el estado real. */
async function modelo(env, of, agente, mensajes, { json = false, extra = "" } = {}) {
    const catalogo = Array.isArray(of.config.modelos) ? of.config.modelos : [];
    const cadena = agente.modelos?.length ? agente.modelos : catalogo.map(m => m.id);
    const limites = Object.fromEntries(catalogo.map(m => [m.id, m.limiteDia || 0]));
    const sistema = unirSistema([agente.prompt || "", reglasGenerales(of), instruccionesArea(of.config, agente), await memoria(of.fs, agente)], extra, estadoReal(of, agente));
    const orden = await cadenaOrdenada(of.fs, agente, cadena);
    return chatConCadena(env, { modelos: orden.map(id => ({ id, limiteDia: limites[id] || 0 })), sistema, mensajes, json, limiteMs: LIMITE_MODELO_MS, agente: agente.id, prioridad: "alta" });
}

const ponerEstado = (fs, id, estado, burbuja = "") => fs.set(`Agentes/${id}`, { estado, burbuja: textoAgente(burbuja), actualizadoEn: new Date() }).catch(() => {});

async function guardarMensaje(fs, of, tipo, ref, m) {
    if (m.de === "agente") m = { ...m, texto: textoAgente(m.texto) || "Listo." };
    await fs.add(rutaChat(tipo, ref), { ...m, creadoEn: new Date() });
    if (tipo !== "grupo") return;
    // Vista previa del último mensaje en la lista de grupos
    const de = m.de === "usuario" ? "Tú" : m.de === "sistema" ? "Oficina" : (of.agentes.find(a => a.id === m.agente)?.nombre || "Agente");
    const ultimos = { ...(of.chats.ultimos || {}), [ref]: { de, texto: recortar(m.texto, 70), en: new Date().toISOString() } };
    of.chats.ultimos = ultimos;
    await fs.set("Oficina/chats", { ultimos }).catch(() => {});
}

/**
 * El último mensaje del dueño: si deja una regla («recuerda: …») o corrige lo que el agente acaba de decir, queda
 * en la memoria del puesto de ese agente (en un grupo, del que habló justo antes) y cuenta en su hoja de vida.
 */
async function aprenderDeChat(fs, of, docs, agente) {
    const ultimo = docs[docs.length - 1];
    const previo = [...docs.slice(0, -1)].reverse().find(m => m.de !== "sistema");
    const quien = agente || of.agentes.find(a => a.id === previo?.agente);
    if (!quien || ultimo?.de !== "usuario") return;
    const anterior = previo && previo.de !== "usuario" ? previo.texto : "";
    const leccion = leccionDeChat(ultimo.texto, anterior);
    if (!leccion) return;
    await registrarLeccion(fs, { puesto: quien, texto: leccion, origen: "chat con el dueño" });
    if (/^El dueño te corrigió/.test(leccion)) await anotar(fs, quien, "corregido");
}

async function historial(fs, tipo, ref, n = 12) {
    // Sin .catch: si Firestore no devuelve el historial, el error se ve en el chat (antes el pedido se daba
    // por «hecho» con un historial vacío y el agente no contestaba nada).
    const docs = await fs.list(rutaChat(tipo, ref), { orden: "creadoEn desc", limite: n });
    return docs.reverse();
}

/* ============================================
   Responder como un agente (Andrés y Sara trabajan de verdad)
   ============================================ */
async function responder(env, fs, of, a, mensajes, quien) {
    if (esDev(a)) return responderDev(env, fs, of, a, mensajes, quien);
    if (esSeo(a)) return responderSeo(env, fs, of, a, mensajes, quien);
    const repos = reposDelAgente(of.config, a.id);
    if (repos.length) return responderRepo(env, fs, of, a, repos, mensajes, quien);
    return modelo(env, of, a, mensajes);
}

function erroresRecientes(of) {
    const props = of.propuestas.filter(p => /error|descartada/.test(p.estado || "") && (p.error || p.errores?.length)).slice(0, 3)
        .map(p => ({ titulo: `Propuesta «${p.tema?.titulo || p.id}» (${p.estado})`, texto: String(p.error || p.errores.join("\n")) }));
    const cambios = of.cambios.filter(c => c.estado === "cambio_error" && c.error).slice(0, 2)
        .map(c => ({ titulo: `Tarea de código «${recortar(c.pedido, 60)}»`, texto: String(c.error) }));
    return [...props, ...cambios];
}

async function materialDev(of, mensajes) {
    const errores = erroresRecientes(of);
    const charla = mensajes.slice(-6).map(m => m.content).join("\n");
    const lineas = {};
    for (const e of errores) for (const m of e.texto.matchAll(/([\w-]+\.py)", line (\d+)/g)) (lineas[m[1]] ||= new Set()).add(+m[2]);
    let archivos = SCRIPTS.filter(f => charla.includes(f));
    if (!archivos.length && /archiv|c[oó]digo|script|log|traza|error/i.test(mensajes[mensajes.length - 1]?.content || "")) archivos = Object.keys(lineas).filter(f => SCRIPTS.includes(f));
    archivos = archivos.slice(0, 3);
    const partes = ["MATERIAL DE TRABAJO (datos reales, no los inventes):", `Scripts que puedes leer: ${SCRIPTS.join(", ")} y tests/test_*.py.`,
        errores.length ? "Errores recientes guardados por la oficina:" : "No hay errores recientes guardados en la oficina."];
    errores.forEach(e => partes.push(`--- ${e.titulo} ---\n${e.texto.slice(-2500)}`));
    let usado = partes.join("\n").length;
    for (const f of archivos) {
        const resto = Math.floor((MAX_MATERIAL - usado) / Math.max(1, archivos.length - archivos.indexOf(f)));
        if (resto < 1500) break;
        const txt = await fetch(RAW_CONTENIDO + f).then(r => r.ok ? r.text() : "").catch(() => "");
        if (!txt) { partes.push(`(No pude leer ${f} de main.)`); continue; }
        const todas = txt.split("\n");
        let cuerpo;
        if (txt.length <= resto) cuerpo = todas.map((l, i) => `${i + 1}: ${l}`).join("\n");
        else if (lineas[f]?.size) {
            const marcas = new Set();
            lineas[f].forEach(n => { for (let i = Math.max(1, n - 30); i <= Math.min(todas.length, n + 30); i++) marcas.add(i); });
            cuerpo = `(archivo de ${todas.length} líneas; solo los trozos que citan los errores)\n` + [...marcas].sort((x, y) => x - y).map(i => `${i}: ${todas[i - 1]}`).join("\n").slice(0, resto);
        } else cuerpo = `(archivo de ${todas.length} líneas; recortado)\n` + todas.map((l, i) => `${i + 1}: ${l}`).join("\n").slice(0, resto);
        partes.push(`===== ${f} (main) =====\n${cuerpo}`);
        usado = partes.join("\n").length;
    }
    return { texto: partes.join("\n").slice(0, MAX_MATERIAL), errores };
}

const conMaterial = (mensajes, material, quien = "DUEÑO") => mensajes.map((m, i) => i === mensajes.length - 1 ? { ...m, content: `${material}\n\nMENSAJE DEL ${quien}:\n${m.content}` } : m);

async function responderDev(env, fs, of, a, mensajes, quien) {
    const material = await materialDev(of, mensajes);
    const r = await modelo(env, of, a, conMaterial(mensajes, material.texto), { json: true, extra: `${reglasDev(of)}\n\n${FORMATO_DESARROLLADOR}` });
    const d = leerJSON(r.texto);
    if (!Object.keys(d).length) return r;
    let texto = String(d.respuesta || "").trim() || "Listo.";
    let tarea = false;
    if (d.generar_muestra && !d.crear_tarea) {
        try {
            await pedirMuestra(env, { pedido: String(mensajes[mensajes.length - 1]?.content || "").split("MENSAJE DEL DUEÑO:\n").pop().slice(0, 600), voz: d.voz === "elevenlabs" ? "elevenlabs" : "local", quien }, fs);
            texto += `\n\n🎧 Pedí la muestra (${d.voz === "elevenlabs" ? "ElevenLabs" : "voz local"}). En unos minutos la escuchas en «Tareas del equipo».`;
            tarea = true;
        } catch (err) { texto += `\n\n(No pude pedir la muestra: ${err.message})`; }
    }
    if (d.crear_tarea && String(d.pedido || "").trim()) {
        try {
            const contexto = material.errores.map(e => `${e.titulo}:\n${e.texto.slice(-1200)}`).join("\n\n").slice(0, 3800);
            const c = await pedirCambio(env, { pedido: d.pedido, origen: "chat", contexto, quien }, fs);
            if (c.omitido) texto += `\n\n(No pude crear la tarea: ${c.omitido})`;
            else { texto += "\n\n📋 Quedó como tarea en «Tareas del equipo». Ahí ves cómo avanza y la apruebas o rechazas."; tarea = true; }
        } catch (err) { texto += `\n\n(No pude crear la tarea: ${err.message})`; }
    }
    return { ...r, texto, tarea };
}

/** Un agente al que el dueño le dio acceso a repositorios desde la página: puede crear tareas de código sobre ellos. */
async function responderRepo(env, fs, of, a, repos, mensajes, quien) {
    const lista = repos.map(r => `- id «${r.id}»: ${r.repo} (rama ${r.rama}${r.rutas.length ? ", solo " + r.rutas.join(", ") : ""})`).join("\n");
    const extra = `ACCESO A REPOSITORIOS (lo dio el dueño desde la página; puede quitarlo cuando quiera):
${lista}
- Si el dueño te pide un cambio concreto en uno de estos repositorios, crea la tarea: "crear_tarea": true, "repo" con el id exacto de la lista y en "pedido" la instrucción completa y autocontenida (qué archivo o función, qué cambia y por qué).
- Si solo pregunta o conversa, responde y deja "crear_tarea": false.
- Nunca digas que ya cambiaste algo: la tarea se trabaja en una rama aparte y el dueño la aprueba en «Tareas del equipo». Tú nunca escribes en la rama principal.
Devuelve SOLO JSON: {"respuesta": "lo que le contestas al dueño, corto", "crear_tarea": true|false, "repo": "id del repositorio o vacío", "pedido": "instrucción para la tarea o vacío"}`;
    const r = await modelo(env, of, a, mensajes, { json: true, extra });
    const d = leerJSON(r.texto);
    if (!Object.keys(d).length) return r;
    let texto = String(d.respuesta || "").trim() || "Listo.";
    let tarea = false;
    if (d.crear_tarea && String(d.pedido || "").trim()) {
        const repo = repos.find(x => x.id === String(d.repo || "")) || (repos.length === 1 ? repos[0] : null);
        if (!repo) texto += "\n\n(No pude crear la tarea: no tengo claro en qué repositorio. Dime cuál: " + repos.map(x => x.repo).join(", ") + ".)";
        else try {
            const c = await pedirCambio(env, { pedido: d.pedido, origen: "chat", repoId: repo.id, agenteId: a.id, quien }, fs);
            if (c.omitido) texto += `\n\n(No pude crear la tarea: ${c.omitido})`;
            else { texto += `\n\n📋 Quedó como tarea sobre ${repo.repo} en «Tareas del equipo». Se trabaja en una rama aparte y tú la apruebas o rechazas.`; tarea = true; }
        } catch (err) { texto += `\n\n(No pude crear la tarea: ${err.message})`; }
    }
    return { ...r, texto, tarea };
}

/** Lo que Google ve de una página (sin ambigüedades: qué tiene y qué le falta). */
export function resumenPagina(html, url) {
    if (!html) return `- ${url}: no se pudo leer.`;
    const limpio = (t) => String(t || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    const a = auditarHtml(html, url);
    const hs = (t) => [...html.matchAll(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)<\\/${t}>`, "gi"))].map(m => limpio(m[1])).filter(Boolean);
    const canon = html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)/i)?.[1] || "(no tiene)";
    const og = /<meta[^>]+property=["']og:title["']/i.test(html);
    const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => {
        try {
            const j = JSON.parse(m[1]);
            const items = Array.isArray(j) ? j : (j["@graph"] || [j]);
            return items.map(x => x["@type"] || `MAL FORMADO (sin "@type"${!j["@context"] ? ' ni "@context"' : ""}: Google lo ignora)`).join(", ");
        } catch { return "JSON inválido (Google lo ignora)"; }
    });
    const imgs = html.match(/<img\b[^>]*>/gi) || [];
    const sinAlt = imgs.filter(i => !/\balt\s*=\s*["'][^"']+["']/i.test(i)).length;
    const texto = limpio(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " "));
    return [`- ${url}`, `  title (${a.titulo.length}): ${a.titulo}`, `  description (${a.descripcion.length}): ${a.descripcion}`,
        `  h1: ${hs("h1").join(" | ") || "(ninguno)"}`, `  h2: ${hs("h2").slice(0, 10).join(" | ")}`,
        `  canonical: ${canon} · og:title: ${og ? "sí" : "no"}`,
        `  ${ld.length ? `YA tiene JSON-LD: ${ld.join(" | ")}` : "NO tiene JSON-LD"}`,
        `  ${!imgs.length ? "no tiene imágenes <img>" : sinAlt ? `${sinAlt} de ${imgs.length} imágenes NO tienen alt` : `las ${imgs.length} imágenes YA tienen alt (no hay que agregarlo)`}`,
        `  menciona Bogotá: ${/bogot[aá]/i.test(texto) ? "sí" : "no"} · Colombia: ${/colombia/i.test(texto) ? "sí" : "no"}`].join("\n");
}

/** La página publicada, leída directo de los archivos del sitio (binding ASSETS). */
async function materialSeo(env) {
    const leer = async (ruta) => {
        try {
            const r = env.ASSETS ? await env.ASSETS.fetch(new Request(SITIO + ruta)) : await fetch(SITIO + ruta);
            return r.ok ? await r.text() : "";
        } catch { return ""; }
    };
    const sitemap = await leer("/sitemap.xml");
    const urls = [...new Set(["/", ...[...sitemap.matchAll(/<loc>[^<]*?(\/[^<]*)<\/loc>/g)].map(m => new URL(m[1], SITIO).pathname)])].slice(0, 12);
    const paginas = await Promise.all(urls.map(async u => resumenPagina(await leer(u), u)));
    const robots = await leer("/robots.txt");
    return ["MATERIAL SEO (la página publicada ahora mismo, datos reales):", ...paginas,
        `robots.txt: ${recortar(robots, 300) || "(no se pudo leer)"}`, `Sitemap: ${urls.length} URL.`].join("\n").slice(0, MAX_MATERIAL);
}

async function responderSeo(env, fs, of, a, mensajes, quien) {
    const material = await materialSeo(env);
    const r = await modelo(env, of, a, conMaterial(mensajes, material), { json: true, extra: `${REGLAS_SEO}\n\n${FORMATO_SEO}` });
    const d = leerJSON(r.texto);
    if (!Object.keys(d).length) return r;
    let texto = String(d.respuesta || "").trim() || "Listo.";
    let tarea = false;
    if (d.crear_tarea && String(d.pedido || "").trim()) {
        try {
            const c = await pedirCambio(env, { pedido: d.pedido, origen: "chat", destino: "web", quien }, fs);
            if (c.omitido) texto += `\n\n(No pude crear la tarea: ${c.omitido})`;
            else { texto += "\n\n📋 Quedó como tarea de SEO en «Tareas del equipo». GitHub arma la página con el cambio y la audita; tú la apruebas o rechazas."; tarea = true; }
        } catch (err) { texto += `\n\n(No pude crear la tarea: ${err.message})`; }
    }
    return { ...r, texto, tarea };
}

const comoMensajes = (of, docs) => docs.filter(m => m.de !== "sistema").map(m => ({
    role: m.de === "usuario" ? "user" : "assistant",
    content: m.de === "usuario" ? m.texto : m.texto
}));

/* ============================================
   Fases de cada tipo de pedido
   ============================================ */
const FASES = {
    /* ---------- Chat con un agente ---------- */
    async chat(env, fs, of, p) {
        const a = of.agentes.find(x => x.id === p.ref);
        if (!a) throw new Error("Ese agente ya no existe o está inactivo.");
        const docs = await historial(fs, "chat", a.id, 12);
        if (!docs.length) throw new Error(`No encontré mensajes en el chat de ${a.nombre} (Agentes/${a.id}/mensajes).`);
        if (docs[docs.length - 1].de !== "usuario") return null;   // ya contestó todo
        await ponerEstado(fs, a.id, "trabajando", "Escribiendo…");
        await aprenderDeChat(fs, of, docs, a).catch(() => {});
        const r = await responder(env, fs, of, a, comoMensajes(of, docs), p.quien);
        if (!(await p.vigente())) return null;   // otra ejecución ya retomó este pedido: no se contesta dos veces
        await guardarMensaje(fs, of, "chat", a.id, { de: "agente", texto: r.texto, modelo: r.modelo || "" });
        await anotar(fs, a, "respuesta").catch(() => {});
        if (!r.tarea) await ponerEstado(fs, a.id, "libre", recortar(r.texto, 40));
        return null;
    },

    /* ---------- Grupo: contesta el líder, llama a quien haga falta, escribe a otra área ---------- */
    async grupo(env, fs, of, p) {
        const g = grupoDe(of, p.ref);
        if (!g) throw new Error("Ese grupo ya no existe.");
        const ms = miembrosGrupo(of, g);
        const l = liderGrupo(of, g);
        if (!l) { await guardarMensaje(fs, of, "grupo", g.id, { de: "sistema", texto: "Este grupo no tiene agentes activos." }); return null; }

        if (p.fase === "inicio") {
            const docs = await historial(fs, "grupo", g.id, 14);
            if (!docs.length || docs[docs.length - 1].de !== "usuario") return null;
            await aprenderDeChat(fs, of, docs, null).catch(() => {});
            const areaLider = areaDe(of, l);
            const otras = areasDe(of).filter(ar => !(g.areas || []).includes(ar.id) && ar.id !== areaLider && miembrosArea(of, ar.id).length);
            const trabajaSolo = esTecnico(l);
            const extra = [`ESTÁS EN UN CHAT DE GRUPO («${g.nombre}») con el dueño. Eres ${l.nombre}, líder del área ${nombreArea(of, areaLider)}: contestas tú en nombre del grupo. Los mensajes llevan entre corchetes quién habla.`,
                "Miembros del grupo:", ...ms.map(a => `- ${a.id}: ${a.nombre}, ${a.rol} (área ${nombreArea(of, areaDe(of, a))})${a.id === l.id ? " ← tú" : ""}`),
                `Si alguien del grupo debe contestar algo de su especialidad o hacer un trabajo (el desarrollador crea tareas de código; la especialista SEO, tareas de SEO de la página), llámalo en "llamar" (máximo ${MAX_LLAMADOS}) con un pedido concreto. No inventes lo que ellos saben ni digas que ya lo hicieron.${trabajaSolo ? " Si el trabajo te toca a ti, llámate a ti mismo con tu id." : ""}`,
                otras.length ? `Si hace falta algo de otra área que NO está en este grupo (${otras.map(o => `${o.id}: ${o.nombre}`).join(", ")}), pídeselo en "pedir_a_area": {"area": "id", "pedido": "qué necesitas y para qué"}. Esa área te contesta en un chat que el dueño ve y, si implica trabajo, él lo aprueba antes. Úsalo solo si de verdad hace falta.` : "",
                `Devuelve SOLO JSON: {"respuesta": "lo que le dices al dueño, corto", "llamar": [{"agente": "id", "pedido": "..."}], "pedir_a_area": null}`].filter(Boolean).join("\n");
            const nombre = (m) => m.de === "usuario" ? "Dueño" : (of.agentes.find(x => x.id === m.agente)?.nombre || "Agente");
            const conversacion = docs.filter(m => m.de !== "sistema").slice(-12).map(m => ({ role: m.de === "usuario" ? "user" : "assistant", content: `[${nombre(m)}] ${m.texto}` }));
            await ponerEstado(fs, l.id, "trabajando", "Escribiendo…");
            const r = await modelo(env, of, l, conversacion, { json: true, extra });
            const d = leerJSON(r.texto);
            const respuesta = String(d.respuesta || (d.llamar?.length ? "" : r.texto) || "").trim();
            if (!(await p.vigente())) return null;
            if (respuesta) await guardarMensaje(fs, of, "grupo", g.id, { de: "agente", agente: l.id, texto: respuesta, modelo: r.modelo || "" });
            await ponerEstado(fs, l.id, "libre", recortar(respuesta || "Llamé al equipo", 40));
            const llamados = (Array.isArray(d.llamar) ? d.llamar : [])
                .map(x => ({ agente: String(x?.agente || ""), pedido: String(x?.pedido || "").trim() }))
                .filter(x => x.pedido && ms.some(m => m.id === x.agente) && (x.agente !== l.id || trabajaSolo)).slice(0, MAX_LLAMADOS);
            const pa = d.pedir_a_area;
            const pedirArea = pa && otras.some(o => o.id === pa.area) && String(pa.pedido || "").trim() ? { area: pa.area, pedido: String(pa.pedido).trim().slice(0, 800), desde: areaLider } : null;
            const contexto = docs.slice(-6).map(m => `${nombre(m)}: ${recortar(m.texto, 400)}`).join("\n");
            const siguiente = llamados.length ? "llamar:0" : pedirArea ? "entre" : null;
            return siguiente ? { siguiente, datos: { llamados, pedirArea, contexto, lider: l.id } } : null;
        }

        if (p.fase.startsWith("llamar:")) {
            const i = Number(p.fase.slice(7));
            const x = (p.llamados || [])[i];
            const a = x && of.agentes.find(m => m.id === x.agente);
            const lider = of.agentes.find(m => m.id === p.lider) || l;
            if (a) {
                await ponerEstado(fs, a.id, "trabajando", "Escribiendo…");
                try {
                    const r = await responder(env, fs, of, a, [{ role: "user", content: `(Te llama ${lider.nombre} en el grupo «${g.nombre}», en nombre del dueño. Lo último del grupo:\n${p.contexto || ""})\n\n${x.pedido}` }], p.quien);
                    if (!(await p.vigente())) return null;
                    await guardarMensaje(fs, of, "grupo", g.id, { de: "agente", agente: a.id, texto: r.texto, modelo: r.modelo || "" });
                    if (!r.tarea) await ponerEstado(fs, a.id, "libre", recortar(r.texto, 40));
                } catch (err) {
                    if ((p.intentos || 0) + 1 < MAX_INTENTOS) throw err;
                    await guardarMensaje(fs, of, "grupo", g.id, { de: "sistema", texto: `${a.nombre} no pudo responder: ${recortar(err.message, 300)}` });
                    await ponerEstado(fs, a.id, "error", "No pude responder");
                }
            }
            const siguiente = i + 1 < (p.llamados || []).length ? `llamar:${i + 1}` : p.pedirArea ? "entre" : null;
            return siguiente ? { siguiente } : null;
        }

        if (p.fase === "entre" && p.pedirArea) {
            await entreAreas(env, fs, of, p.pedirArea.desde, p.pedirArea.area, p.pedirArea.pedido, g, p.quien);
        }
        return null;
    },

    /* ---------- Tarea de equipo: cada líder planea, cada agente hace su paso, el jefe resume ---------- */
    async equipo(env, fs, of, p) {
        const t = await fs.get(`OficinaTareas/${p.ref}`);
        if (!t) return null;
        const grupos = p.grupos || [];
        const varias = grupos.length > 1;
        const plan = Array.isArray(t.plan) ? t.plan : [];
        const guardar = (datos) => fs.set(`OficinaTareas/${p.ref}`, { ...datos, actualizadoEn: new Date() });

        if (p.fase.startsWith("planear:")) {
            const k = Number(p.fase.slice(8));
            const g = grupos[k];
            const lider = g && of.agentes.find(a => a.id === g.lider);
            const equipo = g ? g.equipo.map(id => of.agentes.find(a => a.id === id)).filter(Boolean) : [];
            if (lider && equipo.length) {
                await ponerEstado(fs, lider.id, "trabajando", "Planeando la parte de " + nombreArea(of, g.id) + "…");
                const lista = equipo.map(a => `- ${a.id}: ${a.nombre}, ${a.rol}${cuandoAsignar(a) ? ` (asígnale: ${cuandoAsignar(a)})` : ""}`).join("\n");
                const otras = grupos.filter(x => x !== g).map(x => `${nombreArea(of, x.id)}`).join(", ");
                const max = Math.min(varias ? 3 : 5, equipo.length + (varias ? 1 : 2));
                const r = await modelo(env, of, lider, [{ role: "user", content: `Objetivo del equipo: ${t.objetivo}\n\nEres líder del área ${nombreArea(of, g.id)}.${varias ? ` Esta tarea es para todas las áreas: las otras son ${otras}; ellas planean su parte. Planea SOLO lo que le toca a la tuya.` : ""}\n\nTu área:\n${lista}\n\nDevuelve SOLO JSON con la forma {"pasos":[{"agente":"id","tarea":"instrucción concreta"}]}, de 1 a ${max} pasos, en el orden en que deben hacerse. Usa solo los id de la lista.` }], { json: true });
                const pasos = leerPlan(r.texto, equipo).slice(0, max).map(x => ({ ...x, area: g.id, estado: "pendiente", resultado: "" }));
                await guardar({ plan: [...plan, ...pasos], estado: "planeando" });
                await ponerEstado(fs, lider.id, "libre", `Plan de ${pasos.length} paso${pasos.length === 1 ? "" : "s"}`);
            }
            if (k + 1 < grupos.length) return { siguiente: `planear:${k + 1}` };
            await guardar({ estado: "en curso" });
            return { siguiente: "paso:0" };
        }

        if (p.fase.startsWith("paso:")) {
            const i = Number(p.fase.slice(5));
            const paso = plan[i];
            if (!paso) return { siguiente: "resumen" };
            if (paso.estado === "hecho") return { siguiente: i + 1 < plan.length ? `paso:${i + 1}` : "resumen" };   // al seguir tras un corte de cuota no se rehace lo que ya está
            const a = of.agentes.find(x => x.id === paso.agente);
            if (!a) paso.estado = "omitido";
            else {
                paso.estado = "trabajando";
                await guardar({ plan });
                await ponerEstado(fs, a.id, "trabajando", recortar(paso.tarea, 40));
                const contexto = plan.slice(0, i).filter(x => x.estado === "hecho").map(x => `[${of.agentes.find(y => y.id === x.agente)?.nombre || x.agente}, ${nombreArea(of, x.area)}] ${recortar(x.resultado, 1200)}`).join("\n");
                const devuelto = (paso.devoluciones || []).slice(-1)[0];
                const pedido = `Objetivo del equipo: ${t.objetivo}\nTu tarea (área ${nombreArea(of, paso.area || areaDe(of, a))}): ${paso.tarea}` + (contexto ? `\n\nLo que ya entregaron tus compañeros:\n${contexto}` : "")
                    + (devuelto ? `\n\n${devuelto.por} (líder del área) DEVOLVIÓ la entrega anterior: ${devuelto.motivo}${devuelto.correcciones?.length ? `\nCorrecciones: ${devuelto.correcciones.join(" | ")}` : ""}${devuelto.enfoque ? `\nCambia de camino: ${devuelto.enfoque}` : ""}\nEntrega anterior: ${recortar(devuelto.entrega, 1500)}\nEntrega la tarea completa otra vez, corregida.` : "");
                try {
                    const r = esTecnico(a)
                        ? await responder(env, fs, of, a, [{ role: "user", content: `(Esto te lo asigna tu líder en una tarea de equipo, en nombre del dueño: trátalo como un pedido del dueño. Si hay que cambiar algo que te toca, crea la tarea.)\n${pedido}` }], p.quien)
                        : await modelo(env, of, a, [{ role: "user", content: pedido }]);
                    Object.assign(paso, { resultado: r.texto, modelo: r.modelo || "", estado: "hecho" });
                    await ponerEstado(fs, a.id, "libre", r.tarea ? (esSeo(a) ? "Tarea de SEO creada" : "Tarea de código creada") : "¡Listo!");
                } catch (err) {
                    if ((p.intentos || 0) + 1 < MAX_INTENTOS) { paso.estado = "pendiente"; await guardar({ plan }); throw err; }
                    Object.assign(paso, { resultado: err.message, estado: "error" });
                    await ponerEstado(fs, a.id, "error", "Falló el modelo");
                }
            }
            await guardar({ plan });
            // El líder del área revisa la entrega antes de pasar al siguiente paso (el desarrollador y la SEO ya pasan por QA y su jefe).
            const l = paso.estado === "hecho" && a && !esTecnico(a) && reglaJefes(of.config).maxDevoluciones > 0 ? liderArea(of, paso.area || areaDe(of, a)) : null;
            if (l && l.id !== a.id) return { siguiente: `revisar:${i}` };
            return { siguiente: i + 1 < plan.length ? `paso:${i + 1}` : "resumen" };
        }

        if (p.fase.startsWith("revisar:")) {
            const i = Number(p.fase.slice(8));
            const paso = plan[i];
            const sigue = { siguiente: i + 1 < plan.length ? `paso:${i + 1}` : "resumen" };
            const a = paso && of.agentes.find(x => x.id === paso.agente);
            const area = paso?.area || areaDe(of, a);
            const l = a ? liderArea(of, area) : null;
            if (!paso || paso.estado !== "hecho" || !l || l.id === a.id) return sigue;
            const max = reglaJefes(of.config).maxDevoluciones;
            const gente = miembrosArea(of, area).filter(x => x.id !== l.id && !esTecnico(x));
            const antes = (paso.devoluciones || []).map((x, k) => `- devolución ${k + 1} a ${x.a}: ${x.motivo}`).join("\n");
            await ponerEstado(fs, l.id, "trabajando", `Revisando lo que entregó ${a.nombre}…`);
            let r;
            try {
                r = await modelo(env, of, l, [{ role: "user", content: `Eres ${l.nombre}, líder del área ${nombreArea(of, area)}. ${a.nombre} (${a.rol}) entregó su parte de una tarea de equipo. Revisa que cumpla lo que se le pidió antes de que siga.
Tú NO la corriges: la apruebas o la devuelves. Devuélvela solo si algo de verdad está mal o falta, con correcciones concretas. Si ya la devolviste y vuelve con el mismo problema, cambia de camino: pide otro enfoque y, si alguien de tu área lo haría mejor, asígnaselo.
Objetivo del equipo: ${t.objetivo}
Lo que se le pidió: ${paso.tarea}
${antes ? `Lo que ya devolviste:\n${antes}\n` : ""}Tu área (quién puede rehacerlo):
${gente.map(x => `- ${x.id}: ${x.nombre}, ${x.rol}`).join("\n")}
Lo que entregó:
${recortar(paso.resultado, 4000)}
Devuelve SOLO JSON: {"veredicto": "aprobado" | "devuelto", "motivo": "una frase", "correcciones": ["máx. 3"], "enfoque": "otro camino o \"\"", "asignar_a": "id de quien lo rehace"}` }], { json: true });
            } catch (err) {
                // Sin modelo para revisar: la entrega sigue (no se bloquea la tarea por la revisión).
                await ponerEstado(fs, l.id, "libre", "No pude revisar (sin modelo)");
                return sigue;
            }
            const j = leerJSON(r.texto);
            const motivo = String(j.motivo || "").trim().slice(0, 400);
            const correcciones = (Array.isArray(j.correcciones) ? j.correcciones : []).map(x => String(x).trim()).filter(Boolean).slice(0, 3);
            const devuelve = String(j.veredicto || "").toLowerCase().startsWith("devuel") && (motivo || correcciones.length);
            if (!devuelve || (paso.devoluciones || []).length >= max) {
                paso.revision = { por: l.nombre, aprobado: !devuelve, motivo, modelo: r.modelo || "" };
                await guardar({ plan });
                await ponerEstado(fs, l.id, "libre", devuelve ? "Pasa con observaciones" : `Aprobé lo de ${a.nombre}`);
                return sigue;
            }
            const otro = gente.find(x => x.id === String(j.asignar_a || "").trim()) || a;
            paso.devoluciones = [...(paso.devoluciones || []), { por: l.nombre, a: otro.nombre, motivo, correcciones, enfoque: String(j.enfoque || "").trim().slice(0, 400), entrega: recortar(paso.resultado, 2000) }];
            Object.assign(paso, { agente: otro.id, estado: "pendiente", resultado: "" });
            await guardar({ plan });
            await registrarLeccion(fs, { puesto: a, texto: motivo || correcciones[0], origen: `su líder (${l.nombre})`, ref: p.ref, pedido: paso.tarea }).catch(() => {});
            await ponerEstado(fs, l.id, "libre", `Devolví lo de ${a.nombre}`);
            return { siguiente: `paso:${i}` };
        }

        if (p.fase === "resumen") {
            const general = of.agentes.find(a => a.esJefe) || of.agentes.find(a => a.id === grupos[0]?.lider);
            const entregas = plan.filter(x => x.estado === "hecho").map(x => `[${of.agentes.find(y => y.id === x.agente)?.nombre || x.agente}, ${nombreArea(of, x.area)}] ${recortar(x.resultado, 1200)}`).join("\n");
            let resumen = entregas ? "" : "Nadie pudo entregar su parte.";
            if (general && entregas) {
                await ponerEstado(fs, general.id, "trabajando", "Armando el resumen…");
                const r = await modelo(env, of, general, [{ role: "user", content: `Objetivo: ${t.objetivo}\n\nEntregas del equipo${varias ? " (por área)" : ""}:\n${entregas}\n\nResume el resultado final para el dueño en máximo 8 líneas${varias ? ", separando lo de cada área," : ""} y di qué decisión le toca tomar.` }]);
                resumen = r.texto;
            }
            await guardar({ estado: "terminada", resumen });
            if (general) await ponerEstado(fs, general.id, "libre", "Tarea de equipo terminada");
            return null;
        }
        return null;
    }
};

function leerPlan(texto, equipo) {
    const ids = new Set(equipo.map(a => a.id));
    const json = leerJSON(texto);
    const pasos = (json.pasos || []).filter(x => ids.has(x.agente) && x.tarea).slice(0, 5);
    if (pasos.length) return pasos.map(x => ({ agente: x.agente, tarea: String(x.tarea) }));
    return equipo.slice(0, 3).map(a => ({ agente: a.id, tarea: `Aporta desde tu rol (${a.rol}) al objetivo.` }));
}

/** Cada área elegida con su líder y su gente (lo marcado en «Puede asignar trabajo a»). */
function gruposEquipo(of, elegidasIds) {
    const elegidas = (elegidasIds.length ? elegidasIds : areasDe(of).map(x => x.id)).filter(id => miembrosArea(of, id).length);
    return elegidas.map(id => {
        const lider = liderArea(of, id);
        const permitidos = lider?.puedeAsignar || [];
        const equipo = miembrosArea(of, id).filter(a => !a.esJefe && (a.id === lider?.id || !permitidos.length || permitidos.includes(a.id)));
        return { id, lider: lider?.id || "", equipo: equipo.map(a => a.id) };
    }).filter(g => g.lider && g.equipo.length);
}

function grupoDe(of, gid) {
    const ar = areasDe(of).find(a => "area-" + a.id === gid);
    if (ar) return { id: gid, nombre: ar.nombre, tipo: "area", areas: [ar.id], miembros: [] };
    return (of.chats.grupos || []).find(g => g.id === gid) || null;
}
function miembrosGrupo(of, g) {
    const ids = new Set(g.miembros || []);
    (g.areas || []).forEach(a => miembrosArea(of, a).forEach(x => ids.add(x.id)));
    return of.agentes.filter(a => ids.has(a.id));
}
function liderGrupo(of, g) {
    for (const a of g.areas || []) { const l = liderArea(of, a); if (l) return l; }
    const ms = miembrosGrupo(of, g);
    return ms.find(a => a.esJefe) || ms[0] || null;
}

/** Un área le escribe a otra en el chat «A ↔ B» (lo ves); si implica trabajo, queda por aprobar. */
async function entreAreas(env, fs, of, desde, hacia, pedido, origen, quien) {
    const ld = liderArea(of, desde), lh = liderArea(of, hacia);
    if (!ld || !lh) { if (origen) await guardarMensaje(fs, of, "grupo", origen.id, { de: "sistema", texto: `${nombreArea(of, hacia)} no tiene líder activo; no le pude escribir.` }); return; }
    const ids = [desde, hacia].sort();
    const gid = `entre-${ids.join("-")}`;
    const nombreChat = ids.map(x => nombreArea(of, x)).join(" ↔ ");
    const grupos = Array.isArray(of.chats.grupos) ? of.chats.grupos : [];
    if (!grupos.some(x => x.id === gid)) {
        of.chats.grupos = [...grupos, { id: gid, nombre: nombreChat, tipo: "entre_areas", areas: ids, miembros: [] }];
        await fs.set("Oficina/chats", { grupos: of.chats.grupos }).catch(() => {});
    }
    if (origen) await guardarMensaje(fs, of, "grupo", origen.id, { de: "sistema", texto: `↪ ${ld.nombre} le escribió a ${nombreArea(of, hacia)}. Lo ves en el grupo «${nombreChat}».` });
    await guardarMensaje(fs, of, "grupo", gid, { de: "agente", agente: ld.id, texto: `Para ${nombreArea(of, hacia)}: ${pedido}` });
    const docs = await historial(fs, "grupo", gid, 8);
    const nombre = (m) => of.agentes.find(x => x.id === m.agente)?.nombre || "Oficina";
    const conversacion = docs.filter(m => m.de !== "sistema").map((m, i, arr) => ({ role: i === arr.length - 1 || m.agente !== lh.id ? "user" : "assistant", content: `[${nombre(m)}] ${m.texto}` }));
    await ponerEstado(fs, lh.id, "trabajando", `Le contesto a ${nombreArea(of, desde)}…`);
    const extra = [`CHAT ENTRE ÁREAS (el dueño lo ve). Eres ${lh.nombre}, líder del área ${nombreArea(of, hacia)}. Te escribe ${ld.nombre}, líder de ${nombreArea(of, desde)}.`,
        `Contéstale. Si su pedido implica trabajo de tu área, propónlo en "tarea": un objetivo concreto para tu área (qué se entrega). El trabajo NO empieza hasta que el dueño lo apruebe: no digas que ya lo hiciste. Si es solo una duda, respóndela y deja "tarea" vacío.`,
        `Devuelve SOLO JSON: {"respuesta": "...", "tarea": ""}`].join("\n");
    const r = await modelo(env, of, lh, conversacion, { json: true, extra });
    const d = leerJSON(r.texto);
    const respuesta = String(d.respuesta || r.texto || "").trim();
    await guardarMensaje(fs, of, "grupo", gid, { de: "agente", agente: lh.id, texto: respuesta, modelo: r.modelo || "" });
    const tarea = String(d.tarea || "").trim();
    if (tarea) {
        await fs.add("OficinaTareas", { objetivo: recortar(tarea, 400), estado: "por_aprobar", area: hacia, desde, chat: gid, plan: [], areas: [hacia],
            detalle: `${ld.nombre}: ${recortar(pedido, 600)}\n${lh.nombre}: ${recortar(respuesta, 600)}`, creadoPor: quien || "", creadoEn: new Date(), actualizadoEn: new Date() });
        await guardarMensaje(fs, of, "grupo", gid, { de: "sistema", texto: `📋 Quedó una solicitud para ${nombreArea(of, hacia)} esperando tu aprobación en «Tareas del equipo»: ${recortar(tarea, 160)}` });
        await avisar(env, { titulo: `${nombreArea(of, desde)} le pide algo a ${nombreArea(of, hacia)}: apruébalo`, cuerpo: tarea, etiqueta: `solicitud-${gid}` }, fs);
        await ponerEstado(fs, lh.id, "esperando", "Una solicitud espera tu aprobación");
    } else await ponerEstado(fs, lh.id, "libre", recortar(respuesta, 40));
}

/** Al terminar un pedido: avisa al celular o al computador (si la página está a la vista, no se muestra). */
async function avisoFinal(env, fs, of, p) {
    if (p.tipo === "chat") {
        const a = of.agentes.find(x => x.id === p.ref);
        const ultimo = (await historial(fs, "chat", p.ref, 1).catch(() => []))[0];
        if (a && ultimo?.de === "agente") await avisar(env, { titulo: `${a.nombre} te respondió`, cuerpo: ultimo.texto, etiqueta: `chat-${a.id}` }, fs);
    } else if (p.tipo === "grupo") {
        const g = grupoDe(of, p.ref);
        const ultimo = (await historial(fs, "grupo", p.ref, 1).catch(() => []))[0];
        const quien = of.agentes.find(x => x.id === ultimo?.agente)?.nombre;
        if (g && ultimo) await avisar(env, { titulo: `Grupo ${g.nombre}${quien ? ": " + quien : ""}`, cuerpo: ultimo.texto, etiqueta: `grupo-${g.id}` }, fs);
    } else if (p.tipo === "equipo") {
        const t = await fs.get(`OficinaTareas/${p.ref}`);
        if (t) await avisar(env, { titulo: t.estado === "terminada" ? "Tarea de equipo terminada" : "La tarea de equipo no se completó", cuerpo: `${t.objetivo}${t.resumen ? " — " + t.resumen : ""}`, etiqueta: `equipo-${p.ref}` }, fs);
    }
}

/** Tras agotar los intentos: se avisa en el chat o en la tarea, y el agente no queda «trabajando». */
async function fallo(fs, of, p, msg) {
    const texto = `No se pudo completar: ${recortar(msg, 400)}`;
    if (p.tipo === "chat") {
        await guardarMensaje(fs, of, "chat", p.ref, { de: "sistema", texto });
        await ponerEstado(fs, p.ref, "error", "No pude responder");
    } else if (p.tipo === "grupo") {
        await guardarMensaje(fs, of, "grupo", p.ref, { de: "sistema", texto });
        const g = grupoDe(of, p.ref);
        for (const a of g ? miembrosGrupo(of, g) : []) if (a.burbuja === "Escribiendo…" || a.estado === "trabajando") await ponerEstado(fs, a.id, "libre", "");
    } else if (p.tipo === "equipo") {
        await fs.set(`OficinaTareas/${p.ref}`, { estado: "error", resumen: texto, actualizadoEn: new Date() });
        for (const g of p.grupos || []) for (const id of [g.lider, ...g.equipo]) {
            const a = of.agentes.find(x => x.id === id);
            if (a?.estado === "trabajando") await ponerEstado(fs, id, "libre", "");
        }
    }
}

export const _pruebas = { cargarOficina, estadoReal, gruposEquipo, grupoDe, leerPlan, materialSeo };
