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
import { iniciarBandeja, resumenBandeja, api, lineasCambios, pasaFiltroTarea } from "./admin-oficina-bandeja.js";
import { iniciarGrupos } from "./admin-oficina-grupos.js";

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
    seo: [G, OSS120, NEMO]
};

// Áreas de fábrica. El dueño las edita en «Áreas» (Oficina/config.areas): nombre, líder y color.
const AREAS_BASE = [
    { id: "contenido", nombre: "Contenido", lider: "jefe", color: "#FACC15" },
    { id: "it", nombre: "IT", lider: "desarrollador", color: "#60a5fa" }
];
const AGENTE_SEO = { id: "seo", nombre: "Sara", rol: "Especialista SEO", area: "it", color: "#22d3ee", piel: 3, modelos: CADENAS.seo,
    cuando: "posicionamiento en Google de la página de JDT: títulos, descripciones, textos, páginas de servicios, sitemap",
    prompt: "Eres la especialista SEO del área de IT de JDT TECHNOLOGICS. Tu meta es que la página aparezca lo más arriba posible en Google cuando un negocio de Bogotá o Colombia busca software a medida, desarrollo web, apps móviles o automatizaciones. Hablas claro y sin tecnicismos innecesarios, y propones mejoras concretas." };

// Se suma al prompt de cada agente en el chat y en las tareas de equipo: evita que prometan acciones que no pueden hacer.
const REGLAS_OFICINA = `REGLAS DE LA OFICINA (obligatorias):
- Solo puedes responder con texto en este chat. NO puedes subir, guardar, enviar ni publicar nada: no tienes acceso a Google Drive, correo, WhatsApp, Instagram, GitHub, Figma ni a ningún archivo o sistema.
- Nunca digas que subiste, guardaste, enviaste, programaste o publicaste algo. Si te piden eso, explica que no puedes y entrega el texto listo para que el dueño lo use.
- Los Reels y banners de JDT los arma el equipo en la Bandeja de aprobación; cuando el dueño aprueba, GitHub Actions genera el video y lo sube al repositorio jdt-contenido. Google Drive ya no se usa.
- La oficina tiene áreas (aparecen en «ESTADO REAL DE LA OFICINA»): cada área tiene un líder. El área de IT tiene acceso a código: el desarrollador (scripts de jdt-contenido) y la especialista SEO (solo el SEO de la página de JDT). Si te piden algo de otra área, dilo y sugiere escribirle a esa área.
- Los cambios al código de los scripts (jdt-contenido) los hace el agente desarrollador: el dueño se los pide en el chat del desarrollador (queda como tarea del equipo) o salen solos cuando el dueño rechaza una propuesta o falla un script (se ven dentro de esa propuesta). Se prueban en una rama aparte y solo llegan a main si el dueño los aprueba. Si no eres el desarrollador y te piden un cambio de código, sugiere pedírselo a él en su chat.
- No inventes cifras, clientes, casos ni enlaces.
- Si te preguntan cómo va el trabajo, qué hizo el equipo o en qué está alguien, responde SOLO con lo que dice «ESTADO REAL DE LA OFICINA». Lo que no aparezca ahí no pasó o no lo sabes: dilo así. Nunca inventes proyectos, desarrollos, clientes, reuniones ni avances.`;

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
    ctx.grupos = iniciarGrupos(ctx, {
        areas: () => areas(ctx), areaDe: (a) => areaDe(ctx, a), nombreArea: (id) => nombreArea(ctx, id),
        miembrosArea: (id) => miembrosArea(ctx, id), liderArea: (id) => liderArea(ctx, id),
        colorArea: (id) => areas(ctx).find(x => x.id === id)?.color, esTecnico: (a) => esDesarrollador(a) || esSeo(a),
        llamarModelo: (a, m, o) => llamarModelo(ctx, a, m, o), responder: (a, m) => responder(ctx, a, m),
        ponerEstado: (id, e, b) => ponerEstado(ctx, id, e, b), recargarTareas: () => cargarTareas(ctx),
        pintarMensaje: (lista, de, texto, modelo, agente, nombre) => pintarMensaje(ctx, lista, de, texto, modelo, agente, nombre),
        pintarEscribiendo
    });

    return {
        reload: () => { ctx.escena.ajustar(); cargarTareas(ctx); },
        detener: () => { ctx.unsubAgentes?.(); ctx.unsubChat?.(); ctx.bandeja?.detener(); ctx.grupos?.detener(); ctx.escena.detener(); }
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
            ctx.config = { endpoint: d.endpoint || ENDPOINT_BASE, modelos: d.modelos?.length ? d.modelos : MODELOS_BASE, produccion: d.produccion || {}, reglas: d.reglas || {}, flujo: d.flujo || null, areas: Array.isArray(d.areas) && d.areas.length ? d.areas : null, seoCreado: !!d.seoCreado };
        }
    } catch (err) {
        console.warn("[oficina] config:", err.code || err.message);
    }
    pintarResumenHorario(ctx);
    await comprobarEnrutador(ctx);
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
        refrescar(ctx);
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
            mensajes, json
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

async function salud(ctx, endpoint) {
    const token = await ctx.currentUser.getIdToken();
    const r = await ctx.withTimeout(fetch(endpoint.replace(/\/$/, "") + "/salud", { headers: { Authorization: "Bearer " + token } }));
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
        if (ctx.escribiendo === id) pintarEscribiendo(lista, a);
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

async function enviarMensaje(ctx, texto) {
    if (ctx.grupoActual) return ctx.grupos.enviar(texto);
    const a = ctx.agentes.find(x => x.id === ctx.seleccionado);
    if (!a || !texto.trim() || ctx.escribiendo) return;
    const guardar = async (m) => {
        if (ctx.local) { ctx.historial.push(m); ctx.repintarChat?.(); return; }
        try { await addDoc(collection(ctx.db, COL_AGENTES, a.id, "mensajes"), { ...m, creadoEn: serverTimestamp() }); }
        catch (err) { console.warn("[oficina] mensaje:", err.code || err.message); }
    };
    const previos = [...(ctx.historial || [])];
    ctx.escribiendo = a.id;
    await guardar({ de: "usuario", texto, autor: ctx.currentUser?.email || "" });
    ctx.repintarChat?.();
    const mensajes = [...previos, { de: "usuario", texto }].slice(-12)
        .map(m => ({ role: m.de === "usuario" ? "user" : "assistant", content: m.texto }));
    ctx.$("ofEnviar").disabled = true;
    await ponerEstado(ctx, a.id, "trabajando", "Pensando…");
    try {
        const r = await responder(ctx, a, mensajes);
        ctx.escribiendo = null;
        await guardar({ de: "agente", texto: r.texto, modelo: r.modelo || "" });
        if (!r.tarea) await ponerEstado(ctx, a.id, "libre", recortar(r.texto, 40));
    } catch (err) {
        ctx.escribiendo = null;
        ctx.repintarChat?.();
        pintarMensaje(ctx, ctx.$("ofMensajes"), "sistema", "Error: " + err.message);
        await ponerEstado(ctx, a.id, "error", "No pude responder");
    } finally {
        ctx.escribiendo = null;
        ctx.$("ofEnviar").disabled = false;
    }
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

// Reglas extra del desarrollador (editables en «Reglas»). El formato JSON de abajo es fijo: el código depende de él.
const REGLAS_DESARROLLADOR = `EXCEPCIÓN PARA TI (DESARROLLADOR), por encima de las reglas de la oficina:
- Tú SÍ ves el código y los errores: con cada mensaje del dueño te llega un bloque «MATERIAL DE TRABAJO» con los errores reales que guardó la oficina (trazas completas de los scripts) y el contenido de los scripts de jdt-contenido (rama main) que se nombran en la conversación o en esos errores. Úsalo para explicar qué pasó y qué hay que cambiar. Nunca digas que no tienes acceso a GitHub o al repositorio.
- Si te falta un archivo, pide su nombre (lista en el material). Lo que no ves son los logs completos de GitHub Actions: solo los errores que guardó la oficina.
- Tus tareas (las que creas aquí) sí leen los archivos que necesiten de main, escriben el cambio y lo prueban en GitHub en una rama aparte.`;

const FORMATO_DESARROLLADOR = `TU CHAT CREA TAREAS:
- MUESTRA (no toca código): si el dueño quiere oír, ver, probar o previsualizar cómo suena la voz o cómo queda el Reel o el banner ("genera una prueba", "quiero escuchar el audio", "muéstrame cómo queda"), pide una muestra: "generar_muestra": true. GitHub renderiza el audio, el Reel y el banner con el código actual y le aparecen en «Tareas del equipo». Eso NO es escribir una prueba de Python: nunca crees un archivo tests/ para esto.
  En "voz" pon "elevenlabs" solo si pide esa voz explícitamente; si no, "local" (la de respaldo, no gasta créditos).
- CAMBIO DE CÓDIGO: si en su último mensaje te pide un cambio concreto a los scripts de jdt-contenido (arreglar algo, agregar un icono, estilo, plantilla, escena, validación, etc.), crea la tarea: "crear_tarea": true y en "pedido" escribe la instrucción completa y autocontenida (con los detalles que dio antes en este chat), como se la dirías a otro programador. Si el cambio toca voz, Reel o banner, la tarea ya trae su propia muestra con el código nuevo: no hace falta pedirla aparte.
- Si solo pregunta, conversa, o no está claro qué quiere, "crear_tarea": false, "generar_muestra": false y pregunta lo que falte.
- Nunca digas que ya cambiaste el código ni que ya está la muestra: GitHub la genera en unos minutos; los cambios se prueban en una rama aparte y el dueño los aprueba en «Tareas del equipo».
Devuelve SOLO JSON: {"respuesta": "lo que le contestas al dueño, corto", "crear_tarea": true|false, "pedido": "instrucción para la tarea o vacío", "generar_muestra": true|false, "voz": "local"|"elevenlabs"}`;

// Scripts de jdt-contenido que el desarrollador puede leer y tocar (igual que ARCHIVOS en cloudflare/desarrollo.js).
const SCRIPTS = ["render_video.py", "render_banner_html.py", "render_banner.py", "estilos.py", "iconos.py", "caption.py", "sincronia.py", "oficina_render.py", "voz_local.py", "calidad.py", "mezcla.py", "musica.py"];
const RAW_CONTENIDO = "https://raw.githubusercontent.com/Douglis2005-dev/jdt-contenido/main/";
const MAX_MATERIAL = 21000;   // el worker corta cada mensaje en 24 000 caracteres

/** Errores reales guardados en la bandeja (propuestas y cambios), con la traza completa. */
function erroresRecientes(ctx) {
    const props = (ctx.propuestas || []).filter(p => /error|descartada/.test(p.estado || "") && (p.error || p.errores?.length)).slice(0, 3)
        .map(p => ({ titulo: `Propuesta «${p.tema?.titulo || p.id}» (${p.estado})`, texto: String(p.error || p.errores.join("\n")) }));
    const cambios = (ctx.cambios || []).filter(c => c.estado === "cambio_error" && c.error).slice(0, 2)
        .map(c => ({ titulo: `Tarea de código «${String(c.pedido || "").slice(0, 60)}»`, texto: String(c.error) }));
    return [...props, ...cambios];
}

/** Arma el material: errores + scripts nombrados en la charla (o en las trazas si pide "el archivo"). */
async function materialDesarrollador(ctx, mensajes) {
    const errores = erroresRecientes(ctx);
    const charla = mensajes.slice(-6).map(m => m.content).join("\n");
    const nombrados = SCRIPTS.filter(f => charla.includes(f));
    const lineas = {};   // archivo -> líneas citadas en las trazas
    for (const e of errores) for (const m of e.texto.matchAll(/([\w-]+\.py)", line (\d+)/g)) (lineas[m[1]] ||= new Set()).add(+m[2]);
    let archivos = nombrados;
    if (!archivos.length && /archiv|c[oó]digo|script|log|traza|error/i.test(mensajes[mensajes.length - 1]?.content || ""))
        archivos = Object.keys(lineas).filter(f => SCRIPTS.includes(f));
    archivos = archivos.slice(0, 3);

    const partes = ["MATERIAL DE TRABAJO (datos reales, no los inventes):",
        `Scripts que puedes leer: ${SCRIPTS.join(", ")} y tests/test_*.py.`];
    partes.push(errores.length ? "Errores recientes guardados por la oficina:" : "No hay errores recientes guardados en la oficina.");
    errores.forEach(e => partes.push(`--- ${e.titulo} ---\n${e.texto.slice(-2500)}`));
    let usado = partes.join("\n").length;
    for (const f of archivos) {
        const resto = Math.floor((MAX_MATERIAL - usado) / Math.max(1, archivos.length - archivos.indexOf(f)));
        if (resto < 1500) break;
        let txt = await fetch(RAW_CONTENIDO + f).then(r => r.ok ? r.text() : "").catch(() => "");
        if (!txt) { partes.push(`(No pude leer ${f} de main.)`); continue; }
        const todas = txt.split("\n");
        let cuerpo;
        if (txt.length <= resto) cuerpo = todas.map((l, i) => `${i + 1}: ${l}`).join("\n");
        else if (lineas[f]?.size) {   // archivo grande: solo alrededor de las líneas que citan las trazas
            const marcas = new Set();
            lineas[f].forEach(n => { for (let i = Math.max(1, n - 30); i <= Math.min(todas.length, n + 30); i++) marcas.add(i); });
            cuerpo = [...marcas].sort((x, y) => x - y).map(i => `${i}: ${todas[i - 1]}`).join("\n").slice(0, resto);
            cuerpo = `(archivo de ${todas.length} líneas; solo los trozos que citan los errores)\n` + cuerpo;
        } else cuerpo = `(archivo de ${todas.length} líneas; recortado)\n` + todas.map((l, i) => `${i + 1}: ${l}`).join("\n").slice(0, resto);
        partes.push(`===== ${f} (main) =====\n${cuerpo}`);
        usado = partes.join("\n").length;
    }
    return { texto: partes.join("\n").slice(0, MAX_MATERIAL), errores };
}

async function responderDesarrollador(ctx, a, mensajes) {
    const material = await materialDesarrollador(ctx, mensajes);
    const conMaterial = mensajes.map((m, i) => i === mensajes.length - 1 ? { ...m, content: `${material.texto}\n\nMENSAJE DEL DUEÑO:\n${m.content}` } : m);
    const r = await llamarModelo(ctx, a, conMaterial, { json: true, extra: `${reglas(ctx).desarrollador}\n\n${FORMATO_DESARROLLADOR}` });
    let d;
    try { d = JSON.parse(String(r.texto).replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return r; }
    let texto = String(d.respuesta || "").trim() || "Listo.";
    let tarea = false;
    if (d.generar_muestra && !d.crear_tarea && !ctx.local) {
        try {
            const ultimo = String(mensajes[mensajes.length - 1]?.content || "").slice(0, 600);
            await api(ctx, "/cambios", { tipo: "muestra", pedido: ultimo, voz: d.voz === "elevenlabs" ? "elevenlabs" : "local" });
            texto += `\n\n🎧 Pedí la muestra (${d.voz === "elevenlabs" ? "ElevenLabs" : "voz local"}). En unos minutos la escuchas en «Tareas del equipo».`;
            tarea = true;
        } catch (err) { texto += `\n\n(No pude pedir la muestra: ${err.message})`; }
    }
    if (d.crear_tarea && String(d.pedido || "").trim() && !ctx.local) {
        try {
            const contexto = material.errores.map(e => `${e.titulo}:\n${e.texto.slice(-1200)}`).join("\n\n").slice(0, 3800);
            const c = await api(ctx, "/cambios", { pedido: d.pedido, origen: "chat", contexto });
            if (c.omitido) texto += `\n\n(No pude crear la tarea: ${c.omitido})`;
            else { texto += "\n\n📋 Quedó como tarea en «Tareas del equipo». Ahí ves cómo avanza y la apruebas o rechazas."; tarea = true; }
        } catch (err) { texto += `\n\n(No pude crear la tarea: ${err.message})`; }
    }
    return { ...r, texto, tarea };
}

/* ---------- Chat de la especialista SEO: ve la página publicada y lo que pidas queda como tarea ---------- */
const REGLAS_SEO = `EXCEPCIÓN PARA TI (ESPECIALISTA SEO DEL ÁREA DE IT), por encima de las reglas de la oficina:
- Sí puedes leer la página publicada de JDT: arriba de cada mensaje te llega «MATERIAL SEO» con el title, la description, los encabezados, el canonical, los bloques JSON-LD (y su tipo) y el estado de las imágenes de cada página. Úsalo; no inventes lo que no está ahí.
- Antes de proponer algo, compruébalo contra el MATERIAL SEO, página por página: no propongas agregar lo que ya está (si dice «YA tiene», no lo pidas otra vez) y cita el dato real en el que te basas. Si algo no aparece en el material, di que no lo puedes ver en vez de suponerlo.
- Sí puedes cambiar la página, pero SOLO para SEO (títulos, descripciones, textos, encabezados, enlaces internos, alt, JSON-LD, sitemap, robots y páginas de servicios nuevas): creas una tarea, se prueba en una rama aparte (GitHub arma la página y la audita) y llega a main solo si el dueño la aprueba.
- Nada de diseño, scripts, formularios, el admin ni la oficina: eso no es tu área. Tampoco puedes tocar jdt-contenido (eso es del desarrollador).
- Nadie puede garantizar el primer lugar en Google: no lo prometas. Explica qué mejora las probabilidades y por qué.`;
const FORMATO_SEO = `TU CHAT CREA TAREAS DE SEO:
- Si el dueño te pide un cambio concreto en la página (o te pide mejorar el SEO y ya está claro qué hacer), crea la tarea: "crear_tarea": true y en "pedido" escribe la instrucción completa y autocontenida: qué página o archivo, qué texto cambia y por qué (palabras clave, intención de búsqueda).
- Si solo pregunta o pide un diagnóstico, responde con lo que ves en el MATERIAL SEO y propone los 3 cambios con más impacto; "crear_tarea": false.
- Nunca digas que ya cambiaste la página: la tarea se prueba y el dueño la aprueba en «Tareas del equipo».
Devuelve SOLO JSON: {"respuesta": "lo que le contestas al dueño, corto", "crear_tarea": true|false, "pedido": "instrucción para la tarea o vacío"}`;

/** Lo que Google ve hoy en cada página pública (misma web: sin CORS ni proxies). */
async function materialSeo() {
    const leerPagina = async (url) => {
        const html = await fetch(url, { cache: "no-store" }).then(r => r.ok ? r.text() : "").catch(() => "");
        if (!html) return `- ${url}: no se pudo leer.`;
        const d = new DOMParser().parseFromString(html, "text/html");
        const meta = (n) => d.querySelector(`meta[name="${n}"]`)?.content || d.querySelector(`meta[property="${n}"]`)?.content || "";
        const hs = (t) => [...d.querySelectorAll(t)].map(h => h.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
        // Datos sin ambigüedad: el modelo leía «sin alt: 0» como «0 alt». Se dice qué hay y qué falta.
        const imgs = [...d.querySelectorAll("img")];
        const sinAlt = imgs.filter(i => !i.hasAttribute("alt") || !i.getAttribute("alt").trim()).length;
        const textoImgs = !imgs.length ? "no tiene imágenes <img>" : sinAlt ? `${sinAlt} de ${imgs.length} imágenes NO tienen alt` : `las ${imgs.length} imágenes YA tienen alt (no hay que agregarlo)`;
        const ld = [...d.querySelectorAll('script[type="application/ld+json"]')].map(sc => {
            try {
                const j = JSON.parse(sc.textContent);
                const items = Array.isArray(j) ? j : (j["@graph"] || [j]);
                return items.map(x => x["@type"] ? x["@type"] : `MAL FORMADO (sin "@type"${!j["@context"] ? ' ni "@context"' : ""}: Google lo ignora)`).join(", ");
            } catch { return "JSON inválido (Google lo ignora)"; }
        });
        const textoLd = ld.length ? `YA tiene JSON-LD: ${ld.join(" | ")}` : "NO tiene JSON-LD";
        const texto = d.body?.textContent || "";
        return [`- ${url}`, `  title (${d.title.length}): ${d.title}`, `  description (${meta("description").length}): ${meta("description")}`,
            `  h1: ${hs("h1").join(" | ") || "(ninguno)"}`, `  h2: ${hs("h2").slice(0, 10).join(" | ")}`,
            `  canonical: ${d.querySelector('link[rel="canonical"]')?.href || "(no tiene)"} · og:title: ${meta("og:title") ? "sí" : "no"}`,
            `  ${textoLd}`, `  ${textoImgs}`,
            `  menciona Bogotá: ${/bogot[aá]/i.test(texto + d.title + meta("description")) ? "sí" : "no"} · Colombia: ${/colombia/i.test(texto) ? "sí" : "no"}`].join("\n");
    };
    const sitemap = await fetch("/sitemap.xml", { cache: "no-store" }).then(r => r.ok ? r.text() : "").catch(() => "");
    const urls = [...new Set(["/", ...[...sitemap.matchAll(/<loc>[^<]*?(\/[^<]*)<\/loc>/g)].map(m => new URL(m[1], location.origin).pathname)])].slice(0, 12);
    const paginas = await Promise.all(urls.map(u => leerPagina(u)));
    const robots = await fetch("/robots.txt", { cache: "no-store" }).then(r => r.ok ? r.text() : "").catch(() => "");
    return ["MATERIAL SEO (la página publicada ahora mismo, datos reales):", ...paginas,
        `robots.txt: ${robots.replace(/\s+/g, " ").trim().slice(0, 300) || "(no se pudo leer)"}`,
        `Sitemap: ${urls.length} URL.`].join("\n").slice(0, MAX_MATERIAL);
}

async function responderSeo(ctx, a, mensajes) {
    const material = await materialSeo();
    const conMaterial = mensajes.map((m, i) => i === mensajes.length - 1 ? { ...m, content: `${material}\n\nMENSAJE DEL DUEÑO:\n${m.content}` } : m);
    const r = await llamarModelo(ctx, a, conMaterial, { json: true, extra: `${REGLAS_SEO}\n\n${FORMATO_SEO}` });
    let d;
    try { d = JSON.parse(String(r.texto).replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return r; }
    let texto = String(d.respuesta || "").trim() || "Listo.";
    let tarea = false;
    if (d.crear_tarea && String(d.pedido || "").trim() && !ctx.local) {
        try {
            const c = await api(ctx, "/cambios", { pedido: d.pedido, origen: "chat", destino: "web" });
            if (c.omitido) texto += `\n\n(No pude crear la tarea: ${c.omitido})`;
            else { texto += "\n\n📋 Quedó como tarea de SEO en «Tareas del equipo». GitHub arma la página con el cambio y la audita; tú la apruebas o rechazas."; tarea = true; }
        } catch (err) { texto += `\n\n(No pude crear la tarea: ${err.message})`; }
    }
    return { ...r, texto, tarea };
}

/** Quien tiene herramientas reales responde con ellas; los demás, con su modelo. */
function responder(ctx, a, mensajes, extra = "") {
    if (esDesarrollador(a)) return responderDesarrollador(ctx, a, mensajes);
    if (esSeo(a)) return responderSeo(ctx, a, mensajes);
    return llamarModelo(ctx, a, mensajes, extra ? { extra } : {});
}

/* ============================================
   TAREA DE EQUIPO (orquestación)
   ============================================ */
/**
 * Tarea de equipo: por defecto va a TODAS las áreas. El líder de cada área planea su parte con su gente
 * (lo marcado en «Puede asignar trabajo a»), cada agente hace su paso con lo que entregaron antes
 * (también los de la otra área) y el jefe general resume. `opciones.areas` limita a ciertas áreas
 * (una solicitud entre áreas que aprobaste va solo al área que la recibe).
 */
async function asignarAlEquipo(ctx, objetivo, opciones = {}) {
    if (ctx.ocupado || !objetivo.trim()) return;
    const elegidas = (opciones.areas?.length ? opciones.areas : areas(ctx).map(x => x.id)).filter(id => miembrosArea(ctx, id).length);
    const general = ctx.agentes.find(a => a.esJefe && a.activo !== false) || liderArea(ctx, elegidas[0]);
    const grupos = elegidas.map(id => {
        const lider = liderArea(ctx, id);
        const permitidos = lider?.puedeAsignar || [];
        // El jefe general solo coordina; los demás líderes también trabajan (p. ej. el desarrollador en IT).
        const equipo = miembrosArea(ctx, id).filter(a => !a.esJefe && (a.id === lider?.id || !permitidos.length || permitidos.includes(a.id)));
        return { id, lider, equipo };
    }).filter(g => g.lider && g.equipo.length);
    if (!general || !grupos.length) {
        ctx.setMsg(ctx.$("oficinaMsg"), "Cada área necesita un líder y al menos un agente que trabaje.", "error");
        return;
    }
    ctx.ocupado = true;
    ctx.$("ofAsignarBtn").disabled = true;
    const tarea = { objetivo, estado: "planeando", plan: [], areas: grupos.map(g => g.id), creadoPor: ctx.currentUser?.email || "", creadoEn: new Date(),
        ...(opciones.origen ? { origen: opciones.origen } : {}) };
    let ref = null;
    const persistir = async () => {
        if (ctx.local || !ctx.canEdit) return;
        try {
            const datos = { ...tarea, creadoEn: ref ? tarea.creadoEn : serverTimestamp(), actualizadoEn: serverTimestamp() };
            if (!ref) ref = await addDoc(collection(ctx.db, COL_TAREAS), datos);
            else await updateDoc(ref, { estado: tarea.estado, plan: tarea.plan, resumen: tarea.resumen || "", actualizadoEn: serverTimestamp() });
        } catch (err) { console.warn("[oficina] tarea:", err.code || err.message); }
    };
    pintarTareaActiva(ctx, tarea);
    try {
        // 1) Cada líder planea la parte de su área
        ctx.escena.reunion(true);
        const varias = grupos.length > 1;
        for (const g of grupos) {
            await ponerEstado(ctx, g.lider.id, "trabajando", "Planeando la parte de " + nombreArea(ctx, g.id) + "…");
            const lista = g.equipo.map(a => `- ${a.id}: ${a.nombre}, ${a.rol}${cuandoAsignar(a) ? ` (asígnale: ${cuandoAsignar(a)})` : ""}`).join("\n");
            const otras = grupos.filter(x => x !== g).map(x => `${nombreArea(ctx, x.id)} (${x.equipo.map(a => a.rol).join(", ")})`).join("; ");
            const max = Math.min(varias ? 3 : 5, g.equipo.length + (varias ? 1 : 2));
            const plan = await llamarModelo(ctx, g.lider, [{
                role: "user",
                content: `Objetivo del equipo: ${objetivo}\n\nEres líder del área ${nombreArea(ctx, g.id)}.${varias ? ` Esta tarea es para todas las áreas: las otras son ${otras}; ellas planean su parte. Planea SOLO lo que le toca a la tuya.` : ""}\n\nTu área:\n${lista}\n\nDevuelve SOLO JSON con la forma {"pasos":[{"agente":"id","tarea":"instrucción concreta"}]}, de 1 a ${max} pasos, en el orden en que deben hacerse. Usa solo los id de la lista.`
            }], { json: true });
            const pasos = leerPlan(plan.texto, g.equipo).slice(0, max);
            tarea.plan.push(...pasos.map(p => ({ ...p, area: g.id, estado: "pendiente", resultado: "" })));
            await ponerEstado(ctx, g.lider.id, "esperando", `Plan de ${pasos.length} paso${pasos.length === 1 ? "" : "s"}`);
        }
        tarea.estado = "en curso";
        ctx.escena.reunion(false);
        await persistir();
        pintarTareaActiva(ctx, tarea);

        // 2) Cada agente hace su parte, en orden, con el contexto de lo anterior (de todas las áreas)
        let contexto = "";
        for (const paso of tarea.plan) {
            const a = ctx.agentes.find(x => x.id === paso.agente);
            if (!a) { paso.estado = "omitido"; continue; }
            paso.estado = "trabajando";
            pintarTareaActiva(ctx, tarea);
            await ponerEstado(ctx, a.id, "trabajando", recortar(paso.tarea, 40));
            try {
                const pedido = `Objetivo del equipo: ${objetivo}\nTu tarea (área ${nombreArea(ctx, paso.area || areaDe(ctx, a))}): ${paso.tarea}` + (contexto ? `\n\nLo que ya entregaron tus compañeros:\n${contexto}` : "");
                // Desarrollador y SEO trabajan de verdad: si hay que cambiar algo, crean su tarea de código o de SEO.
                const r = (esDesarrollador(a) || esSeo(a))
                    ? await responder(ctx, a, [{ role: "user", content: `(Esto te lo asigna tu líder en una tarea de equipo, en nombre del dueño: trátalo como un pedido del dueño. Si hay que cambiar algo que te toca, crea la tarea.)\n${pedido}` }])
                    : await llamarModelo(ctx, a, [{ role: "user", content: pedido }]);
                paso.resultado = r.texto; paso.modelo = r.modelo || ""; paso.estado = "hecho";
                contexto += `\n[${a.nombre}, ${nombreArea(ctx, paso.area || areaDe(ctx, a))}] ${recortar(r.texto, 1200)}`;
                await ponerEstado(ctx, a.id, "libre", r.tarea ? (esSeo(a) ? "Tarea de SEO creada" : "Tarea de código creada") : "¡Listo!");
            } catch (err) {
                paso.estado = "error"; paso.resultado = err.message;
                await ponerEstado(ctx, a.id, "error", "Falló el modelo");
            }
            await persistir();
            pintarTareaActiva(ctx, tarea);
        }

        // 3) El jefe general resume
        await ponerEstado(ctx, general.id, "trabajando", "Armando el resumen…");
        const resumen = await llamarModelo(ctx, general, [{
            role: "user",
            content: `Objetivo: ${objetivo}\n\nEntregas del equipo${varias ? " (por área)" : ""}:${contexto}\n\nResume el resultado final para el dueño en máximo 8 líneas${varias ? ", separando lo de cada área," : ""} y di qué decisión le toca tomar.`
        }]);
        tarea.resumen = resumen.texto;
        tarea.estado = "terminada";
        // No hay nada que aprobar: el resumen queda en la tarea y el jefe vuelve a estar libre.
        await ponerEstado(ctx, general.id, "libre", "Tarea de equipo terminada");
        for (const g of grupos) if (g.lider.id !== general.id) await ponerEstado(ctx, g.lider.id, "libre", "Tarea de equipo terminada");
    } catch (err) {
        tarea.estado = "error";
        tarea.resumen = "No se pudo completar: " + err.message;
        await ponerEstado(ctx, general.id, "error", "La tarea falló");
    } finally {
        ctx.escena.reunion(false);
        await persistir();
        pintarTareaActiva(ctx, tarea);
        ctx.ocupado = false;
        ctx.$("ofAsignarBtn").disabled = false;
        if (!ctx.local && ctx.canEdit) { await cargarTareas(ctx); ctx.$("ofTareaActiva").hidden = true; }
    }
    return ref?.id || "";
}

function leerPlan(texto, equipo) {
    const ids = new Set(equipo.map(a => a.id));
    try {
        const json = JSON.parse((texto.match(/\{[\s\S]*\}/) || ["{}"])[0]);
        const pasos = (json.pasos || []).filter(p => ids.has(p.agente) && p.tarea).slice(0, 5);
        if (pasos.length) return pasos.map(p => ({ agente: p.agente, tarea: String(p.tarea) }));
    } catch { /* plan ilegible: se reparte a todos */ }
    return equipo.slice(0, 3).map(a => ({ agente: a.id, tarea: `Aporta desde tu rol (${a.rol}) al objetivo.` }));
}

function pintarTareaActiva(ctx, t) {
    const box = ctx.$("ofTareaActiva");
    box.hidden = false;
    ctx.$("ofTareasVacio").hidden = true;
    box.innerHTML = "";
    box.appendChild(nodoTarea(ctx, t, true));
}

async function cargarTareas(ctx) {
    const lista = ctx.$("ofTareas");
    if (!lista || ctx.local) return;
    try {
        const snap = await ctx.withTimeout(getDocs(query(collection(ctx.db, COL_TAREAS), orderBy("creadoEn", "desc"), limit(20))));
        ctx.tareas = snap.docs.map(d => ({ ...d.data(), id: d.id }));   // el chat las usa en estadoReal()
        pintarTareas(ctx);
    } catch (err) { console.warn("[oficina] tareas:", err.code || err.message); }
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
            if (ctx.ocupado) { ctx.setMsg(msg, "El equipo está en otra tarea; espera a que termine.", "error"); return; }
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
        const r = document.createElement("button"); r.type = "button"; r.className = "adm-btn adm-btn-ghost"; r.textContent = "Reintentar";
        r.addEventListener("click", (e) => {
            e.preventDefault();
            if (ctx.ocupado) { ctx.setMsg(msg, "El equipo está en otra tarea; espera a que termine.", "error"); return; }
            asignarAlEquipo(ctx, t.objetivo, t.areas?.length ? { areas: t.areas } : {});
        });
        pie.appendChild(r);
    }
    const b = document.createElement("button"); b.type = "button"; b.className = "adm-btn adm-btn-ghost of-peligro"; b.textContent = "Eliminar";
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
    est.className = "of-pill"; est.textContent = { por_aprobar: "por aprobar" }[t.estado] || t.estado;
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
        li.querySelector("span").textContent = nombreModelo(ctx, mid);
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
            area: $("ofaArea").value || areas(ctx)[0].id,
            puedeAsignar: [...$("ofaAsignables").querySelectorAll("input:checked")].map(i => i.value),
            ...leerVestuario(ctx), esJefe, modelos,
            activo: $("ofaActivo").checked,
            ...(ctx.editando ? {} : { estado: "libre", burbuja: "", orden: ctx.agentes.length })
        });
        $("oficinaAgenteDialog").close();
        if (ctx.seleccionado === id) abrirAgente(ctx, id);
    } catch (err) { ctx.setMsg($("ofaMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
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
        ctx.$("oficinaAgenteDialog").close();
        if (ctx.seleccionado === id) cerrarChat(ctx);
        refrescar(ctx);
    } catch (err) { ctx.setMsg(ctx.$("ofaMsg"), "No se pudo quitar: " + (err.code || err.message), "error"); }
}

/* ---------- Horario de producción ---------- */
const HORARIO_BASE = { activa: true, horas: [6, 9, 12, 15, 18, 21], dias: [0, 1, 2, 3, 4, 5, 6], maxPorDia: 6, maxPendientes: 6 };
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
    $("ofhResumen").textContent = textoHorario(h);
    ctx.setMsg($("ofhMsg"), "");
    $("oficinaHorarioDialog").showModal();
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
        maxPendientes: Math.max(1, Math.min(30, Number($("ofhMaxPend").value) || HORARIO_BASE.maxPendientes))
    };
}
async function guardarHorario(ctx) {
    const $ = ctx.$, produccion = leerHorario(ctx);
    if (produccion.activa && (!produccion.horas.length || !produccion.dias.length)) {
        ctx.setMsg($("ofhMsg"), "Marca al menos una hora y un día, o desactiva la producción automática.", "error"); return;
    }
    try {
        await guardarConfig(ctx, { ...ctx.config, produccion });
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
    $("ofcModelos").value = ctx.config.modelos.map(m => `${m.id} | ${m.nombre} | ${m.limiteDia || 0}`).join("\n");
    ctx.setMsg($("ofcMsg"), "");
    $("oficinaConfigDialog").showModal();
}

async function guardarConfigUI(ctx) {
    const $ = ctx.$;
    const endpoint = $("ofcEndpoint").value.trim();
    if (endpoint && !/^(https:\/\/|\/)/.test(endpoint)) { ctx.setMsg($("ofcMsg"), "Usa una ruta del sitio (/api/oficina) o una URL https://", "error"); return; }
    const modelos = $("ofcModelos").value.split("\n").map(l => l.split("|").map(x => x.trim()))
        .filter(p => p[0] && p[0].includes(":"))
        .map(([id, nombre, lim]) => ({ id, nombre: nombre || id, limiteDia: Math.max(0, parseInt(lim, 10) || 0) }));
    if (!modelos.length) { ctx.setMsg($("ofcMsg"), "Agrega al menos un modelo con el formato proveedor:modelo | nombre | límite diario.", "error"); return; }
    try {
        await guardarConfig(ctx, { ...ctx.config, endpoint: endpoint || ENDPOINT_BASE, modelos });
        $("oficinaConfigDialog").close();
        comprobarEnrutador(ctx);
    } catch (err) { ctx.setMsg($("ofcMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

/** Pone el catálogo recomendado y la cadena recomendada en los agentes del equipo base. */
async function aplicarRecomendados(ctx) {
    const $ = ctx.$;
    $("ofcModelos").value = MODELOS_BASE.map(m => `${m.id} | ${m.nombre} | ${m.limiteDia}`).join("\n");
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
    $("ofForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const t = $("ofInput").value; $("ofInput").value = "";
        enviarMensaje(ctx, t);
    });
    $("ofEquipoForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const t = $("ofObjetivo").value; $("ofObjetivo").value = "";
        const area = $("ofAreasTarea")?.value || "";
        asignarAlEquipo(ctx, t, area ? { areas: [area] } : {});
    });
    $("oficinaSeedBtn").addEventListener("click", () => crearEquipoBase(ctx));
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
