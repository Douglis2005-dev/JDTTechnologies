/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes
   Archivo: wwwroot/js/admin-oficina.js (módulo ES, lo carga admin.js)

   Todo es dinámico y vive en Firestore:
   - Oficina/config            -> endpoint del enrutador de modelos y catálogo de modelos
   - Agentes/{id}              -> cada agente: nombre, rol, prompt, cadena de modelos, color, estado
   - Agentes/{id}/mensajes     -> historial de chat con ese agente
   - OficinaTareas/{id}        -> tareas de equipo (objetivo, plan de cada área y resultados)
   - Oficina/config.areas      -> áreas (Contenido, IT…) con su líder; cada agente tiene "area"
   - Oficina/chats             -> grupos de chat (admin-oficina-grupos.js); sus mensajes van en
                                  Agentes/grupo-<id>/mensajes (mismas reglas de Firestore que los chats)

   Cualquier proceso externo (n8n, GitHub Actions, el agente de contenido) puede
   escribir en Agentes/{id} los campos "estado" (libre | trabajando | esperando | error)
   y "burbuja" (texto corto): la oficina lo muestra en vivo.

   Las claves de los modelos NUNCA van en el navegador: el chat llama a /api/oficina, que
   atiende el mismo worker "jdt" que publica la página (carpeta cloudflare/). Ese enrutador
   reparte entre modelos y salta al siguiente si uno se queda sin cuota. Si no responde,
   la oficina funciona en modo demo.
   ============================================ */
import {
    collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
    onSnapshot, query, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { crearEscena, dibujarRetrato, VESTUARIO } from "./admin-oficina-escena.js";
import { iniciarBandeja, resumenBandeja, api, lineasCambios, pasaFiltroTarea, botonIcono } from "./admin-oficina-bandeja.js";
import { iniciarGrupos } from "./admin-oficina-grupos.js";
import { iniciarAvisos } from "./admin-oficina-avisos.js";
import { iniciarRepos } from "./admin-oficina-repos.js";
import { iniciarPosicion } from "./admin-oficina-posicion.js";
import { iniciarModelos, lineaModelo, leerLinea, laborDe, LABORES, NOMBRE_LABOR } from "./admin-oficina-modelos.js";
import { iniciarResumenOficina } from "./admin-resumen-oficina.js";
import { repartoDe } from "./admin-oficina-reparto.js";
import { REGLAS_OFICINA, REGLAS_DESARROLLADOR, HORARIO_BASE, AREAS_BASE } from "./admin-oficina-textos.js";

const COL_AGENTES = "Agentes";
const COL_TAREAS = "OficinaTareas";
const DOC_CONFIG = ["Oficina", "config"];
const ENDPOINT_BASE = "/api/oficina";   // mismo dominio que la página

const ESTADOS = {
    libre: { label: "Libre", color: "#3ecf8e" },
    trabajando: { label: "Trabajando", color: "#FACC15" },
    esperando: { label: "Te necesita", color: "#60a5fa" },
    error: { label: "Con error", color: "#ff6b6b" }
};

const MODELOS_BASE = [
    { id: "gemini:gemini-3.8-flash", nombre: "Gemini 3.8 Flash", limiteDia: 200 },
    { id: "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", nombre: "Nemotron 3 Ultra", limiteDia: 25 },
    { id: "openrouter:google/gemma-4-31b-it:free", nombre: "Gemma 4 31B", limiteDia: 15 },
    { id: "openrouter:google/gemma-4-26b-a4b-it:free", nombre: "Gemma 4 26B", limiteDia: 10 },
    { id: "groq:openai/gpt-oss-120b", nombre: "GPT-OSS 120B (Groq)", limiteDia: 300 },
    { id: "groq:openai/gpt-oss-20b", nombre: "GPT-OSS 20B (Groq)", limiteDia: 300 }
];

// Cadena recomendada por agente (2026-11-29): cada uno con el modelo que mejor hace su tarea y dos respaldos.
const G = "gemini:gemini-3.8-flash", NEMO = "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    GEMMA31 = "openrouter:google/gemma-4-31b-it:free", GEMMA26 = "openrouter:google/gemma-4-26b-a4b-it:free",
    OSS120 = "groq:openai/gpt-oss-120b", OSS20 = "groq:openai/gpt-oss-20b";
const CADENAS = {
    jefe: [G, NEMO, OSS120],
    investigador: [OSS120, NEMO, G],
    guionista: [G, GEMMA31, NEMO],
    disenador: [GEMMA26, G, OSS20],
    prospector: [OSS120, G],
    revisor: [NEMO, G, OSS120],
    animador: [G, NEMO, OSS120],
    seo: [G, OSS120, NEMO]
};

const AGENTE_SEO = { id: "seo", nombre: "Sara", rol: "Especialista SEO", area: "it", color: "#22d3ee", piel: 3, modelos: CADENAS.seo,
    cuando: "posicionamiento en Google de la página de JDT: títulos, descripciones, textos, páginas de servicios, sitemap",
    prompt: "Eres la especialista SEO del área de IT de JDT TECHNOLOGICS. Tu meta es que la página aparezca lo más arriba posible en Google cuando un negocio de Bogotá o Colombia busca software a medida, desarrollo web, apps móviles o automatizaciones. Hablas claro y sin tecnicismos innecesarios, y propones mejoras concretas." };

const AGENTE_POS = { id: "posicionamiento", nombre: "Nico", rol: "Posicionamiento web (SEO)", area: "it", color: "#4ade80", piel: 1, modelos: CADENAS.seo,
    cuando: "revisar en qué puesto de Google sale la página y avisar a Sara de lo que hay que mejorar",
    prompt: "Eres el analista de posicionamiento del área de IT de JDT TECHNOLOGICS. Cada cierto tiempo revisas en qué puesto de Google sale la página para las palabras clave del negocio y, si no está entre los primeros, le pasas a Sara una tarea clara. Trabajas en pareja con ella: tú mides, ella propone los cambios. Hablas claro y con números." };

const AGENTE_ANIM = { id: "animador", nombre: "Lía", rol: "Animadora y directora de escenas", color: "#f59e0b", piel: 2, modelos: CADENAS.animador,
    cuando: "dirigir el Reel en JDT Estudio a partir del guion de Victoria: personajes, componentes del KIT o los dos, y transiciones",
    prompt: "Eres la animadora de JDT TECHNOLOGICS. Conviertes cada guion en un Reel que parece de agencia top y lo diriges en JDT Estudio: decides en cada escena si lo cuentan los personajes, un componente del KIT o los dos. Piensas la historia primero: el problema se ve en el primer segundo y al final se ve el alivio o el sistema funcionando. Cada escena se ve distinta y se entiende sin sonido." };

const EQUIPO_BASE = [
    { id: "jefe", nombre: "Dana", rol: "Jefa de proyecto", esJefe: true, color: "#FACC15", piel: 1,
      modelos: CADENAS.jefe,
      prompt: "Eres la jefa de proyecto de JDT TECHNOLOGICS (software a medida, web, apps móviles y automatizaciones en Bogotá). Divides objetivos en tareas claras y las repartes al agente correcto. Respondes en español, corto y directo." },
    { id: "investigador", nombre: "Leo", rol: "Investigador de tendencias", color: "#60a5fa", piel: 2,
      modelos: CADENAS.investigador,
      prompt: "Investigas tendencias de tecnología y de contenido para negocios. Entregas hallazgos concretos en viñetas, sin inventar cifras." },
    { id: "guionista", nombre: "Sofi", rol: "Guionista de Reels", color: "#f472b6", piel: 0,
      modelos: CADENAS.guionista,
      prompt: "Escribes guiones de Reels de 20 a 30 s para JDT: gancho en 2 s, valor práctico, cierre con «Hablemos de tu proyecto» y @technologicsjdt." },
    { id: "disenador", nombre: "Mateo", rol: "Diseñador de banners", color: "#a78bfa", piel: 1,
      modelos: CADENAS.disenador,
      prompt: "Propones banners para Instagram con la paleta JDT (azul marino, dorado, blanco): título gancho de máx. 10 palabras y 3 consejos de máx. 32 caracteres." },
    { id: "prospector", nombre: "Vale", rol: "Prospección de clientes", color: "#34d399", piel: 2,
      modelos: CADENAS.prospector,
      prompt: "Redactas mensajes de primer contacto por WhatsApp para negocios de Bogotá ofreciendo un sistema a la medida. Tono cercano, máximo 4 líneas, sin prometer precios." },
    { id: "revisor", nombre: "Tomás", rol: "Revisor de calidad", color: "#fb923c", piel: 0,
      modelos: CADENAS.revisor,
      prompt: "Revisas lo que entregan los demás: calificas de 1 a 10 y das máximo 3 correcciones concretas." }
];

/* ============================================
   API PÚBLICA
   ============================================ */
export async function initOficinaModule({ db, currentUser, $, setMsg, withTimeout, perms }) {
    const ctx = {
        db, currentUser, $, setMsg, withTimeout, perms,
        canEdit: !!perms?.oficina_editar,
        agentes: [], config: { endpoint: ENDPOINT_BASE, modelos: MODELOS_BASE }, enrutadorOk: false,
        seleccionado: null, unsubAgentes: null, unsubChat: null,
        local: false, ocupado: false
    };
    if (!$("tabOficina")) return { reload() {} };

    ctx.escena = crearEscena($("oficinaCanvas"), { onClick: (id) => abrirAgente(ctx, id) });
    wireUI(ctx);
    await cargarConfig(ctx);
    escucharAgentes(ctx);
    iniciarFiltroTareas(ctx);
    cargarTareas(ctx);
    ctx.bandeja = iniciarBandeja(ctx);
    try { iniciarAvisos(ctx); } catch (err) { console.warn("avisos:", err); }
    ctx.grupos = iniciarGrupos(ctx, {
        areas: () => areas(ctx), areaDe: (a) => areaDe(ctx, a), nombreArea: (id) => nombreArea(ctx, id),
        miembrosArea: (id) => miembrosArea(ctx, id), liderArea: (id) => liderArea(ctx, id),
        colorArea: (id) => areas(ctx).find(x => x.id === id)?.color, esTecnico: (a) => esDesarrollador(a) || esSeo(a),
        seguirPedido: (body) => seguirPedido(ctx, body), escribiendo,
        ponerEstado: (id, e, b) => ponerEstado(ctx, id, e, b), recargarTareas: () => cargarTareas(ctx),
        pintarMensaje: (lista, de, texto, modelo, agente, nombre) => pintarMensaje(ctx, lista, de, texto, modelo, agente, nombre),
        pintarEscribiendo
    });

    ctx.resumen = iniciarResumenOficina(ctx, { areaDe: (a) => areaDe(ctx, a), nombreArea: (id) => nombreArea(ctx, id) });

    return {
        resumen: ctx.resumen,
        reload: () => { ctx.escena.ajustar(); cargarTareas(ctx); },
        detener: () => { ctx.unsubAgentes?.(); ctx.unsubChat?.(); ctx.unsubTareas?.(); ctx.bandeja?.detener(); ctx.grupos?.detener(); ctx.escena.detener(); }
    };
}

/* ============================================
   DATOS
   ============================================ */
async function cargarConfig(ctx) {
    try {
        const snap = await ctx.withTimeout(getDoc(doc(ctx.db, ...DOC_CONFIG)));
        if (snap.exists()) {
            const d = snap.data();
            ctx.config = { ...d, endpoint: d.endpoint || ENDPOINT_BASE, modelos: d.modelos?.length ? d.modelos : MODELOS_BASE, produccion: d.produccion || {}, reglas: d.reglas || {}, flujo: d.flujo || null, areas: Array.isArray(d.areas) && d.areas.length ? d.areas : null, seoCreado: !!d.seoCreado,
                repositorios: Array.isArray(d.repositorios) ? d.repositorios : [], desarrollo: d.desarrollo || {} };
        }
    } catch (err) {
        console.warn("[oficina] config:", err.code || err.message);
    }
    pintarResumenHorario(ctx);
    // Sin await: la oficina aparece ya y la prueba de los modelos termina por detrás. Lo que necesita saber
    // si hay conexión (chat, grupos, tareas) espera ctx.enrutadorListo.
    ctx.enrutadorListo = comprobarEnrutador(ctx);
}

async function comprobarEnrutador(ctx) {
    ctx.enrutadorOk = false;
    pintarEnrutador(ctx, "Conectando…");
    try {
        const r = await salud(ctx, ctx.config.endpoint);
        ctx.enrutadorOk = true;
        ctx.proveedores = r.proveedores || [];
    } catch (err) {
        console.warn("[oficina] enrutador:", err.message);
    }
    pintarEnrutador(ctx);
}

function escucharAgentes(ctx) {
    const msg = ctx.$("oficinaMsg");
    ctx.unsubAgentes?.();
    ctx.unsubAgentes = onSnapshot(collection(ctx.db, COL_AGENTES), (snap) => {
        ctx.local = false;
        ctx.agentes = snap.docs.map(d => ({ id: d.id, ...d.data() }))
            .filter(a => a.activo !== false)
            .sort((a, b) => (b.esJefe === true) - (a.esJefe === true) || (a.orden ?? 99) - (b.orden ?? 99));
        ctx.$("oficinaSeedBtn").hidden = !(ctx.canEdit && ctx.agentes.length === 0);
        if (ctx.agentes.length === 0) {
            ctx.setMsg(msg, ctx.canEdit
                ? "Tu oficina está vacía. Crea el equipo base o agrega agentes."
                : "Aún no hay agentes configurados.");
        } else ctx.setMsg(msg, "");
        asegurarSeo(ctx);
        asegurarPos(ctx);
        asegurarAnimador(ctx);
        refrescar(ctx);
        ctx.resumen?.agentesListos();
    }, (err) => {
        // Sin permisos de lectura (reglas de Firestore sin configurar): oficina local de prueba.
        console.warn("[oficina] agentes:", err.code || err.message);
        ctx.local = true;
        ctx.agentes = EQUIPO_BASE.map((a, i) => ({ ...a, orden: i, estado: "libre" }));
        ctx.setMsg(msg, "Modo local: no se pudo leer la colección Agentes (" + (err.code || err.message)
            + "). Revisa las reglas de Firestore; los cambios no se guardarán.", "error");
        refrescar(ctx);
    });
}

/** El área de IT trae a la especialista SEO: se crea una sola vez (si el dueño la borra, no vuelve). */
async function asegurarSeo(ctx) {
    if (ctx.local || !ctx.canEdit || ctx.config.seoCreado || ctx._creandoSeo || !ctx.agentes.length) return;
    if (ctx.agentes.some(esSeo)) { ctx.config.seoCreado = true; return; }
    ctx._creandoSeo = true;
    try {
        const { id, ...datos } = AGENTE_SEO;
        await guardarAgente(ctx, id, { ...datos, orden: ctx.agentes.length, activo: true, estado: "libre", burbuja: "" });
        await setDoc(doc(ctx.db, ...DOC_CONFIG), { seoCreado: true }, { merge: true });
        ctx.config.seoCreado = true;
    } catch (err) { console.warn("[oficina] agente SEO:", err.code || err.message); }
    finally { ctx._creandoSeo = false; }
}

/** Igual que Sara: Nico se crea una sola vez (si el dueño lo borra, no vuelve). */
async function asegurarPos(ctx) {
    if (ctx.local || !ctx.canEdit || ctx.config.posCreado || ctx._creandoPos || !ctx.agentes.length) return;
    if (ctx.agentes.some(a => a.id === AGENTE_POS.id)) { ctx.config.posCreado = true; return; }
    ctx._creandoPos = true;
    try {
        const { id, ...datos } = AGENTE_POS;
        await guardarAgente(ctx, id, { ...datos, orden: ctx.agentes.length, activo: true, estado: "libre", burbuja: "" });
        await setDoc(doc(ctx.db, ...DOC_CONFIG), { posCreado: true }, { merge: true });
        ctx.config.posCreado = true;
    } catch (err) { console.warn("[oficina] agente posicionamiento:", err.code || err.message); }
    finally { ctx._creandoPos = false; }
}

/** La animadora del flujo de producción (Victoria → Lía): se crea una sola vez (si el dueño la borra, no vuelve). */
async function asegurarAnimador(ctx) {
    if (ctx.local || !ctx.canEdit || ctx.config.animCreado || ctx._creandoAnim || !ctx.agentes.length) return;
    if (ctx.agentes.some(a => a.id === AGENTE_ANIM.id || /anim/i.test(a.rol || ""))) { ctx.config.animCreado = true; return; }
    ctx._creandoAnim = true;
    try {
        const { id, ...datos } = AGENTE_ANIM;
        await guardarAgente(ctx, id, { ...datos, orden: ctx.agentes.length, activo: true, estado: "libre", burbuja: "" });
        await setDoc(doc(ctx.db, ...DOC_CONFIG), { animCreado: true }, { merge: true });
        ctx.config.animCreado = true;
    } catch (err) { console.warn("[oficina] agente animador:", err.code || err.message); }
    finally { ctx._creandoAnim = false; }
}

async function guardarAgente(ctx, id, datos) {
    if (ctx.local || !ctx.canEdit) {
        const a = ctx.agentes.find(x => x.id === id);
        if (a) Object.assign(a, datos); else ctx.agentes.push({ id, ...datos });
        refrescar(ctx);
        return;
    }
    await ctx.withTimeout(setDoc(doc(ctx.db, COL_AGENTES, id),
        { ...datos, actualizadoEn: serverTimestamp(), actualizadoPor: ctx.currentUser?.email || "" }, { merge: true }));
}

async function ponerEstado(ctx, id, estado, burbuja = "") {
    const a = ctx.agentes.find(x => x.id === id);
    if (a) { a.estado = estado; a.burbuja = burbuja; refrescar(ctx); }
    if (ctx.local || !ctx.canEdit) return;
    try {
        await updateDoc(doc(ctx.db, COL_AGENTES, id), { estado, burbuja, actualizadoEn: serverTimestamp() });
    } catch (err) { console.warn("[oficina] estado:", err.code || err.message); }
}

async function crearEquipoBase(ctx) {
    const btn = ctx.$("oficinaSeedBtn");
    btn.disabled = true;
    try {
        for (const [i, a] of EQUIPO_BASE.entries()) {
            const { id, ...datos } = a;
            await guardarAgente(ctx, id, { ...datos, orden: i, activo: true, estado: "libre", burbuja: "" });
        }
        if (!ctx.config.modelos?.length || ctx.config.modelos === MODELOS_BASE) await guardarConfig(ctx, ctx.config);
    } catch (err) {
        ctx.setMsg(ctx.$("oficinaMsg"), "No se pudo crear el equipo: " + (err.code || err.message), "error");
    } finally { btn.disabled = false; }
}

async function guardarConfig(ctx, config) {
    ctx.config = config;
    pintarEnrutador(ctx);
    if (ctx.local || !ctx.canEdit) return;
    await ctx.withTimeout(setDoc(doc(ctx.db, ...DOC_CONFIG),
        { ...config, actualizadoEn: serverTimestamp(), actualizadoPor: ctx.currentUser?.email || "" }, { merge: true }));
}

/* ============================================
   ENRUTADOR DE MODELOS
   ============================================ */
async function llamarModelo(ctx, agente, mensajes, { json = false, extra = "" } = {}) {
    const cadena = (agente.modelos?.length ? agente.modelos : ctx.config.modelos.map(m => m.id));
    if (!ctx.enrutadorOk) return respuestaDemo(agente, mensajes, json);

    const limites = Object.fromEntries(ctx.config.modelos.map(m => [m.id, m.limiteDia || 0]));
    const token = await ctx.currentUser.getIdToken();
    const resp = await ctx.withTimeout(fetch(ctx.config.endpoint.replace(/\/$/, "") + "/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({
            modelos: cadena.map(id => ({ id, limiteDia: limites[id] || 0 })),
            sistema: `${agente.prompt || ""}\n\n${reglas(ctx).generales}${instruccionesArea(ctx, agente)}${extra ? "\n\n" + extra : ""}\n\n${estadoReal(ctx, agente)}`.trim(),
            mensajes, json, agente: agente.id
        })
    }), 90000);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || ("HTTP " + resp.status));
    return data; // { texto, modelo, intentos }
}

// Lo que de verdad pasa en la oficina, armado con los datos que el panel ya tiene cargados (sin lecturas extra).
// Va en cada llamada para que el agente no rellene con proyectos inventados.
function estadoReal(ctx, agente) {
    const ahora = new Date().toLocaleString("es-CO", { timeZone: "America/Bogota", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
    const equipo = areas(ctx).flatMap(ar => {
        const lider = liderArea(ctx, ar.id);
        const ms = miembrosArea(ctx, ar.id);
        if (!ms.length) return [];
        return [`Área ${ar.nombre} (líder: ${lider?.nombre || "sin líder"}):`, ...ms.map(a => `- ${a.nombre}${a.id === agente.id ? " (tú)" : ""}, ${a.rol}: ${a.estado || "libre"}${a.burbuja ? ` («${recortar(a.burbuja, 60)}»)` : ""}`)];
    });
    const tareas = (ctx.tareas || []).slice(0, 5).map(t => {
        const plan = t.plan || [];
        return `- «${recortar(t.objetivo || "", 80)}»: ${t.estado || "?"}${plan.length ? `, ${plan.filter(p => p.estado === "hecho").length} de ${plan.length} pasos` : ""}`;
    });
    const cambios = lineasCambios(ctx);
    return [`ESTADO REAL DE LA OFICINA (${ahora}, hora de Bogotá). Es lo único que sabes del trabajo del equipo:`,
        textoHorario(horario(ctx)),
        "Equipo ahora:", ...equipo,
        "Bandeja de aprobación (Reels y banners):", resumenBandeja(ctx),
        tareas.length ? "Tareas de equipo recientes:" : "No hay tareas de equipo registradas.", ...tareas,
        ...(cambios.length ? ["Tareas de código del desarrollador (más nuevas primero):", ...cambios] : ["El desarrollador no tiene tareas de código registradas."])
    ].join("\n").slice(0, 5000);
}

function respuestaDemo(agente, mensajes, json) {
    const ultimo = mensajes[mensajes.length - 1]?.content || "";
    return new Promise(res => setTimeout(() => {
        if (json) {
            const otros = (agente._equipo || []).filter(a => !a.esJefe).slice(0, 3);
            res({ modelo: "demo", texto: JSON.stringify({ pasos: otros.map(a => ({ agente: a.id, tarea: `${a.rol}: aporta tu parte para «${ultimo.slice(0, 60)}»` })) }) });
        } else {
            res({ modelo: "demo", texto: `(modo demo) Soy ${agente.nombre}, ${agente.rol.toLowerCase()}. Recibí: «${ultimo.slice(0, 120)}». Cuando publiques el worker con tus claves, responderá un modelo real.` });
        }
    }, 900 + Math.random() * 900));
}

function pintarEnrutador(ctx, texto) {
    const el = ctx.$("oficinaRouter");
    if (!el) return;
    const n = ctx.config.modelos?.length || 0;
    el.textContent = texto || (ctx.enrutadorOk
        ? `Modelos conectados · ${(ctx.proveedores || []).length} proveedores`
        : `Modo demo · el enrutador no responde`);
    el.classList.toggle("is-on", ctx.enrutadorOk);
    el.title = `${n} modelos en el catálogo`;
}

async function salud(ctx, endpoint, ruta = "/salud") {
    const token = await ctx.currentUser.getIdToken();
    const r = await ctx.withTimeout(fetch(endpoint.replace(/\/$/, "") + ruta, { headers: { Authorization: "Bearer " + token } }));
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    return d;
}

/* ============================================
   CHAT CON UN AGENTE
   ============================================ */
function abrirAgente(ctx, id) {
    const a = ctx.agentes.find(x => x.id === id);
    if (!a) return;
    if (ctx.grupoActual) ctx.grupos?.cerrar();
    ctx.seleccionado = id;
    ctx.escena.seleccionar(id);
    const $ = ctx.$;
    $("ofChat").hidden = false;
    $("ofListaWrap").hidden = true;
    $("ofChatNombre").textContent = a.nombre + (a.esJefe ? " ★" : "");
    $("ofChatRol").textContent = a.rol;
    dibujarRetrato($("ofChatAvatar"), a);
    pintarEstado($("ofChatEstado"), a.estado);
    const chips = $("ofChatModelos");
    chips.innerHTML = "";
    const cadena = a.modelos?.length ? a.modelos : ctx.config.modelos.map(m => m.id);
    cadena.forEach((mid, i) => {
        const c = document.createElement("span");
        c.className = "of-chip" + (i === 0 ? " is-main" : "");
        c.textContent = (i === 0 ? "" : "↳ ") + nombreModelo(ctx, mid);
        chips.appendChild(c);
    });
    $("ofEditarBtn").hidden = !ctx.canEdit;
    const lista = $("ofMensajes");
    lista.innerHTML = "";
    ctx.historial = [];
    ctx.unsubChat?.();
    const pintarTodo = () => {
        lista.innerHTML = "";
        if (!ctx.historial.length) pintarMensaje(ctx, lista, "sistema", `Escríbele a ${a.nombre} para empezar. Responde con su rol y sus modelos.`);
        ctx.historial.forEach(m => pintarMensaje(ctx, lista, m.de, m.texto, m.modelo, a));
        const ahora = ctx.agentes.find(x => x.id === id) || a;
        if (ctx.escribiendo === id || escribiendo(ahora)) pintarEscribiendo(lista, ahora);
    };
    ctx.repintarChat = pintarTodo;
    if (ctx.local) { pintarTodo(); return; }
    const q = query(collection(ctx.db, COL_AGENTES, id, "mensajes"), orderBy("creadoEn", "desc"), limit(30));
    ctx.unsubChat = onSnapshot(q, (snap) => {
        if (ctx.seleccionado !== id) return;
        ctx.historial = snap.docs.map(d => d.data()).reverse();
        pintarTodo();
    }, () => pintarMensaje(ctx, lista, "sistema", "No se pudo cargar el historial."));
    $("ofInput").focus({ preventScroll: true });
}

function cerrarChat(ctx) {
    if (ctx.grupoActual) ctx.grupos?.cerrar();
    ctx.seleccionado = null;
    ctx.unsubChat?.();
    ctx.escena.seleccionar(null);
    ctx.$("ofChat").hidden = true;
    ctx.$("ofListaWrap").hidden = false;
}

function pintarMensaje(ctx, lista, de, texto, modelo, agente, nombre = "") {
    const li = document.createElement("li");
    li.className = "of-msg of-msg-" + de;
    if (de === "agente" && agente) {
        const av = document.createElement("canvas");
        av.width = av.height = 32; av.className = "of-msg-avatar";
        dibujarRetrato(av, agente);
        li.appendChild(av);
    }
    const cuerpo = document.createElement("div");
    if (nombre) {
        const n = document.createElement("b"); n.className = "of-msg-nombre"; n.textContent = nombre;
        if (agente?.color) n.style.color = agente.color;
        cuerpo.appendChild(n);
    }
    const p = document.createElement("p");
    p.textContent = texto;
    cuerpo.appendChild(p);
    if (modelo && de === "agente") {
        const sm = document.createElement("small");
        sm.textContent = nombreModelo(ctx, modelo);
        cuerpo.appendChild(sm);
    }
    li.appendChild(cuerpo);
    lista.appendChild(li);
    lista.scrollTop = lista.scrollHeight;
}

function pintarEscribiendo(lista, agente) {
    const li = document.createElement("li");
    li.className = "of-msg of-msg-agente of-escribiendo";
    const av = document.createElement("canvas");
    av.width = av.height = 32; av.className = "of-msg-avatar";
    dibujarRetrato(av, agente);
    const d = document.createElement("div");
    d.innerHTML = "<span></span><span></span><span></span>";
    li.append(av, d);
    lista.appendChild(li);
    lista.scrollTop = lista.scrollHeight;
}

/** El worker escribe la respuesta: mientras tanto el agente queda «trabajando» con «Escribiendo…». */
const escribiendo = (a) => a?.estado === "trabajando" && /^(Escribiendo|Le contesto|Planeando)/.test(a.burbuja || "");

/**
 * Crea el pedido en el worker y, mientras la página siga abierta, le pide seguir fase por fase.
 * Si la cierras (o se corta la red), el cron del worker lo termina solo: nada se pierde.
 */
async function seguirPedido(ctx, body) {
    let r = await api(ctx, "/pedidos", body);
    for (let vueltas = 0; r.estado === "pendiente" && vueltas < 40; vueltas++) {
        if (r.ocupado) await new Promise(res => setTimeout(res, 15000));
        try { r = { ...r, ...await api(ctx, `/pedidos/${r.id}/seguir`, {}) }; }
        catch (err) { return { ...r, aviso: err.message }; }   // sin red o el worker se cortó: lo retoma el cron
    }
    return r;
}

async function enviarMensaje(ctx, texto) {
    if (ctx.grupoActual) return ctx.grupos.enviar(texto);
    const a = ctx.agentes.find(x => x.id === ctx.seleccionado);
    if (!a || !texto.trim() || ctx.escribiendo === a.id) return;
    if (!ctx.enrutadorOk) { await ctx.enrutadorListo; if (ctx.escribiendo === a.id) return; }
    if (ctx.local || !ctx.enrutadorOk) return enviarDemo(ctx, a, texto);
    ctx.escribiendo = a.id;
    ctx.$("ofEnviar").disabled = true;
    let aviso = "";
    try {
        await addDoc(collection(ctx.db, COL_AGENTES, a.id, "mensajes"), { de: "usuario", texto, autor: ctx.currentUser?.email || "", creadoEn: serverTimestamp() });
        ctx.repintarChat?.();
        const r = await seguirPedido(ctx, { tipo: "chat", agente: a.id });
        if (r?.aviso) aviso = `La oficina no alcanzó a responder (${r.aviso}). Lo retoma sola en el próximo minuto.`;
        else if (r?.estado === "error" && r.error) aviso = "No se pudo responder: " + r.error;
    } catch (err) {
        aviso = "No pude enviarlo: " + err.message;
    } finally {
        ctx.escribiendo = null;
        ctx.repintarChat?.();
        ctx.$("ofEnviar").disabled = false;
        // Va después de repintar: antes el repintado borraba el error y el chat quedaba en silencio.
        if (aviso) pintarMensaje(ctx, ctx.$("ofMensajes"), "sistema", aviso);
    }
}

/** Sin worker (modo local o enrutador caído): respuesta de demostración, no se guarda nada. */
async function enviarDemo(ctx, a, texto) {
    ctx.historial.push({ de: "usuario", texto });
    ctx.escribiendo = a.id; ctx.repintarChat?.();
    const r = await llamarModelo(ctx, a, [{ role: "user", content: texto }]);
    ctx.escribiendo = null;
    ctx.historial.push({ de: "agente", texto: r.texto, modelo: r.modelo });
    ctx.repintarChat?.();
}

/* ---------- Chat con el desarrollador: lo que le pidas queda como tarea ---------- */
function esDesarrollador(a) { return a.id === "desarrollador" || /desarroll/i.test(a.rol || ""); }
function esSeo(a) { return a.id === "seo" || /\bseo\b/i.test(a.rol || ""); }

/* ---------- Áreas ---------- */
function areas(ctx) { return ctx.config.areas?.length ? ctx.config.areas : AREAS_BASE; }
function areaDe(ctx, a) {
    const ids = areas(ctx).map(x => x.id);
    if (a?.area && ids.includes(a.area)) return a.area;
    return (a && (esDesarrollador(a) || esSeo(a)) && ids.includes("it")) ? "it" : ids[0];
}
const yE = (a, b) => `${a} ${/^h?[ií]/i.test(b) ? "e" : "y"} ${b}`;
/** Lo que el dueño escribió para el área del agente (Áreas → Instrucciones del área). */
function instruccionesArea(ctx, a) {
    const ar = areas(ctx).find(x => x.id === areaDe(ctx, a));
    const txt = String(ar?.instrucciones || "").trim().slice(0, 3000);
    return txt ? `\n\nINSTRUCCIONES DEL ÁREA ${ar.nombre} (obligatorias para ti; no cambian lo que el sistema te deja tocar):\n${txt}` : "";
}
function nombreArea(ctx, id) { return areas(ctx).find(x => x.id === id)?.nombre || id; }
function miembrosArea(ctx, id) { return ctx.agentes.filter(a => a.activo !== false && areaDe(ctx, a) === id); }
function liderArea(ctx, id) {
    const ar = areas(ctx).find(x => x.id === id);
    const ms = miembrosArea(ctx, id);
    return ms.find(a => a.id === ar?.lider) || ms.find(a => a.esJefe) || ms[0] || null;
}
/** «Cuándo asignarle trabajo» de la ficha; el desarrollador trae uno por defecto mientras no lo edites. */
function cuandoAsignar(a) {
    return (a.cuando || "").trim() || (esDesarrollador(a) ? "errores y fallos de ejecución de los scripts, y cambios a los scripts y plantillas de jdt-contenido (ve los errores reales y el código, y crea tareas de código que se prueban en GitHub)" : "");
}

/* ============================================
   TAREA DE EQUIPO (orquestación)
   ============================================ */
/**
 * Tarea de equipo: la arma y la trabaja el worker (cada líder planea su parte, cada agente hace su paso
 * y el jefe resume), aunque cierres la página. Aquí solo se crea; la lista se actualiza sola.
 * `opciones.areas` la limita a ciertas áreas (p. ej. una solicitud entre áreas que aprobaste).
 */
async function asignarAlEquipo(ctx, objetivo, opciones = {}) {
    if (!objetivo.trim()) return;
    const btn = ctx.$("ofAsignarBtn");
    btn.disabled = true;
    if (!ctx.enrutadorOk) await ctx.enrutadorListo;
    if (ctx.local || !ctx.enrutadorOk) { btn.disabled = false; ctx.setMsg(ctx.$("oficinaMsg"), "Sin conexión con el worker: no se puede repartir la tarea ahora.", "error"); return; }
    try {
        const r = await api(ctx, "/pedidos", { tipo: "equipo", objetivo, areas: opciones.areas || [], origen: opciones.origen || null });
        ctx.setMsg(ctx.$("oficinaMsg"), "");
        // Con la página abierta se avanza ya; si la cierras, el worker sigue solo.
        if (r.estado === "pendiente") seguirPedidoExistente(ctx, r).catch(() => {});
    } catch (err) {
        ctx.setMsg(ctx.$("oficinaMsg"), "No se pudo crear la tarea: " + err.message, "error");
    } finally { btn.disabled = false; }
}

async function seguirPedidoExistente(ctx, r) {
    for (let vueltas = 0; r.estado === "pendiente" && vueltas < 40; vueltas++) {
        if (r.ocupado) await new Promise(res => setTimeout(res, 15000));
        try { r = { ...r, ...await api(ctx, `/pedidos/${r.id}/seguir`, {}) }; } catch { return; }
    }
}



/** En vivo: el worker va guardando el plan, los pasos y el resumen de cada tarea. */
async function cargarTareas(ctx) {
    const lista = ctx.$("ofTareas");
    if (!lista || ctx.local || ctx.unsubTareas) return;
    ctx.unsubTareas = onSnapshot(query(collection(ctx.db, COL_TAREAS), orderBy("creadoEn", "desc"), limit(20)), (snap) => {
        ctx.tareas = snap.docs.map(d => ({ ...d.data(), id: d.id }));
        pintarTareas(ctx);
    }, (err) => console.warn("[oficina] tareas:", err.code || err.message));
}

/** Pinta las tareas de equipo según el filtro (los cambios de código los pinta la bandeja con el mismo filtro). */
function pintarTareas(ctx) {
    const lista = ctx.$("ofTareas");
    lista.innerHTML = "";
    const visibles = (ctx.tareas || []).filter(t => pasaFiltroTarea(ctx, t.estado));
    visibles.forEach(t => lista.appendChild(nodoTarea(ctx, t, false)));
    ctx.tareasVisibles = visibles.length;
    ctx.actualizarVacioTareas();
}
const VACIO_TAREAS = {
    activas: "No hay tareas en curso. Escribe un objetivo arriba y el jefe lo reparte, o pídele un cambio al desarrollador en su chat.",
    revisar: "No hay cambios esperando tu revisión.", terminadas: "Todavía no hay tareas terminadas.",
    error: "Ninguna tarea quedó con error.", todas: "Aún no hay tareas. Escribe un objetivo arriba y el jefe lo reparte, o pídele un cambio al desarrollador en su chat."
};
function iniciarFiltroTareas(ctx) {
    ctx.filtroTareas = "activas";
    ctx.actualizarVacioTareas = () => {
        const vacio = ctx.$("ofTareasVacio");
        vacio.textContent = VACIO_TAREAS[ctx.filtroTareas] || VACIO_TAREAS.todas;
        vacio.hidden = (ctx.tareasVisibles || 0) + (ctx.cambiosVisibles || 0) > 0;
    };
    document.querySelectorAll("[data-of-tfiltro]").forEach(b => b.addEventListener("click", () => {
        ctx.filtroTareas = b.dataset.ofTfiltro;
        document.querySelectorAll("[data-of-tfiltro]").forEach(x => x.classList.toggle("is-on", x === b));
        pintarTareas(ctx);
        ctx.repintarCambios?.();
    }));
}

/** Reintentar (mismo objetivo, tarea nueva) y eliminar una tarea de equipo. */
function botonesTarea(ctx, t) {
    if (!ctx.canEdit || ctx.local || !t.id) return null;
    const pie = document.createElement("footer"); pie.className = "of-prop-acciones";
    const msg = document.createElement("p"); msg.className = "adm-msg";
    if (t.estado === "por_aprobar") {
        // Solicitud entre áreas: el trabajo solo arranca con tu visto bueno.
        const si = document.createElement("button"); si.type = "button"; si.className = "adm-btn adm-btn-primary"; si.textContent = "Aprobar";
        si.addEventListener("click", async (e) => {
            e.preventDefault();
            si.disabled = true;
            await updateDoc(doc(ctx.db, COL_TAREAS, t.id), { estado: "aprobada", aprobadaPor: ctx.currentUser?.email || "", actualizadoEn: serverTimestamp() }).catch(() => {});
            ctx.grupos?.avisar(t.chat, `✅ El dueño aprobó la solicitud. ${nombreArea(ctx, t.area)} empieza a trabajarla.`);
            const lider = liderArea(ctx, t.area);
            if (lider) await ponerEstado(ctx, lider.id, "libre", "Solicitud aprobada");
            asignarAlEquipo(ctx, t.objetivo, { areas: [t.area], origen: { tipo: "entre_areas", desde: t.desde, solicitud: t.id } });
        });
        const no = document.createElement("button"); no.type = "button"; no.className = "adm-btn adm-btn-ghost"; no.textContent = "Rechazar";
        no.addEventListener("click", async (e) => {
            e.preventDefault();
            no.disabled = true;
            await updateDoc(doc(ctx.db, COL_TAREAS, t.id), { estado: "rechazada", actualizadoEn: serverTimestamp() }).catch(() => {});
            ctx.grupos?.avisar(t.chat, "❌ El dueño rechazó la solicitud; no se hace.");
            const lider = liderArea(ctx, t.area);
            if (lider && !(ctx.tareas || []).some(x => x.id !== t.id && x.estado === "por_aprobar" && x.area === t.area)) await ponerEstado(ctx, lider.id, "libre", "Solicitud rechazada");
            await cargarTareas(ctx);
        });
        pie.append(si, no);
    } else if (t.estado !== "planeando" && t.estado !== "en curso" && t.estado !== "aprobada" && t.estado !== "rechazada") {
        const r = botonIcono("reintentar", "Reintentar");
        r.addEventListener("click", async (e) => {
            e.preventDefault();
            r.disabled = true;
            ctx.setMsg(msg, "Revisando si falló por la cuota de los modelos…");
            // Si se cayó por la cuota, sigue desde el paso donde quedó; si no, vuelve a empezar como siempre.
            try {
                const d = await api(ctx, `/tareas/${t.id}/reanudar`);
                if (d.reanudada) { ctx.setMsg(msg, "Sigue desde donde quedó."); return; }
            } catch { /* sin respuesta del servidor: se hace lo de siempre */ }
            r.disabled = false; ctx.setMsg(msg, "");
            asignarAlEquipo(ctx, t.objetivo, t.areas?.length ? { areas: t.areas } : {});
        });
        pie.appendChild(r);
    }
    if (t.estado === "planeando" || t.estado === "en curso") {
        const pz = botonIcono(t.pausada ? "continuar" : "pausar", t.pausada ? "Continuar" : "Pausar");
        pz.addEventListener("click", async (e) => {
            e.preventDefault();
            pz.disabled = true; ctx.setMsg(msg, t.pausada ? "Retomando…" : "Pausando…");
            try { await api(ctx, `/tareas/${t.id}/${t.pausada ? "continuar" : "pausar"}`); ctx.setMsg(msg, ""); }
            catch (err) { ctx.setMsg(msg, "No se pudo: " + err.message, "error"); pz.disabled = false; }
        });
        pie.appendChild(pz);
    }
    const b = botonIcono("eliminar", "Eliminar", "of-peligro");
    b.addEventListener("click", async (e) => {
        e.preventDefault();
        if (!confirm("¿Eliminar esta tarea de equipo y su historial?")) return;
        b.disabled = true;
        try {
            await deleteDoc(doc(ctx.db, COL_TAREAS, t.id));
            ctx.tareas = (ctx.tareas || []).filter(x => x.id !== t.id);
            pintarTareas(ctx);
        } catch (err) { ctx.setMsg(msg, "No se pudo eliminar: " + (err.code || err.message), "error"); b.disabled = false; }
    });
    pie.appendChild(b);
    const caja = document.createElement("div"); caja.append(pie, msg);
    return caja;
}

function nodoTarea(ctx, t, abierta) {
    const plan = t.plan || [];
    const hechos = plan.filter(p => p.estado === "hecho").length;
    const det = document.createElement("details");
    det.className = "of-tarea of-tarea-" + (t.estado || "").replace(/\s/g, "-");
    det.open = abierta;

    const sum = document.createElement("summary");
    const izq = document.createElement("div");
    izq.className = "of-tarea-info";
    const b = document.createElement("b"); b.textContent = t.objetivo;
    const meta = document.createElement("small");
    meta.textContent = t.estado === "por_aprobar" ? `${nombreArea(ctx, t.desde)} le pide esto a ${nombreArea(ctx, t.area)} · espera tu aprobación`
        : t.estado === "aprobada" ? `Aprobada: ${nombreArea(ctx, t.area)} la está trabajando como tarea de equipo`
        : t.estado === "rechazada" ? `Rechazaste esta solicitud de ${nombreArea(ctx, t.desde)}`
        : (plan.length ? `${hechos} de ${plan.length} pasos` : "Los líderes están armando el plan…") + ((t.areas || []).length > 1 ? ` · ${t.areas.map(x => nombreArea(ctx, x)).join(" + ")}` : "");
    izq.append(b, meta);
    const caras = document.createElement("div");
    caras.className = "of-caras";
    [...new Set(plan.map(p => p.agente))].slice(0, 5).forEach(id => {
        const a = ctx.agentes.find(x => x.id === id);
        if (!a) return;
        const c = document.createElement("canvas"); c.width = c.height = 32; c.title = a.nombre;
        dibujarRetrato(c, a); caras.appendChild(c);
    });
    const est = document.createElement("span");
    est.className = "of-pill"; est.textContent = t.pausada ? "⏸ pausada" : ({ por_aprobar: "por aprobar" }[t.estado] || t.estado);
    sum.append(izq, caras, est);
    det.appendChild(sum);

    const barra = document.createElement("div");
    barra.className = "of-progreso";
    barra.innerHTML = "<i></i>";
    barra.firstChild.style.width = (plan.length ? Math.round(hechos / plan.length * 100) : 6) + "%";
    det.appendChild(barra);

    const ol = document.createElement("ol");
    ol.className = "of-linea";
    plan.forEach(p => {
        const a = ctx.agentes.find(x => x.id === p.agente);
        const li = document.createElement("li");
        li.className = "of-paso of-paso-" + p.estado;
        li.style.setProperty("--c", a?.color || "#94A3B8");
        const av = document.createElement("canvas"); av.width = av.height = 32; av.className = "of-paso-avatar";
        if (a) dibujarRetrato(av, a);
        const cuerpo = document.createElement("div");
        const h = document.createElement("div"); h.className = "of-paso-head";
        const nombre = document.createElement("strong"); nombre.textContent = (a?.nombre || p.agente) + (p.area && (t.areas || []).length > 1 ? ` · ${nombreArea(ctx, p.area)}` : "");
        const est2 = document.createElement("em"); est2.textContent = p.estado + (p.modelo ? " · " + nombreModelo(ctx, p.modelo) : "");
        h.append(nombre, est2);
        const tarea = document.createElement("span"); tarea.className = "of-paso-tarea"; tarea.textContent = p.tarea;
        cuerpo.append(h, tarea);
        if (p.resultado) { const r = document.createElement("p"); r.textContent = p.resultado; cuerpo.appendChild(r); }
        // Lo que dijo el líder del área: cada devolución y su visto bueno final.
        (p.devoluciones || []).forEach((d) => {
            const r = document.createElement("p"); r.className = "of-paso-jefe";
            r.textContent = `↩ ${d.por} lo devolvió${d.a ? ` (lo rehace ${d.a})` : ""}: ${d.motivo}${d.correcciones?.length ? " · " + d.correcciones.join(" | ") : ""}${d.enfoque ? " · otro camino: " + d.enfoque : ""}`;
            cuerpo.appendChild(r);
        });
        if (p.revision) {
            const r = document.createElement("p"); r.className = "of-paso-jefe";
            r.textContent = p.revision.aprobado ? `✓ ${p.revision.por} lo aprobó${p.revision.motivo ? ": " + p.revision.motivo : ""}` : `⚠ ${p.revision.por} lo dejó pasar con observaciones: ${p.revision.motivo}`;
            cuerpo.appendChild(r);
        }
        li.append(av, cuerpo);
        ol.appendChild(li);
    });
    det.appendChild(ol);
    if (t.estado === "por_aprobar" || t.detalle) {
        const r = document.createElement("div"); r.className = "of-resumen";
        const h = document.createElement("strong"); h.textContent = `Lo que se dijeron ${yE(nombreArea(ctx, t.desde), nombreArea(ctx, t.area))}`;
        const p = document.createElement("p"); p.textContent = t.detalle || "";
        r.append(h, p); det.appendChild(r);
    }
    if (t.resumen) {
        const r = document.createElement("div"); r.className = "of-resumen";
        const h = document.createElement("strong"); h.textContent = "Resumen del jefe";
        const p = document.createElement("p"); p.textContent = t.resumen;
        r.append(h, p); det.appendChild(r);
    }
    if (!abierta) { const acc = botonesTarea(ctx, t); if (acc) det.appendChild(acc); }
    return det;
}

/* ============================================
   EDICIÓN (agentes y enrutador)
   ============================================ */
function abrirEditor(ctx, id) {
    const $ = ctx.$;
    const a = ctx.agentes.find(x => x.id === id) || { modelos: [], color: "#60a5fa", piel: 0 };
    ctx.editando = id || null;
    $("ofaTitulo").textContent = id ? "Editar agente" : "Nuevo agente";
    $("ofaNombre").value = a.nombre || "";
    $("ofaRol").value = a.rol || "";
    $("ofaPrompt").value = a.prompt || "";
    $("ofaCuando").value = a.cuando || "";
    const selLabor = $("ofaLabor");
    selLabor.innerHTML = "";
    const deducida = laborDe({ ...a, labor: null });
    const auto = document.createElement("option"); auto.value = ""; auto.textContent = "Automática (" + NOMBRE_LABOR[deducida] + ")"; selLabor.appendChild(auto);
    Object.keys(LABORES).forEach(k => { const o = document.createElement("option"); o.value = k; o.textContent = NOMBRE_LABOR[k]; selLabor.appendChild(o); });
    selLabor.value = a.labor && LABORES[a.labor] ? a.labor : "";
    const selArea = $("ofaArea");
    selArea.innerHTML = "";
    areas(ctx).forEach(ar => { const o = document.createElement("option"); o.value = ar.id; o.textContent = ar.nombre; selArea.appendChild(o); });
    selArea.value = id ? areaDe(ctx, a) : areas(ctx)[0].id;
    const asig = $("ofaAsignables");
    asig.innerHTML = "";
    ctx.agentes.filter(x => x.id !== id).forEach(x => {
        const l = document.createElement("label");
        l.innerHTML = `<input type="checkbox" value="${x.id}" ${(a.puedeAsignar || []).includes(x.id) ? "checked" : ""}> <span></span>`;
        l.querySelector("span").textContent = `${x.nombre} · ${x.rol || ""}`;
        asig.appendChild(l);
    });
    cargarVestuario(ctx, a);
    $("ofaJefe").checked = !!a.esJefe;
    $("ofaActivo").checked = a.activo !== false;
    $("ofaBorrar").hidden = !id;
    const cont = $("ofaModelos");
    cont.innerHTML = "";
    const orden = [...(a.modelos || []), ...ctx.config.modelos.map(m => m.id).filter(m => !(a.modelos || []).includes(m))];
    orden.forEach(mid => {
        const li = document.createElement("li");
        li.dataset.id = mid;
        li.innerHTML = `<label><input type="checkbox" ${(a.modelos || []).includes(mid) ? "checked" : ""}> <span></span></label>
            <button type="button" class="adm-link" data-mover="-1" aria-label="Subir">▲</button>
            <button type="button" class="adm-link" data-mover="1" aria-label="Bajar">▼</button>`;
        const dueno = ctx.agentes.find(x => x.id !== id && x.modelos?.[0] === mid);
        li.querySelector("span").textContent = nombreModelo(ctx, mid) + (dueno ? ` · lo usa ${dueno.nombre}` : "");
        cont.appendChild(li);
    });
    ctx.setMsg($("ofaMsg"), "");
    $("oficinaAgenteDialog").showModal();
}

async function guardarEditor(ctx) {
    const $ = ctx.$;
    const nombre = $("ofaNombre").value.trim();
    if (!nombre) { ctx.setMsg($("ofaMsg"), "El nombre es obligatorio.", "error"); return; }
    const modelos = [...$("ofaModelos").children].filter(li => li.querySelector("input").checked).map(li => li.dataset.id);
    const id = ctx.editando || slug(nombre) + "-" + Math.random().toString(36).slice(2, 6);
    const esJefe = $("ofaJefe").checked;
    try {
        if (esJefe) for (const o of ctx.agentes.filter(x => x.esJefe && x.id !== id)) await guardarAgente(ctx, o.id, { esJefe: false });
        await guardarAgente(ctx, id, {
            nombre, rol: $("ofaRol").value.trim() || "Agente", prompt: $("ofaPrompt").value.trim(),
            cuando: $("ofaCuando").value.trim(),
            labor: $("ofaLabor").value || null,
            area: $("ofaArea").value || areas(ctx)[0].id,
            puedeAsignar: [...$("ofaAsignables").querySelectorAll("input:checked")].map(i => i.value),
            ...leerVestuario(ctx), esJefe, modelos,
            activo: $("ofaActivo").checked,
            ...(ctx.editando ? {} : { estado: "libre", burbuja: "", orden: ctx.agentes.length })
        });
        await ajustarReparto(ctx, ctx.agentes.some(x => x.id === id) ? ctx.agentes.map(x => (x.id === id ? { ...x, modelos, activo: $("ofaActivo").checked } : x)) : [...ctx.agentes, { id, modelos }]);
        $("oficinaAgenteDialog").close();
        if (ctx.seleccionado === id) abrirAgente(ctx, id);
    } catch (err) { ctx.setMsg($("ofaMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

/** Si ya hay un reparto aplicado, los dueños de cada modelo siguen lo que marcaste a mano en la ficha del agente. */
async function ajustarReparto(ctx, agentes) {
    const r = ctx.config.reparto;
    if (!r?.activo) return;
    const nuevo = repartoDe(agentes, [...(r.reserva || []), ...(r.duenos || []).map(d => d.modelo)]);   // lo que alguien suelta vuelve a la reserva
    await guardarConfig(ctx, { ...ctx.config, reparto: nuevo });
}

/* ---------- Vestuario del agente (vista previa en vivo) ---------- */
const PIEL_VIEJA = [1, 3, 4];   // los agentes guardados antes tenían 3 tonos; ahora hay 6
const PALETA_AZAR = ["#FACC15", "#60a5fa", "#f472b6", "#a78bfa", "#34d399", "#fb923c", "#f87171", "#22d3ee", "#e2e8f0", "#1e293b", "#0f766e", "#7c2d12"];
const PELO_AZAR = ["#1f1410", "#4a2a17", "#111827", "#7c4a1e", "#b45309", "#d6d3d1", "#facc15", "#7f1d1d"];

function prepararVestuario(ctx) {
    const $ = ctx.$;
    if ($("ofaPiel").options.length) return;
    VESTUARIO.piel.forEach((n, i) => $("ofaPiel").add(new Option(n, String(i))));
    for (const [k, n] of Object.entries(VESTUARIO.peinado)) $("ofaPeinado").add(new Option(n, k));
    for (const [k, n] of Object.entries(VESTUARIO.prenda)) $("ofaPrenda").add(new Option(n, k));
    for (const [k, n] of Object.entries(VESTUARIO.accesorios)) {
        const l = document.createElement("label");
        l.className = "of-chip";
        l.innerHTML = `<input type="checkbox" value="${k}"> <span></span>`;
        l.querySelector("span").textContent = n;
        $("ofaAccesorios").appendChild(l);
    }
    const repintar = () => pintarVista(ctx);
    ["ofaPiel", "ofaPeinado", "ofaPelo", "ofaPrenda", "ofaColor", "ofaColor2", "ofaPantalon", "ofaZapatos", "ofaJefe"].forEach(id => $(id).addEventListener("input", repintar));
    $("ofaAccesorios").addEventListener("change", repintar);
    $("ofaAzar").addEventListener("click", () => {
        const azar = (l) => l[Math.floor(Math.random() * l.length)];
        $("ofaPiel").value = String(Math.floor(Math.random() * VESTUARIO.piel.length));
        $("ofaPeinado").value = azar(Object.keys(VESTUARIO.peinado));
        $("ofaPelo").value = azar(PELO_AZAR);
        $("ofaPrenda").value = azar(Object.keys(VESTUARIO.prenda));
        $("ofaColor").value = azar(PALETA_AZAR); $("ofaColor2").value = azar(PALETA_AZAR);
        $("ofaPantalon").value = azar(["#1e293b", "#27324f", "#3f2f22", "#334155", "#1e3a8a", "#52525b"]);
        $("ofaZapatos").value = azar(["#0a0e27", "#f8fafc", "#7c2d12", "#111827"]);
        $("ofaAccesorios").querySelectorAll("input").forEach(c => { c.checked = Math.random() < .25; });
        repintar();
    });
}

function cargarVestuario(ctx, a) {
    const $ = ctx.$;
    prepararVestuario(ctx);
    const piel = a.piel == null ? 1 : (a.pielV2 ? a.piel : PIEL_VIEJA[a.piel] ?? a.piel);
    $("ofaPiel").value = String(piel);
    $("ofaPeinado").value = a.peinado || "corto";
    $("ofaPelo").value = a.pelo || "#4a2a17";
    $("ofaPrenda").value = a.prenda || "camisa";
    $("ofaColor").value = a.color || "#60a5fa";
    $("ofaColor2").value = a.color2 || "#1e293b";
    $("ofaPantalon").value = a.pantalon || "#1e293b";
    $("ofaZapatos").value = a.zapatos || "#0a0e27";
    const acc = new Set(a.accesorios || (a.esJefe ? ["corbata"] : []));
    $("ofaAccesorios").querySelectorAll("input").forEach(c => { c.checked = acc.has(c.value); });
    ctx.vistaId = a.id || "nuevo";
    pintarVista(ctx);
}

function leerVestuario(ctx) {
    const $ = ctx.$;
    return {
        piel: Number($("ofaPiel").value), pielV2: true,
        peinado: $("ofaPeinado").value, pelo: $("ofaPelo").value, prenda: $("ofaPrenda").value,
        color: $("ofaColor").value, color2: $("ofaColor2").value,
        pantalon: $("ofaPantalon").value, zapatos: $("ofaZapatos").value,
        accesorios: [...$("ofaAccesorios").querySelectorAll("input:checked")].map(c => c.value)
    };
}

function pintarVista(ctx) {
    dibujarRetrato(ctx.$("ofaVista"), { id: ctx.vistaId, nombre: ctx.$("ofaNombre").value, esJefe: ctx.$("ofaJefe").checked, ...leerVestuario(ctx) }, { cuerpo: true });
}

async function borrarAgente(ctx) {
    const id = ctx.editando;
    if (!id || !confirm("¿Quitar este agente de la oficina? Su historial de chat se conserva en Firestore.")) return;
    try {
        if (ctx.local) ctx.agentes = ctx.agentes.filter(a => a.id !== id);
        else await deleteDoc(doc(ctx.db, COL_AGENTES, id));
        await ajustarReparto(ctx, ctx.agentes.filter(x => x.id !== id));
        ctx.$("oficinaAgenteDialog").close();
        if (ctx.seleccionado === id) cerrarChat(ctx);
        refrescar(ctx);
    } catch (err) { ctx.setMsg(ctx.$("ofaMsg"), "No se pudo quitar: " + (err.code || err.message), "error"); }
}

/* ---------- Horario de producción ---------- */
const DIAS = [[1, "Lun"], [2, "Mar"], [3, "Mié"], [4, "Jue"], [5, "Vie"], [6, "Sáb"], [0, "Dom"]];
const horaTxt = (h) => h === 0 ? "12 a. m." : h < 12 ? `${h} a. m.` : h === 12 ? "12 m." : `${h - 12} p. m.`;
const horario = (ctx) => ({ ...HORARIO_BASE, ...(ctx.config.produccion || {}) });

function textoHorario(h) {
    if (h.activa === false || !h.horas?.length || !h.dias?.length) return "La producción automática está pausada.";
    const horas = [...h.horas].map(Number).sort((a, b) => a - b).map(horaTxt).join(", ");
    const dias = h.dias.length === 7 ? "todos los días" : DIAS.filter(([n]) => h.dias.map(Number).includes(n)).map(([, t]) => t).join(", ");
    return `El equipo produce solo ${dias} a las ${horas}`.replace(/\.?$/, ".");
}
function pintarResumenHorario(ctx) {
    const el = ctx.$("ofBandejaHorario");
    if (el) el.textContent = textoHorario(horario(ctx));
}

function abrirHorario(ctx) {
    const $ = ctx.$, h = horario(ctx);
    if (!$("ofhHoras").children.length) {
        for (let n = 0; n < 24; n++) $("ofhHoras").appendChild(chip(String(n), horaTxt(n)));
        DIAS.forEach(([n, txt]) => $("ofhDias").appendChild(chip(String(n), txt)));
        const resumen = () => { $("ofhResumen").textContent = textoHorario(leerHorario(ctx)); };
        ["ofhHoras", "ofhDias", "ofhActiva"].forEach(id => $(id).addEventListener("change", resumen));
    }
    $("ofhActiva").checked = h.activa !== false;
    $("ofhHoras").querySelectorAll("input").forEach(c => { c.checked = h.horas.map(Number).includes(Number(c.value)); });
    $("ofhDias").querySelectorAll("input").forEach(c => { c.checked = h.dias.map(Number).includes(Number(c.value)); });
    $("ofhMaxDia").value = h.maxPorDia;
    $("ofhMaxPend").value = h.maxPendientes;
    $("ofhNota").value = h.notaMinima ?? HORARIO_BASE.notaMinima;
    $("ofhVueltas").value = h.maxVueltasNota ?? HORARIO_BASE.maxVueltasNota;
    $("ofhVueltasDev").value = ctx.config?.desarrollo?.maxVueltas ?? 0;
    $("ofhInformeBloquea").checked = ctx.config?.desarrollo?.informeBloquea !== false;
    $("ofhVisualActiva").checked = ctx.config?.revisorVisual?.activa !== false;
    const jf = ctx.config?.jefes || {};
    $("ofhJefesActiva").checked = jf.activa !== false;
    $("ofhJefesMax").value = jf.maxDevoluciones ?? 2;
    $("ofhJefesCada").value = jf.intervenirCada ?? 3;
    const vz = ctx.config?.produccion?.variedad || {};
    $("ofhVarActiva").checked = vz.activa !== false;
    $("ofhVarEvitar").value = vz.evitarUltimos ?? 8;
    $("ofhVarMaxTipo").value = vz.maxPorTipo ?? 2;
    $("ofhVarOblig").value = vz.obligatorios ?? 5;
    $("ofhVarEvitarComp").value = vz.evitarComponentes ?? 3;
    $("ofhVarClaro").value = vz.claroCada ?? 3;
    $("ofhResumen").textContent = textoHorario(h);
    ctx.setMsg($("ofhMsg"), "");
    $("oficinaHorarioDialog").showModal();
}
/* Un solo botón «Configuración» agrupa Avisos, Horario, Flujo, Reglas, Áreas, Repositorios, Modelos y Nuevo agente. */
function iniciarMenuConfig(ctx) {
    const $ = ctx.$, btn = $("ofMenuBtn"), menu = $("ofMenu"), wrap = $("ofMenuWrap");
    if (!btn || !menu) return;
    const cerrar = (devolverFoco) => { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); if (devolverFoco) btn.focus(); };
    const abrir = () => { menu.hidden = false; btn.setAttribute("aria-expanded", "true"); menu.querySelector(".of-menu-item:not([hidden])")?.focus(); };
    btn.addEventListener("click", () => menu.hidden ? abrir() : cerrar(false));
    menu.addEventListener("click", (e) => { if (e.target.closest(".of-menu-item")) cerrar(false); });
    document.addEventListener("click", (e) => { if (!menu.hidden && !wrap.contains(e.target)) cerrar(false); });
    wrap.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !menu.hidden) { e.preventDefault(); cerrar(true); return; }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const items = [...menu.querySelectorAll(".of-menu-item:not([hidden])")];
        if (!items.length || menu.hidden) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    });
}
function chip(valor, texto) {
    const l = document.createElement("label");
    l.className = "of-chip";
    l.innerHTML = `<input type="checkbox" value="${valor}"><span></span>`;
    l.querySelector("span").textContent = texto;
    return l;
}
function leerHorario(ctx) {
    const $ = ctx.$;
    const marcados = (id) => [...$(id).querySelectorAll("input:checked")].map(c => Number(c.value));
    return {
        activa: $("ofhActiva").checked, horas: marcados("ofhHoras"), dias: marcados("ofhDias"),
        maxPorDia: Math.max(1, Math.min(24, Number($("ofhMaxDia").value) || HORARIO_BASE.maxPorDia)),
        maxPendientes: Math.max(1, Math.min(30, Number($("ofhMaxPend").value) || HORARIO_BASE.maxPendientes)),
        notaMinima: Math.max(1, Math.min(10, Number($("ofhNota").value) || HORARIO_BASE.notaMinima)),
        maxVueltasNota: Math.max(0, Math.min(40, Math.floor(Number($("ofhVueltas").value)) || 0)),
        variedad: {
            ...(ctx.config?.produccion?.variedad || {}),
            activa: $("ofhVarActiva").checked,
            evitarUltimos: Math.max(1, Math.min(20, Math.floor(Number($("ofhVarEvitar").value)) || 8)),
            maxPorTipo: Math.max(1, Math.min(4, Math.floor(Number($("ofhVarMaxTipo").value)) || 2)),
            obligatorios: Math.max(2, Math.min(8, Math.floor(Number($("ofhVarOblig").value)) || 5)),
            evitarComponentes: Math.max(0, Math.min(10, Number.isFinite(Number($("ofhVarEvitarComp").value)) ? Math.floor(Number($("ofhVarEvitarComp").value)) : 3)),
            claroCada: Math.max(0, Math.min(10, Number.isFinite(Number($("ofhVarClaro").value)) ? Math.floor(Number($("ofhVarClaro").value)) : 3))
        }
    };
}
async function guardarHorario(ctx) {
    const $ = ctx.$, produccion = leerHorario(ctx);
    if (produccion.activa && (!produccion.horas.length || !produccion.dias.length)) {
        ctx.setMsg($("ofhMsg"), "Marca al menos una hora y un día, o desactiva la producción automática.", "error"); return;
    }
    try {
        const maxVueltas = Math.max(0, Math.min(40, Math.floor(Number($("ofhVueltasDev").value)) || 0));
        const entero = (id, def, min, max) => { const n = Math.floor(Number($(id).value)); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def; };
        const jefes = { activa: $("ofhJefesActiva").checked, maxDevoluciones: entero("ofhJefesMax", 2, 0, 5), intervenirCada: entero("ofhJefesCada", 3, 0, 10) };
        await guardarConfig(ctx, { ...ctx.config, produccion, jefes, revisorVisual: { ...(ctx.config?.revisorVisual || {}), activa: $("ofhVisualActiva").checked }, desarrollo: { ...(ctx.config?.desarrollo || {}), maxVueltas, informeBloquea: $("ofhInformeBloquea").checked } });
        pintarResumenHorario(ctx);
        $("oficinaHorarioDialog").close();
    } catch (err) { ctx.setMsg($("ofhMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

/* ---------- Flujo de producción (Oficina/config.flujo; el worker lo lee en produccion.js) ---------- */
// Los 5 pasos base van siempre y en este orden; entre ellos se pueden meter otros agentes que dejan notas.
const ETAPAS_FLUJO = {
    investigar: { id: "investigador", rx: /investig/i, txt: "Busca tendencias y propone temas" },
    planear: { id: "jefe", rx: /jef/i, jefe: true, txt: "Elige tema, tipo y brief" },
    guion: { id: "guionista", rx: /guion/i, txt: "Escribe el guion y el caption del Reel" },
    animar: { id: "animador", rx: /anim/i, txt: "Escribe en código cada escena del guion, sin plantillas" },
    banner: { id: "disenador", rx: /diseñ/i, txt: "Diseña el banner y su caption" },
    revisar: { id: "revisor", rx: /revis/i, txt: "Califica la pieza y pide correcciones" }
};
const BASE_FLUJO = Object.keys(ETAPAS_FLUJO);
function flujoActual(ctx) {
    const pasos = (ctx.config.flujo?.pasos || []).filter(x => x?.etapa || x?.agente);
    const base = pasos.filter(x => x.etapa).map(x => x.etapa);
    return base.join() === BASE_FLUJO.join() && pasos[0]?.etapa === "investigar" ? pasos : BASE_FLUJO.map(etapa => ({ etapa }));
}
function agenteDeEtapa(ctx, etapa) {
    const e = ETAPAS_FLUJO[etapa], ags = ctx.agentes || [];
    return (e.jefe && ags.find(a => a.esJefe)) || ags.find(a => a.id === e.id) || ags.find(a => e.rx.test(a.rol || ""));
}
function abrirFlujo(ctx) {
    const $ = ctx.$;
    ctx.flujoEdit = flujoActual(ctx).map(x => ({ ...x }));
    const sel = $("offAgente");
    sel.innerHTML = "";
    (ctx.agentes || []).filter(a => a.activo !== false).forEach(a => {
        const o = document.createElement("option"); o.value = a.id; o.textContent = `${a.nombre} · ${a.rol}`; sel.appendChild(o);
    });
    ctx.setMsg($("offMsg"), "");
    pintarFlujo(ctx);
    $("oficinaFlujoDialog").showModal();
}
function pintarFlujo(ctx) {
    const ol = ctx.$("offPasos"), pasos = ctx.flujoEdit;
    ol.innerHTML = "";
    const fila = (a, nombre, txt, clase) => {
        const li = document.createElement("li"); li.className = "of-flujo-paso " + clase;
        const av = document.createElement("canvas"); av.width = av.height = 32; av.className = "of-flujo-avatar";
        if (a) dibujarRetrato(av, a);
        const cuerpo = document.createElement("div"); cuerpo.className = "of-flujo-txt";
        const b = document.createElement("b"); b.textContent = nombre;
        const sm = document.createElement("small"); sm.textContent = txt;
        cuerpo.append(b, sm); li.append(av, cuerpo); ol.appendChild(li);
        return li;
    };
    pasos.forEach((x, i) => {
        if (x.etapa) {
            const a = agenteDeEtapa(ctx, x.etapa);
            fila(a, a?.nombre || "(sin agente para este paso)", ETAPAS_FLUJO[x.etapa].txt, "is-base");
            return;
        }
        const a = (ctx.agentes || []).find(g => g.id === x.agente);
        const li = fila(a, a?.nombre || "Agente borrado", `${a?.rol || ""} · revisa la pieza desde su rol y deja notas para los siguientes`, "is-extra");
        const acciones = document.createElement("div"); acciones.className = "of-flujo-acciones";
        const btn = (txt, titulo, fn, off) => {
            const b = document.createElement("button"); b.type = "button"; b.className = "adm-btn adm-btn-ghost"; b.textContent = txt; b.title = titulo; b.disabled = !!off;
            b.addEventListener("click", () => { fn(); pintarFlujo(ctx); }); acciones.appendChild(b);
        };
        btn("↑", "Subir", () => { [pasos[i - 1], pasos[i]] = [pasos[i], pasos[i - 1]]; }, i <= 1);
        btn("↓", "Bajar", () => { [pasos[i + 1], pasos[i]] = [pasos[i], pasos[i + 1]]; }, i >= pasos.length - 1);
        btn("✕", "Quitar del flujo", () => { pasos.splice(i, 1); });
        li.appendChild(acciones);
    });
    fila(null, "GitHub", "Valida con los scripts y genera el video y el banner de muestra; luego tú apruebas", "is-fin");
}
async function guardarFlujo(ctx) {
    const $ = ctx.$;
    try {
        await guardarConfig(ctx, { ...ctx.config, flujo: { pasos: ctx.flujoEdit } });
        $("oficinaFlujoDialog").close();
    } catch (err) { ctx.setMsg($("offMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

/* ---------- Reglas de los agentes (Oficina/config.reglas) ---------- */
// Si no se han editado, valen las de fábrica (REGLAS_OFICINA y REGLAS_DESARROLLADOR).
/* ---------- Áreas: nombre, líder y color (Oficina/config.areas) ---------- */
function abrirAreas(ctx) {
    ctx.areasEdit = areas(ctx).map(x => ({ ...x }));
    pintarAreas(ctx);
    ctx.setMsg(ctx.$("ofarMsg"), "");
    ctx.$("oficinaAreasDialog").showModal();
}

function pintarAreas(ctx) {
    const ul = ctx.$("ofarLista");
    ul.innerHTML = "";
    ctx.areasEdit.forEach((ar, i) => {
        const li = document.createElement("li"); li.className = "of-area-fila";
        const ms = ar.id ? miembrosArea(ctx, ar.id) : [];
        li.innerHTML = `<input type="color" aria-label="Color del área">
            <label class="adm-field"><span>Nombre</span><input type="text" maxlength="30" required></label>
            <label class="adm-field"><span>Líder</span><select></select></label>
            <small class="of-area-miembros"></small>
            <button type="button" class="adm-link of-peligro" aria-label="Quitar área">Quitar</button>
            <label class="adm-field of-area-instr"><span>Instrucciones del área <small>(las leen todos sus agentes en chats, grupos, tareas y producción)</small></span><textarea rows="3" maxlength="3000" placeholder="Ej.: «Hablen siempre en tono cercano y sin tecnicismos. Todo lo que propongan debe apuntar a negocios de Bogotá.»"></textarea></label>`;
        const [color, nombre] = li.querySelectorAll("input");
        const instr = li.querySelector("textarea");
        instr.value = ar.instrucciones || "";
        instr.addEventListener("input", () => { ar.instrucciones = instr.value; });
        const sel = li.querySelector("select");
        color.value = ar.color || "#94A3B8";
        nombre.value = ar.nombre || "";
        color.addEventListener("input", () => { ar.color = color.value; });
        nombre.addEventListener("input", () => { ar.nombre = nombre.value; });
        const opciones = ms.length ? ms : ctx.agentes;
        sel.innerHTML = `<option value="">— Elige —</option>`;
        opciones.forEach(a => { const o = document.createElement("option"); o.value = a.id; o.textContent = `${a.nombre} · ${a.rol}`; sel.appendChild(o); });
        sel.value = opciones.some(a => a.id === ar.lider) ? ar.lider : (liderArea(ctx, ar.id)?.id || "");
        ar.lider = sel.value;
        sel.addEventListener("change", () => { ar.lider = sel.value; });
        li.querySelector(".of-area-miembros").textContent = ms.length ? ms.map(a => a.nombre).join(", ") : "Sin agentes todavía: asígnalos desde la ficha de cada agente («Área»).";
        const quitar = li.querySelector("button");
        quitar.hidden = ctx.areasEdit.length <= 1;
        quitar.addEventListener("click", () => {
            if (ms.length && !confirm(`${ar.nombre} tiene ${ms.length} agente(s). Pasarán al área ${ctx.areasEdit.find(x => x !== ar)?.nombre}. ¿Quitar el área?`)) return;
            ctx.areasEdit.splice(i, 1); pintarAreas(ctx);
        });
        ul.appendChild(li);
    });
}

async function guardarAreas(ctx) {
    const lista = ctx.areasEdit.map(a => ({ ...a, nombre: String(a.nombre || "").trim(), instrucciones: String(a.instrucciones || "").trim() }));
    if (lista.some(a => !a.nombre)) { ctx.setMsg(ctx.$("ofarMsg"), "Cada área necesita un nombre.", "error"); return; }
    const usados = new Set();
    for (const a of lista) {
        if (!a.id) a.id = slug(a.nombre) || "area";
        while (usados.has(a.id)) a.id += "-2";
        usados.add(a.id);
    }
    try {
        // Los agentes de un área que se quitó pasan a la primera área.
        const ids = new Set(lista.map(a => a.id));
        for (const ag of ctx.agentes.filter(x => x.area && !ids.has(x.area))) await guardarAgente(ctx, ag.id, { area: lista[0].id });
        await guardarConfig(ctx, { ...ctx.config, areas: lista });
        ctx.$("oficinaAreasDialog").close();
        refrescar(ctx);
    } catch (err) { ctx.setMsg(ctx.$("ofarMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

function reglas(ctx) {
    const r = ctx.config.reglas || {};
    return { generales: (r.generales || "").trim() || REGLAS_OFICINA, desarrollador: (r.desarrollador || "").trim() || REGLAS_DESARROLLADOR };
}
function abrirReglas(ctx) {
    const $ = ctx.$, r = reglas(ctx);
    $("ofrGenerales").value = r.generales;
    $("ofrDesarrollador").value = r.desarrollador;
    ctx.setMsg($("ofrMsg"), "");
    $("oficinaReglasDialog").showModal();
}
async function guardarReglas(ctx, deFabrica = false) {
    const $ = ctx.$;
    const generales = deFabrica ? "" : $("ofrGenerales").value.trim();
    const desarrollador = deFabrica ? "" : $("ofrDesarrollador").value.trim();
    // Guardar el texto de fábrica tal cual equivale a no haberlo editado: así futuras mejoras de fábrica sí llegan.
    const valor = { generales: generales === REGLAS_OFICINA ? "" : generales, desarrollador: desarrollador === REGLAS_DESARROLLADOR ? "" : desarrollador };
    try {
        await guardarConfig(ctx, { ...ctx.config, reglas: valor });
        if (deFabrica) { $("ofrGenerales").value = REGLAS_OFICINA; $("ofrDesarrollador").value = REGLAS_DESARROLLADOR; ctx.setMsg($("ofrMsg"), "Se restauraron las reglas de fábrica.", "success"); }
        else $("oficinaReglasDialog").close();
    } catch (err) { ctx.setMsg($("ofrMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

function abrirConfig(ctx) {
    const $ = ctx.$;
    $("ofcEndpoint").value = ctx.config.endpoint || "";
    $("ofcModelos").value = ctx.config.modelos.map(lineaModelo).join("\n");
    ctx.modelosUI?.pintarAhorro(ctx.config.ahorro);
    ctx.setMsg($("ofcMsg"), "");
    $("oficinaConfigDialog").showModal();
}

async function guardarConfigUI(ctx) {
    const $ = ctx.$;
    const endpoint = $("ofcEndpoint").value.trim();
    if (endpoint && !/^(https:\/\/|\/)/.test(endpoint)) { ctx.setMsg($("ofcMsg"), "Usa una ruta del sitio (/api/oficina) o una URL https://", "error"); return; }
    const modelos = $("ofcModelos").value.split("\n").map(l => l.split("|").map(x => x.trim()))
        .filter(p => p[0] && p[0].includes(":"))
        .map(leerLinea);
    if (!modelos.length) { ctx.setMsg($("ofcMsg"), "Agrega al menos un modelo con el formato proveedor:modelo | nombre | límite diario.", "error"); return; }
    try {
        await guardarConfig(ctx, { ...ctx.config, endpoint: endpoint || ENDPOINT_BASE, modelos, ahorro: ctx.modelosUI?.leerAhorro() || ctx.config.ahorro });
        $("oficinaConfigDialog").close();
        ctx.enrutadorListo = comprobarEnrutador(ctx);
    } catch (err) { ctx.setMsg($("ofcMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

/** Pone el catálogo recomendado y la cadena recomendada en los agentes del equipo base. */
async function aplicarRecomendados(ctx) {
    const $ = ctx.$;
    $("ofcModelos").value = MODELOS_BASE.map(lineaModelo).join("\n");
    try {
        await guardarConfig(ctx, { ...ctx.config, endpoint: $("ofcEndpoint").value.trim() || ENDPOINT_BASE, modelos: MODELOS_BASE });
        const cambiados = [];
        for (const a of ctx.agentes) if (CADENAS[a.id]) { await guardarAgente(ctx, a.id, { modelos: CADENAS[a.id] }); cambiados.push(a.nombre); }
        ctx.setMsg($("ofcMsg"), "Listo: catálogo recomendado" + (cambiados.length ? " y modelos de " + cambiados.join(", ") : "") + ".", "success");
    } catch (err) { ctx.setMsg($("ofcMsg"), "No se pudo aplicar: " + (err.code || err.message), "error"); }
}

async function probarEnrutador(ctx) {
    const $ = ctx.$;
    const url = $("ofcEndpoint").value.trim() || ENDPOINT_BASE;
    ctx.setMsg($("ofcMsg"), "Probando…");
    try {
        const d = await salud(ctx, url);
        const p = (d.proveedores || []);
        ctx.setMsg($("ofcMsg"), p.length ? "Conectado. Proveedores con clave: " + p.join(", ") : "Conectado, pero aún no hay claves cargadas en Cloudflare.", p.length ? "success" : "error");
    } catch (err) { ctx.setMsg($("ofcMsg"), "No responde: " + err.message, "error"); }
}

/* ============================================
   UI GENERAL
   ============================================ */
function wireUI(ctx) {
    const $ = ctx.$;
    $("ofCerrarChat").addEventListener("click", () => cerrarChat(ctx));
    // El mensaje es una caja de varias líneas (antes una sola línea de 2 000 caracteres): Enter envía, Mayús + Enter baja de línea
    // y la caja crece hasta ~6 líneas, para poder dar instrucciones largas por partes.
    const caja = $("ofInput");
    const crecer = () => { caja.style.height = "auto"; caja.style.height = Math.min(caja.scrollHeight, 160) + "px"; };
    caja.addEventListener("input", crecer);
    caja.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("ofForm").requestSubmit(); }
    });
    $("ofForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const t = caja.value; caja.value = ""; crecer();
        if (!t.trim()) return;
        enviarMensaje(ctx, t);
    });
    $("ofEquipoForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const t = $("ofObjetivo").value; $("ofObjetivo").value = "";
        const area = $("ofAreasTarea")?.value || "";
        asignarAlEquipo(ctx, t, area ? { areas: [area] } : {});
    });
    $("oficinaSeedBtn").addEventListener("click", () => crearEquipoBase(ctx));
    iniciarMenuConfig(ctx);
    $("oficinaNuevoBtn").addEventListener("click", () => abrirEditor(ctx, null));
    $("oficinaConfigBtn").addEventListener("click", () => abrirConfig(ctx));
    $("oficinaHorarioBtn").addEventListener("click", () => abrirHorario(ctx));
    $("oficinaHorarioBtn").hidden = !ctx.canEdit;
    $("oficinaFlujoBtn").addEventListener("click", () => abrirFlujo(ctx));
    $("oficinaFlujoBtn").hidden = !ctx.canEdit;
    $("offForm").addEventListener("submit", (e) => { e.preventDefault(); guardarFlujo(ctx); });
    $("offAgregar").addEventListener("click", () => { if ($("offAgente").value) { ctx.flujoEdit.push({ agente: $("offAgente").value }); pintarFlujo(ctx); } });
    $("offFabrica").addEventListener("click", () => { ctx.flujoEdit = BASE_FLUJO.map(etapa => ({ etapa })); pintarFlujo(ctx); });
    $("offCerrar").addEventListener("click", () => $("oficinaFlujoDialog").close());
    $("offCancelar").addEventListener("click", () => $("oficinaFlujoDialog").close());
    $("oficinaReglasBtn").addEventListener("click", () => abrirReglas(ctx));
    $("oficinaReglasBtn").hidden = !ctx.canEdit;
    $("ofrForm").addEventListener("submit", (e) => { e.preventDefault(); guardarReglas(ctx); });
    $("ofrFabrica").addEventListener("click", () => { if (confirm("¿Volver a las reglas de fábrica? Se pierde lo que editaste.")) guardarReglas(ctx, true); });
    $("ofrCerrar").addEventListener("click", () => $("oficinaReglasDialog").close());
    $("ofrCancelar").addEventListener("click", () => $("oficinaReglasDialog").close());
    $("ofhForm").addEventListener("submit", (e) => { e.preventDefault(); guardarHorario(ctx); });
    $("ofhCerrar").addEventListener("click", () => $("oficinaHorarioDialog").close());
    $("ofhCancelar").addEventListener("click", () => $("oficinaHorarioDialog").close());
    $("oficinaNuevoBtn").hidden = !ctx.canEdit;
    $("oficinaConfigBtn").hidden = !ctx.canEdit;
    $("ofEditarBtn").addEventListener("click", () => ctx.grupoActual ? ctx.grupos.editarActual() : abrirEditor(ctx, ctx.seleccionado));
    $("oficinaAreasBtn").addEventListener("click", () => abrirAreas(ctx));
    $("oficinaAreasBtn").hidden = !ctx.canEdit;
    $("ofarForm").addEventListener("submit", (e) => { e.preventDefault(); guardarAreas(ctx); });
    $("ofarAgregar").addEventListener("click", () => { ctx.areasEdit.push({ id: "", nombre: "", lider: "", color: "#a78bfa" }); pintarAreas(ctx); });
    $("ofarCerrar").addEventListener("click", () => $("oficinaAreasDialog").close());
    $("ofarCancelar").addEventListener("click", () => $("oficinaAreasDialog").close());
    iniciarRepos(ctx, (config) => guardarConfig(ctx, config));
    iniciarPosicion(ctx, (config) => guardarConfig(ctx, config), async () => (await getDoc(doc(ctx.db, "Oficina", "posicion"))).data() || {});

    const dlgA = $("oficinaAgenteDialog");
    $("ofaForm").addEventListener("submit", (e) => { e.preventDefault(); guardarEditor(ctx); });
    $("ofaCerrar").addEventListener("click", () => dlgA.close());
    $("ofaCancelar").addEventListener("click", () => dlgA.close());
    $("ofaBorrar").addEventListener("click", () => borrarAgente(ctx));
    $("ofaModelos").addEventListener("click", (e) => {
        const b = e.target.closest("[data-mover]");
        if (!b) return;
        const li = b.closest("li");
        if (b.dataset.mover === "-1" && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
        if (b.dataset.mover === "1" && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
    });

    const dlgC = $("oficinaConfigDialog");
    $("ofcForm").addEventListener("submit", (e) => { e.preventDefault(); guardarConfigUI(ctx); });
    $("ofcCerrar").addEventListener("click", () => dlgC.close());
    $("ofcCancelar").addEventListener("click", () => dlgC.close());
    $("ofcProbar").addEventListener("click", () => probarEnrutador(ctx));
    $("ofcRecomendados").addEventListener("click", () => aplicarRecomendados(ctx));
    ctx.modelosUI = iniciarModelos(ctx, { guardarAgente, proveedoresConClave: async () => (await salud(ctx, $("ofcEndpoint").value.trim() || ENDPOINT_BASE)).proveedores || [],
        estadoModelos: () => salud(ctx, $("ofcEndpoint").value.trim() || ENDPOINT_BASE, "/modelos/estado"),
        guardarReparto: (reparto, modelos) => guardarConfig(ctx, { ...ctx.config, reparto, modelos }) });
}

function refrescar(ctx) {
    // Una sala de vidrio por área: cada agente se sienta en la de su área
    ctx.escena.sincronizar(ctx.agentes.map(a => ({ ...a, _area: areaDe(ctx, a) })), areas(ctx));
    pintarLista(ctx);
    ctx.grupos?.pintar();
    const sel = ctx.$("ofAreasTarea");
    if (sel) {
        const antes = sel.value;
        sel.innerHTML = `<option value="">Todas las áreas</option>` + areas(ctx).filter(ar => miembrosArea(ctx, ar.id).length).map(ar => `<option value="${ar.id}"></option>`).join("");
        [...sel.options].slice(1).forEach(o => { o.textContent = "Solo " + nombreArea(ctx, o.value); });
        sel.value = [...sel.options].some(o => o.value === antes) ? antes : "";
    }
    const cuenta = (e) => ctx.agentes.filter(a => (a.estado || "libre") === e).length;
    ctx.$("ofStatTotal").textContent = ctx.agentes.length;
    ctx.$("ofStatTrabajando").textContent = cuenta("trabajando");
    ctx.$("ofStatEsperando").textContent = cuenta("esperando");
    ctx.$("ofStatError").textContent = cuenta("error");
    ctx.$("ofStatErrorChip").hidden = cuenta("error") === 0;
    if (ctx.seleccionado) {
        const a = ctx.agentes.find(x => x.id === ctx.seleccionado);
        if (!a) cerrarChat(ctx); else pintarEstado(ctx.$("ofChatEstado"), a.estado);
    }
    // El worker marca «Escribiendo…» mientras contesta: se refleja en el chat abierto.
    if (ctx.seleccionado || ctx.grupoActual) ctx.repintarChat?.();
}

function pintarEstado(el, estado) {
    const est = ESTADOS[estado] || ESTADOS.libre;
    el.className = "of-pill of-pill-" + (estado || "libre");
    el.textContent = est.label;
}

function pintarLista(ctx) {
    const ul = ctx.$("ofLista");
    ul.innerHTML = "";
    const porArea = areas(ctx).map(ar => [ar, ctx.agentes.filter(a => areaDe(ctx, a) === ar.id)]).filter(([, ms]) => ms.length);
    porArea.forEach(([ar, ms]) => {
        const h = document.createElement("li"); h.className = "of-lista-seccion";
        h.style.setProperty("--c", ar.color || "#94A3B8");
        const lider = liderArea(ctx, ar.id);
        h.textContent = `${ar.nombre}${lider ? " · líder " + lider.nombre : ""}`;
        ul.appendChild(h);
        ms.forEach(a => pintarAgenteLista(ctx, ul, a));
    });
}

function pintarAgenteLista(ctx, ul, a) {
    {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "of-agente of-agente-" + (a.estado || "libre");
        btn.style.setProperty("--c", a.color || "#FACC15");
        const av = document.createElement("canvas"); av.width = av.height = 48; av.className = "of-avatar";
        dibujarRetrato(av, a);
        const txt = document.createElement("span"); txt.className = "of-agente-txt";
        const b = document.createElement("b"); b.textContent = a.nombre + (a.esJefe ? " ★" : "");
        const rol = document.createElement("small"); rol.textContent = a.rol;
        if (a.desempeno?.texto) {
            const hv = document.createElement("span"); hv.className = "of-hoja";
            hv.textContent = " · " + a.desempeno.texto;
            hv.title = "Hoja de vida del agente: lo que le salió bien a la primera según su trabajo (cambios de código, revisiones de QA, piezas aprobadas o respuestas sin corrección)";
            rol.appendChild(hv);
        }
        const nota = document.createElement("i"); nota.textContent = a.burbuja || "Sin novedades";
        txt.append(b, rol, nota);
        const est = document.createElement("span");
        pintarEstado(est, a.estado);
        btn.append(av, txt, est);
        btn.addEventListener("click", () => abrirAgente(ctx, a.id));
        li.appendChild(btn);
        ul.appendChild(li);
    }
}

function nombreModelo(ctx, id) {
    return ctx.config.modelos.find(m => m.id === id)?.nombre || id;
}
const recortar = (t, n) => (t || "").replace(/\s+/g, " ").trim().slice(0, n) + ((t || "").length > n ? "…" : "");
const slug = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agente";
