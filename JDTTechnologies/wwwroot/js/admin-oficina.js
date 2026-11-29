/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes
   Archivo: wwwroot/js/admin-oficina.js (módulo ES, lo carga admin.js)

   Todo es dinámico y vive en Firestore:
   - Oficina/config            -> endpoint del enrutador de modelos y catálogo de modelos
   - Agentes/{id}              -> cada agente: nombre, rol, prompt, cadena de modelos, color, estado
   - Agentes/{id}/mensajes     -> historial de chat con ese agente
   - OficinaTareas/{id}        -> tareas de equipo (objetivo, plan del jefe y resultados)

   Cualquier proceso externo (n8n, GitHub Actions, el agente de contenido) puede
   escribir en Agentes/{id} los campos "estado" (libre | trabajando | esperando | error)
   y "burbuja" (texto corto): la oficina lo muestra en vivo.

   Las claves de los modelos NUNCA van en el navegador: el chat llama al enrutador
   (worker/oficina-router.js), que reparte entre modelos y salta al siguiente si uno
   se queda sin cuota. Sin enrutador configurado, la oficina funciona en modo demo.
   ============================================ */
import {
    collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
    onSnapshot, query, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const COL_AGENTES = "Agentes";
const COL_TAREAS = "OficinaTareas";
const DOC_CONFIG = ["Oficina", "config"];

const ESTADOS = {
    libre: { label: "Libre", color: "#3ecf8e" },
    trabajando: { label: "Trabajando", color: "#FACC15" },
    esperando: { label: "Te necesita", color: "#60a5fa" },
    error: { label: "Con error", color: "#ff6b6b" }
};

const MODELOS_BASE = [
    { id: "openrouter:openrouter/free", nombre: "OpenRouter · router gratis", limiteDia: 50 },
    { id: "gemini:gemini-2.5-flash", nombre: "Gemini Flash (cuota gratis)", limiteDia: 200 },
    { id: "groq:llama-3.3-70b-versatile", nombre: "Groq · Llama 3.3 70B (gratis)", limiteDia: 500 },
    { id: "anthropic:claude-sonnet-5-5", nombre: "Claude Sonnet (pago)", limiteDia: 0 }
];

const EQUIPO_BASE = [
    { id: "jefe", nombre: "Dana", rol: "Jefa de proyecto", esJefe: true, color: "#FACC15", piel: 1,
      modelos: ["anthropic:claude-sonnet-5-5", "gemini:gemini-2.5-flash", "openrouter:openrouter/free"],
      prompt: "Eres la jefa de proyecto de JDT TECHNOLOGICS (software a medida, web, apps móviles y automatizaciones en Bogotá). Divides objetivos en tareas claras y las repartes al agente correcto. Respondes en español, corto y directo." },
    { id: "investigador", nombre: "Leo", rol: "Investigador de tendencias", color: "#60a5fa", piel: 2,
      modelos: ["groq:llama-3.3-70b-versatile", "openrouter:openrouter/free", "gemini:gemini-2.5-flash"],
      prompt: "Investigas tendencias de tecnología y de contenido para negocios. Entregas hallazgos concretos en viñetas, sin inventar cifras." },
    { id: "guionista", nombre: "Sofi", rol: "Guionista de Reels", color: "#f472b6", piel: 0,
      modelos: ["gemini:gemini-2.5-flash", "openrouter:openrouter/free"],
      prompt: "Escribes guiones de Reels de 20 a 30 s para JDT: gancho en 2 s, valor práctico, cierre con «Hablemos de tu proyecto» y @technologicsjdt." },
    { id: "disenador", nombre: "Mateo", rol: "Diseñador de banners", color: "#a78bfa", piel: 1,
      modelos: ["openrouter:openrouter/free", "groq:llama-3.3-70b-versatile"],
      prompt: "Propones banners para Instagram con la paleta JDT (azul marino, dorado, blanco): título gancho de máx. 10 palabras y 3 consejos de máx. 32 caracteres." },
    { id: "prospector", nombre: "Vale", rol: "Prospección de clientes", color: "#34d399", piel: 2,
      modelos: ["groq:llama-3.3-70b-versatile", "gemini:gemini-2.5-flash"],
      prompt: "Redactas mensajes de primer contacto por WhatsApp para negocios de Bogotá ofreciendo un sistema a la medida. Tono cercano, máximo 4 líneas, sin prometer precios." },
    { id: "revisor", nombre: "Tomás", rol: "Revisor de calidad", color: "#fb923c", piel: 0,
      modelos: ["anthropic:claude-sonnet-5-5", "gemini:gemini-2.5-flash"],
      prompt: "Revisas lo que entregan los demás: calificas de 1 a 10 y das máximo 3 correcciones concretas." }
];

/* ============================================
   API PÚBLICA
   ============================================ */
export async function initOficinaModule({ db, currentUser, $, setMsg, withTimeout, perms }) {
    const ctx = {
        db, currentUser, $, setMsg, withTimeout, perms,
        canEdit: !!perms?.oficina_editar,
        agentes: [], config: { endpoint: "", modelos: MODELOS_BASE },
        seleccionado: null, unsubAgentes: null, unsubChat: null,
        local: false, ocupado: false
    };
    if (!$("tabOficina")) return { reload() {} };

    ctx.escena = crearEscena(ctx, $("oficinaCanvas"));
    wireUI(ctx);
    await cargarConfig(ctx);
    escucharAgentes(ctx);
    cargarTareas(ctx);

    return {
        reload: () => { ctx.escena.ajustar(); cargarTareas(ctx); },
        detener: () => { ctx.unsubAgentes?.(); ctx.unsubChat?.(); ctx.escena.detener(); }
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
            ctx.config = { endpoint: d.endpoint || "", modelos: d.modelos?.length ? d.modelos : MODELOS_BASE };
        }
    } catch (err) {
        console.warn("[oficina] config:", err.code || err.message);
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
async function llamarModelo(ctx, agente, mensajes, { json = false } = {}) {
    const cadena = (agente.modelos?.length ? agente.modelos : ctx.config.modelos.map(m => m.id));
    if (!ctx.config.endpoint) return respuestaDemo(agente, mensajes, json);

    const limites = Object.fromEntries(ctx.config.modelos.map(m => [m.id, m.limiteDia || 0]));
    const token = await ctx.currentUser.getIdToken();
    const resp = await ctx.withTimeout(fetch(ctx.config.endpoint.replace(/\/$/, "") + "/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify({
            modelos: cadena.map(id => ({ id, limiteDia: limites[id] || 0 })),
            sistema: agente.prompt || "",
            mensajes, json
        })
    }), 90000);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || ("HTTP " + resp.status));
    return data; // { texto, modelo, intentos }
}

function respuestaDemo(agente, mensajes, json) {
    const ultimo = mensajes[mensajes.length - 1]?.content || "";
    return new Promise(res => setTimeout(() => {
        if (json) {
            const otros = (agente._equipo || []).filter(a => !a.esJefe).slice(0, 3);
            res({ modelo: "demo", texto: JSON.stringify({ pasos: otros.map(a => ({ agente: a.id, tarea: `${a.rol}: aporta tu parte para «${ultimo.slice(0, 60)}»` })) }) });
        } else {
            res({ modelo: "demo", texto: `(modo demo) Soy ${agente.nombre}, ${agente.rol.toLowerCase()}. Recibí: «${ultimo.slice(0, 120)}». Configura el enrutador en ⚙ para que responda un modelo real.` });
        }
    }, 900 + Math.random() * 900));
}

function pintarEnrutador(ctx) {
    const el = ctx.$("oficinaRouter");
    if (!el) return;
    const n = ctx.config.modelos?.length || 0;
    el.textContent = ctx.config.endpoint ? `Enrutador conectado · ${n} modelos` : `Modo demo · ${n} modelos en catálogo`;
    el.classList.toggle("is-on", !!ctx.config.endpoint);
}

/* ============================================
   CHAT CON UN AGENTE
   ============================================ */
function abrirAgente(ctx, id) {
    const a = ctx.agentes.find(x => x.id === id);
    if (!a) return;
    ctx.seleccionado = id;
    ctx.escena.seleccionar(id);
    const $ = ctx.$;
    $("ofChat").hidden = false;
    $("ofListaWrap").hidden = true;
    $("ofChatNombre").textContent = a.nombre;
    $("ofChatRol").textContent = a.rol;
    $("ofChatAvatar").style.background = a.color || "#FACC15";
    $("ofChatModelos").textContent = (a.modelos || []).map(nombreModelo.bind(null, ctx)).join(" → ") || "Catálogo completo";
    $("ofEditarBtn").hidden = !ctx.canEdit;
    const lista = $("ofMensajes");
    lista.innerHTML = "";
    ctx.historial = [];
    ctx.unsubChat?.();
    if (ctx.local) { pintarMensaje(lista, "sistema", "Chat sin guardar (modo local)."); return; }
    const q = query(collection(ctx.db, COL_AGENTES, id, "mensajes"), orderBy("creadoEn", "desc"), limit(30));
    ctx.unsubChat = onSnapshot(q, (snap) => {
        if (ctx.seleccionado !== id) return;
        ctx.historial = snap.docs.map(d => d.data()).reverse();
        lista.innerHTML = "";
        if (!ctx.historial.length) pintarMensaje(lista, "sistema", `Escríbele a ${a.nombre} para empezar.`);
        ctx.historial.forEach(m => pintarMensaje(lista, m.de, m.texto, m.modelo));
    }, () => pintarMensaje(lista, "sistema", "No se pudo cargar el historial."));
    $("ofInput").focus();
}

function cerrarChat(ctx) {
    ctx.seleccionado = null;
    ctx.unsubChat?.();
    ctx.escena.seleccionar(null);
    ctx.$("ofChat").hidden = true;
    ctx.$("ofListaWrap").hidden = false;
}

function pintarMensaje(lista, de, texto, modelo) {
    const li = document.createElement("li");
    li.className = "of-msg of-msg-" + de;
    const p = document.createElement("p");
    p.textContent = texto;
    li.appendChild(p);
    if (modelo && de === "agente") {
        const s = document.createElement("small");
        s.textContent = modelo;
        li.appendChild(s);
    }
    lista.appendChild(li);
    lista.scrollTop = lista.scrollHeight;
}

async function enviarMensaje(ctx, texto) {
    const a = ctx.agentes.find(x => x.id === ctx.seleccionado);
    if (!a || !texto.trim()) return;
    const lista = ctx.$("ofMensajes");
    const guardar = async (m) => {
        if (ctx.local) return;
        try { await addDoc(collection(ctx.db, COL_AGENTES, a.id, "mensajes"), { ...m, creadoEn: serverTimestamp() }); }
        catch (err) { console.warn("[oficina] mensaje:", err.code || err.message); }
    };
    if (ctx.local) pintarMensaje(lista, "usuario", texto);
    await guardar({ de: "usuario", texto, autor: ctx.currentUser?.email || "" });

    const mensajes = [...(ctx.historial || []), { de: "usuario", texto }].slice(-12)
        .map(m => ({ role: m.de === "usuario" ? "user" : "assistant", content: m.texto }));
    ctx.$("ofEnviar").disabled = true;
    await ponerEstado(ctx, a.id, "trabajando", "Pensando…");
    try {
        const r = await llamarModelo(ctx, a, mensajes);
        if (ctx.local) pintarMensaje(lista, "agente", r.texto, r.modelo);
        await guardar({ de: "agente", texto: r.texto, modelo: r.modelo || "" });
        await ponerEstado(ctx, a.id, "libre", recortar(r.texto, 40));
    } catch (err) {
        pintarMensaje(lista, "sistema", "Error: " + err.message);
        await ponerEstado(ctx, a.id, "error", "No pude responder");
    } finally { ctx.$("ofEnviar").disabled = false; }
}

/* ============================================
   TAREA DE EQUIPO (orquestación)
   ============================================ */
async function asignarAlEquipo(ctx, objetivo) {
    if (ctx.ocupado || !objetivo.trim()) return;
    const jefe = ctx.agentes.find(a => a.esJefe) || ctx.agentes[0];
    const equipo = ctx.agentes.filter(a => a.id !== jefe?.id);
    if (!jefe || !equipo.length) {
        ctx.setMsg(ctx.$("oficinaMsg"), "Necesitas un agente jefe y al menos otro agente.", "error");
        return;
    }
    ctx.ocupado = true;
    ctx.$("ofAsignarBtn").disabled = true;
    const tarea = { objetivo, estado: "planeando", plan: [], creadoPor: ctx.currentUser?.email || "", creadoEn: new Date() };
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
        // 1) El jefe planea
        await ponerEstado(ctx, jefe.id, "trabajando", "Repartiendo tareas…");
        ctx.escena.reunion(true);
        const lista = equipo.map(a => `- ${a.id}: ${a.nombre}, ${a.rol}`).join("\n");
        const plan = await llamarModelo(ctx, { ...jefe, _equipo: equipo }, [{
            role: "user",
            content: `Objetivo: ${objetivo}\n\nEquipo disponible:\n${lista}\n\nDevuelve SOLO JSON con la forma {"pasos":[{"agente":"id","tarea":"instrucción concreta"}]}, de 1 a ${Math.min(5, equipo.length)} pasos, en el orden en que deben hacerse. Usa solo los id de la lista.`
        }], { json: true });
        const pasos = leerPlan(plan.texto, equipo);
        tarea.plan = pasos.map(p => ({ ...p, estado: "pendiente", resultado: "" }));
        tarea.estado = "en curso";
        await ponerEstado(ctx, jefe.id, "esperando", `Plan de ${pasos.length} pasos`);
        ctx.escena.reunion(false);
        await persistir();
        pintarTareaActiva(ctx, tarea);

        // 2) Cada agente hace su parte, en orden, con el contexto de lo anterior
        let contexto = "";
        for (const paso of tarea.plan) {
            const a = ctx.agentes.find(x => x.id === paso.agente);
            if (!a) { paso.estado = "omitido"; continue; }
            paso.estado = "trabajando";
            pintarTareaActiva(ctx, tarea);
            await ponerEstado(ctx, a.id, "trabajando", recortar(paso.tarea, 40));
            try {
                const r = await llamarModelo(ctx, a, [{
                    role: "user",
                    content: `Objetivo del equipo: ${objetivo}\nTu tarea: ${paso.tarea}` + (contexto ? `\n\nLo que ya entregaron tus compañeros:\n${contexto}` : "")
                }]);
                paso.resultado = r.texto; paso.modelo = r.modelo || ""; paso.estado = "hecho";
                contexto += `\n[${a.nombre}] ${recortar(r.texto, 1200)}`;
                await ponerEstado(ctx, a.id, "libre", "¡Listo!");
            } catch (err) {
                paso.estado = "error"; paso.resultado = err.message;
                await ponerEstado(ctx, a.id, "error", "Falló el modelo");
            }
            await persistir();
            pintarTareaActiva(ctx, tarea);
        }

        // 3) El jefe resume
        await ponerEstado(ctx, jefe.id, "trabajando", "Armando el resumen…");
        const resumen = await llamarModelo(ctx, jefe, [{
            role: "user",
            content: `Objetivo: ${objetivo}\n\nEntregas del equipo:${contexto}\n\nResume el resultado final para el dueño en máximo 8 líneas y di qué decisión le toca tomar.`
        }]);
        tarea.resumen = resumen.texto;
        tarea.estado = "terminada";
        await ponerEstado(ctx, jefe.id, "esperando", "Tu revisión, por favor");
    } catch (err) {
        tarea.estado = "error";
        tarea.resumen = "No se pudo completar: " + err.message;
        await ponerEstado(ctx, jefe.id, "error", "La tarea falló");
    } finally {
        ctx.escena.reunion(false);
        await persistir();
        pintarTareaActiva(ctx, tarea);
        ctx.ocupado = false;
        ctx.$("ofAsignarBtn").disabled = false;
        if (!ctx.local && ctx.canEdit) { await cargarTareas(ctx); ctx.$("ofTareaActiva").hidden = true; }
    }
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
        const snap = await ctx.withTimeout(getDocs(query(collection(ctx.db, COL_TAREAS), orderBy("creadoEn", "desc"), limit(8))));
        lista.innerHTML = "";
        snap.docs.forEach(d => lista.appendChild(nodoTarea(ctx, d.data(), false)));
        ctx.$("ofTareasVacio").hidden = snap.size > 0;
    } catch (err) { console.warn("[oficina] tareas:", err.code || err.message); }
}

function nodoTarea(ctx, t, abierta) {
    const det = document.createElement("details");
    det.className = "of-tarea of-tarea-" + (t.estado || "").replace(/\s/g, "-");
    det.open = abierta;
    const sum = document.createElement("summary");
    const b = document.createElement("b"); b.textContent = t.objetivo;
    const s = document.createElement("span"); s.textContent = t.estado;
    sum.append(b, s);
    det.appendChild(sum);
    const ol = document.createElement("ol");
    (t.plan || []).forEach(p => {
        const a = ctx.agentes.find(x => x.id === p.agente);
        const li = document.createElement("li");
        li.className = "of-paso of-paso-" + p.estado;
        const h = document.createElement("div");
        h.className = "of-paso-head";
        h.innerHTML = `<i style="background:${a?.color || "#94A3B8"}"></i>`;
        const nombre = document.createElement("strong");
        nombre.textContent = (a?.nombre || p.agente) + " · " + p.tarea;
        const est = document.createElement("em"); est.textContent = p.estado + (p.modelo ? " · " + p.modelo : "");
        h.append(nombre, est);
        li.appendChild(h);
        if (p.resultado) { const r = document.createElement("p"); r.textContent = p.resultado; li.appendChild(r); }
        ol.appendChild(li);
    });
    det.appendChild(ol);
    if (t.resumen) {
        const r = document.createElement("div"); r.className = "of-resumen";
        const h = document.createElement("strong"); h.textContent = "Resumen del jefe";
        const p = document.createElement("p"); p.textContent = t.resumen;
        r.append(h, p); det.appendChild(r);
    }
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
    $("ofaColor").value = a.color || "#60a5fa";
    $("ofaPiel").value = String(a.piel ?? 0);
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
            color: $("ofaColor").value, piel: Number($("ofaPiel").value), esJefe, modelos,
            activo: $("ofaActivo").checked,
            ...(ctx.editando ? {} : { estado: "libre", burbuja: "", orden: ctx.agentes.length })
        });
        $("oficinaAgenteDialog").close();
        if (ctx.seleccionado === id) abrirAgente(ctx, id);
    } catch (err) { ctx.setMsg($("ofaMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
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
    if (endpoint && !/^https:\/\//.test(endpoint)) { ctx.setMsg($("ofcMsg"), "El enrutador debe ser una URL https://", "error"); return; }
    const modelos = $("ofcModelos").value.split("\n").map(l => l.split("|").map(x => x.trim()))
        .filter(p => p[0] && p[0].includes(":"))
        .map(([id, nombre, lim]) => ({ id, nombre: nombre || id, limiteDia: Math.max(0, parseInt(lim, 10) || 0) }));
    if (!modelos.length) { ctx.setMsg($("ofcMsg"), "Agrega al menos un modelo con el formato proveedor:modelo | nombre | límite diario.", "error"); return; }
    try {
        await guardarConfig(ctx, { endpoint, modelos });
        $("oficinaConfigDialog").close();
    } catch (err) { ctx.setMsg($("ofcMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
}

async function probarEnrutador(ctx) {
    const $ = ctx.$;
    const url = $("ofcEndpoint").value.trim().replace(/\/$/, "");
    if (!url) { ctx.setMsg($("ofcMsg"), "Sin URL: la oficina queda en modo demo.", ""); return; }
    ctx.setMsg($("ofcMsg"), "Probando…");
    try {
        const token = await ctx.currentUser.getIdToken();
        const r = await ctx.withTimeout(fetch(url + "/salud", { headers: { Authorization: "Bearer " + token } }));
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
        ctx.setMsg($("ofcMsg"), "Conectado. Proveedores con clave: " + (d.proveedores || []).join(", "), "success");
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
        asignarAlEquipo(ctx, t);
    });
    $("oficinaSeedBtn").addEventListener("click", () => crearEquipoBase(ctx));
    $("oficinaNuevoBtn").addEventListener("click", () => abrirEditor(ctx, null));
    $("oficinaConfigBtn").addEventListener("click", () => abrirConfig(ctx));
    $("oficinaNuevoBtn").hidden = !ctx.canEdit;
    $("oficinaConfigBtn").hidden = !ctx.canEdit;
    $("ofEditarBtn").addEventListener("click", () => abrirEditor(ctx, ctx.seleccionado));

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
}

function refrescar(ctx) {
    ctx.escena.sincronizar(ctx.agentes);
    pintarLista(ctx);
    const cuenta = (e) => ctx.agentes.filter(a => (a.estado || "libre") === e).length;
    ctx.$("ofStatTotal").textContent = ctx.agentes.length;
    ctx.$("ofStatTrabajando").textContent = cuenta("trabajando");
    ctx.$("ofStatEsperando").textContent = cuenta("esperando");
    ctx.$("ofStatError").textContent = cuenta("error");
    if (ctx.seleccionado && !ctx.agentes.some(a => a.id === ctx.seleccionado)) cerrarChat(ctx);
}

function pintarLista(ctx) {
    const ul = ctx.$("ofLista");
    ul.innerHTML = "";
    ctx.agentes.forEach(a => {
        const est = ESTADOS[a.estado] || ESTADOS.libre;
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "of-agente";
        btn.innerHTML = `<span class="of-avatar"></span><span class="of-agente-txt"><b></b><small></small></span><span class="of-estado"><i></i><em></em></span>`;
        btn.querySelector(".of-avatar").style.background = a.color || "#FACC15";
        btn.querySelector("b").textContent = a.nombre + (a.esJefe ? " ★" : "");
        btn.querySelector("small").textContent = a.burbuja || a.rol;
        btn.querySelector(".of-estado i").style.background = est.color;
        btn.querySelector(".of-estado em").textContent = est.label;
        btn.addEventListener("click", () => abrirAgente(ctx, a.id));
        li.appendChild(btn);
        ul.appendChild(li);
    });
}

function nombreModelo(ctx, id) {
    return ctx.config.modelos.find(m => m.id === id)?.nombre || id;
}
const recortar = (t, n) => (t || "").replace(/\s+/g, " ").trim().slice(0, n) + ((t || "").length > n ? "…" : "");
const slug = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agente";

/* ============================================
   ESCENA: oficina en pixel art (Canvas 2D)
   Mundo de 320x180 "píxeles" escalado sin suavizado.
   ============================================ */
const W = 320, H = 180;
const PAL = {
    piso: "#0D1230", piso2: "#101640", pared: "#0A0E27", zocalo: "#131A3A",
    oro: "#FACC15", oro2: "#EAB308", blanco: "#FFFFFF", gris: "#94A3B8",
    mesa: "#2A3360", mesa2: "#1E2650", pantalla: "#0A0E27", planta: "#34d399", maceta: "#8b5a2b",
    pelo: ["#1f1410", "#3b2416", "#111827"], piel: ["#f1c7a5", "#c68c5f", "#8d5a3b"]
};

function crearEscena(ctx, canvas) {
    const g = canvas.getContext("2d");
    const personajes = new Map();
    let seleccionado = null, reunion = false, t = 0, raf = 0, escala = 3;
    const zonas = {
        cafe: { x: 28, y: 150 }, tablero: { x: 160, y: 52 }, sofa: { x: 292, y: 150 }, planta: { x: 300, y: 70 }
    };

    function escritorio(i, n) {
        const porFila = Math.min(4, Math.max(1, Math.ceil(n / 2)));
        const fila = Math.floor(i / porFila), col = i % porFila;
        const ancho = 220 / porFila;
        return { x: Math.round(50 + ancho * col + ancho / 2), y: 92 + fila * 44 };
    }

    function sincronizar(agentes) {
        const ids = new Set(agentes.map(a => a.id));
        for (const id of personajes.keys()) if (!ids.has(id)) personajes.delete(id);
        agentes.forEach((a, i) => {
            const mesa = escritorio(i, agentes.length);
            let p = personajes.get(a.id);
            if (!p) {
                p = { id: a.id, x: mesa.x + (Math.random() * 30 - 15), y: mesa.y + 14, ruta: [], fase: Math.random() * 6, pausa: 0 };
                personajes.set(a.id, p);
            }
            const cambio = !p.a || p.a.estado !== a.estado || p.mesa?.x !== mesa.x || p.mesa?.y !== mesa.y;
            Object.assign(p, { a, mesa });
            if (cambio) decidir(p, true);
        });
    }

    function destino(p) {
        const est = p.a.estado || "libre";
        if (reunion) return { x: zonas.tablero.x - 40 + (hash(p.id) % 80), y: zonas.tablero.y + 18 + (hash(p.id) % 3) * 4 };
        if (est === "trabajando" || est === "esperando" || est === "error") return { x: p.mesa.x, y: p.mesa.y + 9 };
        const opciones = [{ x: p.mesa.x, y: p.mesa.y + 9 }, zonas.cafe, zonas.sofa, zonas.planta];
        const z = opciones[Math.floor(Math.random() * opciones.length)];
        return { x: z.x + (Math.random() * 16 - 8), y: z.y + (Math.random() * 6 - 3) };
    }

    function decidir(p, forzar) {
        const est = p.a.estado || "libre";
        if (!forzar && p.ruta.length) return;
        if (!forzar && est === "libre" && p.pausa > 0) return;
        const d = destino(p);
        // Ruta en "L": primero al pasillo, luego en horizontal y al final en vertical.
        const pasillo = 114 + (hash(p.id) % 6) * 2; // pasillo entre filas, cada uno en su carril para no amontonarse
        p.ruta = [{ x: p.x, y: Math.min(p.y, H - 8) }, { x: p.x, y: pasillo }, { x: d.x, y: pasillo }, d]
            .filter((q, i, arr) => i === 0 || Math.hypot(q.x - arr[i - 1].x, q.y - arr[i - 1].y) > 0.5).slice(1);
        p.pausa = 180 + Math.random() * 360;
    }

    function mover(p) {
        if (!p.ruta.length) {
            p.quieto = true;
            if ((p.a.estado || "libre") === "libre" && --p.pausa <= 0) decidir(p, true);
            return;
        }
        p.quieto = false;
        const q = p.ruta[0];
        const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy);
        const v = 0.55;
        if (d < v) { p.x = q.x; p.y = q.y; p.ruta.shift(); }
        else { p.x += dx / d * v; p.y += dy / d * v; p.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : -1) : p.dir; }
    }

    /* ---------- Dibujo ---------- */
    const R = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), w, h); };

    function fondo() {
        R(0, 0, W, H, PAL.piso);
        for (let y = 45, f = 0; y < H; y += 10, f++) for (let x = f % 2 ? 0 : 10; x < W; x += 20) R(x, y, 10, 10, PAL.piso2);
        R(0, 0, W, 44, PAL.pared); R(0, 42, W, 3, PAL.zocalo);
        // Ventanas con ciudad
        for (const wx of [18, 236]) {
            R(wx, 8, 66, 26, "#131A3A"); R(wx + 2, 10, 62, 22, "#1b2552");
            for (let i = 0; i < 9; i++) R(wx + 4 + i * 7, 18 + (i * 5) % 9, 5, 14 - (i * 5) % 9, "#0D1230");
            for (let i = 0; i < 6; i++) if ((Math.floor(t / 40) + i) % 3) R(wx + 6 + i * 9, 22 + (i % 2) * 4, 1, 1, PAL.oro);
        }
        // Logo JDT
        g.fillStyle = PAL.oro; g.font = "bold 9px 'Space Grotesk', sans-serif"; g.textAlign = "center";
        g.fillText("JDT", 160, 14);
        // Tablero
        R(128, 18, 64, 22, PAL.blanco); R(129, 19, 62, 20, "#e2e8f0");
        R(133, 24, 24, 2, PAL.gris); R(133, 29, 34, 2, PAL.gris); R(133, 34, 18, 2, PAL.oro2);
        R(172, 23, 12, 12, reunion ? PAL.oro : "#cbd5e1");
        // Café
        R(12, 140, 30, 16, PAL.mesa); R(12, 140, 30, 3, PAL.gris);
        R(18, 132, 10, 8, "#334155"); R(20, 134, 6, 3, PAL.oro);
        if (Math.floor(t / 20) % 2) R(22, 129, 1, 2, PAL.gris); else R(23, 128, 1, 2, PAL.gris);
        // Sofá
        R(276, 146, 34, 12, "#1e3a8a"); R(276, 142, 34, 6, "#1d4ed8"); R(274, 144, 4, 14, "#1e3a8a"); R(308, 144, 4, 14, "#1e3a8a");
        // Planta
        R(296, 62, 10, 10, PAL.maceta); R(293, 50, 16, 12, PAL.planta); R(297, 44, 8, 8, "#10b981");
    }

    function mesa(p) {
        const { x, y } = p.mesa;
        const est = p.a.estado || "libre";
        R(x - 16, y, 32, 8, PAL.mesa); R(x - 16, y, 32, 2, "#3b4680"); R(x - 14, y + 8, 2, 6, PAL.mesa2); R(x + 12, y + 8, 2, 6, PAL.mesa2);
        R(x - 7, y - 11, 14, 10, "#334155");
        const brillo = est === "trabajando" ? (Math.floor(t / 8) % 2 ? PAL.oro : PAL.oro2) : est === "error" ? "#ff6b6b" : est === "esperando" ? "#60a5fa" : "#1b2552";
        R(x - 6, y - 10, 12, 8, brillo);
        if (est === "trabajando") for (let i = 0; i < 3; i++) R(x - 4, y - 8 + i * 2, 3 + ((t / 6 + i * 3) % 6), 1, PAL.pantalla);
        R(x - 1, y - 1, 2, 1, "#334155");
        R(x + 9, y - 3, 3, 3, p.a.color || PAL.oro); // taza con el color del agente
    }

    function persona(p) {
        const x = Math.round(p.x), y = Math.round(p.y);
        const a = p.a, piel = PAL.piel[(a.piel ?? 0) % 3], pelo = PAL.pelo[hash(a.id) % 3];
        const sentado = p.quieto && Math.abs(p.x - p.mesa.x) < 1 && Math.abs(p.y - (p.mesa.y + 9)) < 1;
        const paso = p.quieto ? 0 : Math.floor((t + p.fase * 10) / 8) % 2;
        const bob = p.quieto && !sentado ? (Math.floor((t + p.fase * 20) / 30) % 2) : 0;
        R(x - 4, y + 1, 8, 2, "rgba(0,0,0,.35)"); // sombra
        if (!sentado) { R(x - 3, y - 4, 2, 4 - paso, "#1e293b"); R(x + 1, y - 4, 2, 3 + paso, "#1e293b"); }
        R(x - 4, y - 11 + bob + (sentado ? 3 : 0), 8, 7, a.color || PAL.oro);        // cuerpo
        if (sentado && (a.estado === "trabajando") && Math.floor(t / 5) % 2) R(x - 5, y - 6, 2, 2, piel); // manos tecleando
        const hy = y - 18 + bob + (sentado ? 3 : 0);
        R(x - 3, hy, 6, 7, piel); R(x - 3, hy, 6, 2, pelo); R(x - 4, hy + 1, 1, 3, pelo);
        if (Math.floor((t + p.fase * 50) / 120) % 12) { R(x - 2, hy + 3, 1, 1, PAL.pantalla); R(x + 1, hy + 3, 1, 1, PAL.pantalla); }
        if (a.esJefe) R(x - 1, hy - 3, 2, 2, PAL.oro);
        if (p.id === seleccionado) { g.strokeStyle = PAL.oro; g.lineWidth = 1; g.strokeRect(x - 7.5, hy - 4.5, 15, 25); }
        // Nombre
        g.font = "6px 'Inter', sans-serif"; g.textAlign = "center";
        g.fillStyle = "rgba(10,14,39,.75)"; const w = g.measureText(a.nombre).width + 4;
        g.fillRect(x - w / 2, y + 3, w, 7);
        g.fillStyle = PAL.blanco; g.fillText(a.nombre, x, y + 8.5);
        // Indicador de estado / burbuja
        const est = a.estado || "libre";
        if (est === "esperando") marca(x, hy - 8, "!", "#60a5fa");
        else if (est === "error") marca(x, hy - 8, "×", "#ff6b6b");
        if (a.burbuja && (est !== "libre" || p.id === seleccionado || (t / 60 + hash(p.id)) % 9 < 3)) burbuja(x, hy - (est === "libre" ? 4 : 13), a.burbuja);
    }

    function marca(x, y, s, c) {
        R(x - 3, y - 4 + (Math.floor(t / 15) % 2), 7, 7, c);
        g.fillStyle = PAL.pantalla; g.font = "bold 6px 'Inter', sans-serif"; g.textAlign = "center";
        g.fillText(s, x + 0.5, y + 1.5 + (Math.floor(t / 15) % 2));
    }

    function burbuja(x, y, texto) {
        const s = texto.length > 26 ? texto.slice(0, 25) + "…" : texto;
        g.font = "5px 'Inter', sans-serif";
        const w = Math.min(110, g.measureText(s).width + 6);
        const bx = Math.max(2, Math.min(W - w - 2, x - w / 2));
        R(bx, y - 10, w, 8, PAL.blanco); R(x - 1, y - 2, 2, 2, PAL.blanco);
        g.fillStyle = PAL.pantalla; g.textAlign = "left"; g.fillText(s, bx + 3, y - 4.2);
    }

    function cuadro() {
        t++;
        g.setTransform(escala, 0, 0, escala, 0, 0);
        g.imageSmoothingEnabled = false;
        fondo();
        const lista = [...personajes.values()];
        lista.forEach(p => { if (t % 30 === 0) decidir(p, false); mover(p); });
        // Orden de dibujo por profundidad: mesas y personas según su "y"
        const objetos = [
            ...lista.map(p => ({ y: p.mesa.y + 4, dibujar: () => mesa(p) })),
            ...lista.map(p => ({ y: p.y, dibujar: () => persona(p) }))
        ].sort((a, b) => a.y - b.y);
        objetos.forEach(o => o.dibujar());
        raf = requestAnimationFrame(cuadro);
    }

    function ajustar() {
        const ancho = canvas.clientWidth || 960;
        escala = Math.max(1, Math.round((ancho * (window.devicePixelRatio || 1)) / W));
        canvas.width = W * escala; canvas.height = H * escala;
    }

    function enPunto(ev) {
        const r = canvas.getBoundingClientRect();
        const x = (ev.clientX - r.left) / r.width * W, y = (ev.clientY - r.top) / r.height * H;
        let mejor = null, dist = 14;
        for (const p of personajes.values()) {
            const d = Math.hypot(p.x - x, p.y - 8 - y);
            if (d < dist) { dist = d; mejor = p; }
        }
        return mejor;
    }

    canvas.addEventListener("click", (ev) => { const p = enPunto(ev); if (p) abrirAgente(ctx, p.id); });
    canvas.addEventListener("mousemove", (ev) => { canvas.style.cursor = enPunto(ev) ? "pointer" : "default"; });
    window.addEventListener("resize", ajustar);
    ajustar();
    raf = requestAnimationFrame(cuadro);

    return {
        sincronizar, ajustar,
        seleccionar: (id) => { seleccionado = id; },
        reunion: (on) => { reunion = on; personajes.forEach(p => decidir(p, true)); },
        detener: () => cancelAnimationFrame(raf)
    };
}

function hash(s) {
    let h = 0;
    for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h;
}
