/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes: chats de grupo (como Teams)
   Archivo: wwwroot/js/admin-oficina-grupos.js (lo carga admin-oficina.js)

   - Cada área tiene su grupo (Contenido, IT…): le escribes al área y contesta su líder.
   - Puedes crear grupos con las áreas y agentes que quieras.
   - El líder puede llamar a alguien del grupo para que conteste o trabaje (el desarrollador y la
     especialista SEO crean sus tareas de verdad) y puede escribirle a otra área: esa conversación
     queda en el grupo «Área ↔ Área», que tú ves. Si implica trabajo, queda como solicitud en
     «Tareas del equipo» y solo arranca cuando la apruebas.

   Datos (sin reglas nuevas de Firestore):
   - Oficina/chats                 -> { grupos: [{ id, nombre, tipo, areas, miembros }], ultimos: { id: {...} } }
   - Agentes/grupo-<id>/mensajes   -> mensajes del grupo (misma regla que los chats de cada agente)
   ============================================ */
import {
    collection, doc, getDoc, getDocs, setDoc, addDoc, onSnapshot, query, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { dibujarRetrato } from "./admin-oficina-escena.js";

const DOC_CHATS = ["Oficina", "chats"];
const COL_TAREAS = "OficinaTareas";
const MAX_LLAMADOS = 2;
const ruta = (id) => ["Agentes", "grupo-" + id, "mensajes"];
const recortar = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const leerJSON = (t) => { try { return JSON.parse(String(t).replace(/^```(?:json)?\s*|\s*```$/g, "").match(/\{[\s\S]*\}/)?.[0] || "{}"); } catch { return {}; } };

/**
 * fn: funciones de admin-oficina.js que hacen falta aquí (modelos, estados, áreas y pintar mensajes).
 */
export function iniciarGrupos(ctx, fn) {
    const $ = ctx.$;
    const estado = { guardados: [], ultimos: {}, actual: null, unsub: null, historial: [], ocupado: false, local: [] };

    /* ---------- Lista de grupos ---------- */
    function gruposArea() {
        return fn.areas().map(ar => ({ id: "area-" + ar.id, nombre: ar.nombre, tipo: "area", areas: [ar.id], miembros: [], color: ar.color }));
    }
    function todos() {
        const areaIds = new Set(fn.areas().map(a => a.id));
        const propios = estado.guardados.filter(g => g.tipo === "grupo");
        const entre = estado.guardados.filter(g => g.tipo === "entre_areas" && (g.areas || []).every(a => areaIds.has(a)));
        return [...gruposArea(), ...propios, ...entre];
    }
    function miembros(g) {
        const ids = new Set(g.miembros || []);
        (g.areas || []).forEach(a => fn.miembrosArea(a).forEach(x => ids.add(x.id)));
        return ctx.agentes.filter(a => ids.has(a.id) && a.activo !== false);
    }
    function lider(g) {
        for (const a of g.areas || []) { const l = fn.liderArea(a); if (l) return l; }
        const ms = miembros(g);
        return ms.find(a => a.esJefe) || ms[0] || null;
    }
    function subtitulo(g) {
        const l = lider(g);
        if (g.tipo === "entre_areas") return "Conversación entre áreas · tú la ves";
        const ms = miembros(g);
        return `${ms.length} agente${ms.length === 1 ? "" : "s"}${l ? " · contesta " + l.nombre : ""}`;
    }

    async function cargar() {
        if (ctx.local) { estado.guardados = estado.local; pintar(); return; }
        try {
            const snap = await getDoc(doc(ctx.db, ...DOC_CHATS));
            const d = snap.exists() ? snap.data() : {};
            estado.guardados = Array.isArray(d.grupos) ? d.grupos : [];
            estado.ultimos = d.ultimos || {};
        } catch (err) { console.warn("[oficina] grupos:", err.code || err.message); }
        pintar();
    }
    async function guardarGrupos() {
        if (ctx.local || !ctx.canEdit) { estado.local = estado.guardados; return; }
        await setDoc(doc(ctx.db, ...DOC_CHATS), { grupos: estado.guardados, actualizadoEn: serverTimestamp() }, { merge: true });
    }

    function pintar() {
        const ul = $("ofGrupos");
        if (!ul) return;
        ul.innerHTML = "";
        let seccion = "";
        for (const g of todos()) {
            const titulo = { area: "Áreas", grupo: "Tus grupos", entre_areas: "Entre áreas" }[g.tipo];
            if (titulo !== seccion) {
                seccion = titulo;
                const h = document.createElement("li"); h.className = "of-lista-seccion"; h.textContent = titulo;
                ul.appendChild(h);
            }
            const li = document.createElement("li");
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "of-agente of-grupo" + (estado.actual?.id === g.id ? " is-on" : "");
            btn.style.setProperty("--c", g.color || fn.colorArea(g.areas?.[0]) || "#94A3B8");
            const caras = document.createElement("span"); caras.className = "of-grupo-caras";
            miembros(g).slice(0, 3).forEach(a => {
                const c = document.createElement("canvas"); c.width = c.height = 32; c.title = a.nombre;
                dibujarRetrato(c, a); caras.appendChild(c);
            });
            const txt = document.createElement("span"); txt.className = "of-agente-txt";
            const b = document.createElement("b"); b.textContent = g.nombre;
            const sub = document.createElement("small"); sub.textContent = subtitulo(g);
            const ult = estado.ultimos[g.id];
            const nota = document.createElement("i"); nota.textContent = ult ? `${ult.de}: ${ult.texto}` : (g.tipo === "area" ? "Escríbele al área" : "Sin mensajes");
            txt.append(b, sub, nota);
            btn.append(caras, txt);
            btn.addEventListener("click", () => abrir(g.id));
            li.appendChild(btn);
            ul.appendChild(li);
        }
    }

    /* ---------- Abrir un grupo en el panel de chat ---------- */
    function abrir(id) {
        const g = todos().find(x => x.id === id);
        if (!g) return;
        ctx.seleccionado = null;
        ctx.escena.seleccionar(null);
        estado.actual = g;
        ctx.grupoActual = g;
        $("ofChat").hidden = false;
        $("ofListaWrap").hidden = true;
        $("ofChatNombre").textContent = g.nombre;
        $("ofChatRol").textContent = subtitulo(g);
        const l = lider(g);
        if (l) dibujarRetrato($("ofChatAvatar"), l); else $("ofChatAvatar").getContext("2d").clearRect(0, 0, 48, 48);
        const pill = $("ofChatEstado");
        pill.className = "of-pill of-pill-grupo"; pill.textContent = g.tipo === "entre_areas" ? "Entre áreas" : "Grupo";
        const chips = $("ofChatModelos");
        chips.innerHTML = "";
        miembros(g).forEach(a => {
            const c = document.createElement("span");
            c.className = "of-chip" + (a.id === l?.id ? " is-main" : "");
            c.textContent = a.nombre + (a.id === l?.id ? " · líder" : "");
            chips.appendChild(c);
        });
        $("ofEditarBtn").hidden = !(ctx.canEdit && g.tipo === "grupo");
        $("ofEditarBtn").textContent = "Editar grupo";
        $("ofInput").placeholder = g.tipo === "entre_areas" ? "Escríbeles a las dos áreas…" : `Escríbele al grupo ${g.nombre}…`;
        const lista = $("ofMensajes");
        estado.historial = [];
        estado.unsub?.();
        const pintarTodo = () => {
            lista.innerHTML = "";
            if (!estado.historial.length) fn.pintarMensaje(lista, "sistema", g.tipo === "entre_areas"
                ? "Aquí se escriben las áreas cuando una necesita algo de la otra. Si implica trabajo, te llega como solicitud en «Tareas del equipo»."
                : `Escríbele al grupo: contesta ${l?.nombre || "el líder"} y llama a quien haga falta.`);
            estado.historial.forEach(m => {
                const a = ctx.agentes.find(x => x.id === m.agente);
                fn.pintarMensaje(lista, m.de, m.texto, m.modelo, a, m.de === "agente" ? (a?.nombre || m.nombre || "Agente") : "");
            });
            if (estado.escribiendo) { const a = ctx.agentes.find(x => x.id === estado.escribiendo); if (a) fn.pintarEscribiendo(lista, a); }
        };
        estado.repintar = pintarTodo;
        ctx.repintarChat = pintarTodo;
        if (ctx.local) { estado.historial = estado.localMsgs?.[g.id] || []; pintarTodo(); pintar(); return; }
        const q = query(collection(ctx.db, ...ruta(g.id)), orderBy("creadoEn", "desc"), limit(40));
        estado.unsub = onSnapshot(q, (snap) => {
            if (estado.actual?.id !== g.id) return;
            estado.historial = snap.docs.map(d => d.data()).reverse();
            pintarTodo();
        }, () => fn.pintarMensaje(lista, "sistema", "No se pudo cargar el historial del grupo."));
        pintar();
        $("ofInput").focus({ preventScroll: true });
    }

    function cerrar() {
        estado.unsub?.();
        estado.actual = null;
        ctx.grupoActual = null;
        $("ofEditarBtn").textContent = "Editar";
        $("ofInput").placeholder = "Escríbele…";
        pintar();
    }

    /* ---------- Guardar mensajes ---------- */
    async function guardar(gid, m) {
        const g = todos().find(x => x.id === gid);
        if (ctx.local) {
            ((estado.localMsgs ||= {})[gid] ||= []).push(m);
            if (estado.actual?.id === gid) { estado.historial = estado.localMsgs[gid]; estado.repintar?.(); }
        } else {
            try { await addDoc(collection(ctx.db, ...ruta(gid)), { ...m, creadoEn: serverTimestamp() }); }
            catch (err) { console.warn("[oficina] mensaje de grupo:", err.code || err.message); }
        }
        const de = m.de === "usuario" ? "Tú" : m.de === "sistema" ? "Oficina" : (ctx.agentes.find(a => a.id === m.agente)?.nombre || "Agente");
        estado.ultimos[gid] = { de, texto: recortar(m.texto, 70) };
        if (!ctx.local && ctx.canEdit) setDoc(doc(ctx.db, ...DOC_CHATS), { ultimos: { [gid]: { ...estado.ultimos[gid], en: new Date().toISOString() } } }, { merge: true }).catch(() => {});
        if (g && !estado.actual) pintar();
    }
    async function avisar(gid, texto) { if (gid) await guardar(gid, { de: "sistema", texto }); }

    const comoMensajes = (historial, n = 12) => historial.slice(-n).filter(m => m.de !== "sistema").map(m => ({
        role: m.de === "usuario" ? "user" : "assistant",
        content: m.de === "usuario" ? `[Dueño] ${m.texto}` : `[${ctx.agentes.find(a => a.id === m.agente)?.nombre || "Agente"}] ${m.texto}`
    }));

    /* ---------- Escribir en un grupo: contesta el líder y llama a quien haga falta ---------- */
    async function enviar(texto) {
        const g = estado.actual;
        if (!g || !texto.trim() || estado.ocupado) return;
        estado.ocupado = true;
        $("ofEnviar").disabled = true;
        const previos = [...estado.historial];
        await guardar(g.id, { de: "usuario", texto, autor: ctx.currentUser?.email || "" });
        const ms = miembros(g), l = lider(g);
        try {
            if (!l) { await avisar(g.id, "Este grupo no tiene agentes activos."); return; }
            const conversacion = [...comoMensajes(previos), { role: "user", content: `[Dueño] ${texto}` }];
            const areaLider = fn.areaDe(l);
            const otras = fn.areas().filter(ar => !(g.areas || []).includes(ar.id) && ar.id !== areaLider && fn.miembrosArea(ar.id).length);
            const trabajaSolo = fn.esTecnico(l);
            const extra = [`ESTÁS EN UN CHAT DE GRUPO («${g.nombre}») con el dueño. Eres ${l.nombre}, líder del área ${fn.nombreArea(areaLider)}: contestas tú en nombre del grupo. Los mensajes llevan entre corchetes quién habla.`,
                "Miembros del grupo:", ...ms.map(a => `- ${a.id}: ${a.nombre}, ${a.rol} (área ${fn.nombreArea(fn.areaDe(a))})${a.id === l.id ? " ← tú" : ""}`),
                `Si alguien del grupo debe contestar algo de su especialidad o hacer un trabajo (el desarrollador crea tareas de código; la especialista SEO, tareas de SEO de la página), llámalo en "llamar" (máximo ${MAX_LLAMADOS}) con un pedido concreto. No inventes lo que ellos saben ni digas que ya lo hicieron.${trabajaSolo ? " Si el trabajo te toca a ti, llámate a ti mismo con tu id." : ""}`,
                otras.length ? `Si hace falta algo de otra área que NO está en este grupo (${otras.map(o => `${o.id}: ${o.nombre}`).join(", ")}), pídeselo en "pedir_a_area": {"area": "id", "pedido": "qué necesitas y para qué"}. Esa área te contesta en un chat que el dueño ve y, si implica trabajo, él lo aprueba antes. Úsalo solo si de verdad hace falta.` : "",
                `Devuelve SOLO JSON: {"respuesta": "lo que le dices al dueño, corto", "llamar": [{"agente": "id", "pedido": "..."}], "pedir_a_area": null}`].filter(Boolean).join("\n");
            estado.escribiendo = l.id; estado.repintar?.();
            await fn.ponerEstado(l.id, "trabajando", `En el grupo ${g.nombre}…`);
            const r = await fn.llamarModelo(l, conversacion, { json: true, extra });
            const d = leerJSON(r.texto);
            const respuesta = String(d.respuesta || (d.llamar?.length ? "" : r.texto) || "").trim();
            estado.escribiendo = null;
            if (respuesta) await guardar(g.id, { de: "agente", agente: l.id, texto: respuesta, modelo: r.modelo || "" });
            await fn.ponerEstado(l.id, "libre", recortar(respuesta || "Llamé al equipo", 40));

            // Llamados dentro del grupo
            const llamados = (Array.isArray(d.llamar) ? d.llamar : [])
                .map(x => ({ a: ms.find(m => m.id === String(x?.agente || "")), pedido: String(x?.pedido || "").trim() }))
                .filter(x => x.a && x.pedido && (x.a.id !== l.id || trabajaSolo)).slice(0, MAX_LLAMADOS);
            for (const { a, pedido } of llamados) {
                estado.escribiendo = a.id; estado.repintar?.();
                await fn.ponerEstado(a.id, "trabajando", recortar(pedido, 40));
                try {
                    const contexto = [...previos.slice(-6), { de: "usuario", texto }].map(m => `${m.de === "usuario" ? "Dueño" : (ctx.agentes.find(x => x.id === m.agente)?.nombre || "Oficina")}: ${recortar(m.texto, 400)}`).join("\n");
                    const r2 = await fn.responder(a, [{ role: "user", content: `(Te llama ${l.nombre} en el grupo «${g.nombre}», en nombre del dueño. Lo último del grupo:\n${contexto})\n\n${pedido}` }]);
                    estado.escribiendo = null;
                    await guardar(g.id, { de: "agente", agente: a.id, texto: r2.texto, modelo: r2.modelo || "" });
                    if (!r2.tarea) await fn.ponerEstado(a.id, "libre", recortar(r2.texto, 40));
                } catch (err) {
                    estado.escribiendo = null;
                    await avisar(g.id, `${a.nombre} no pudo responder: ${err.message}`);
                    await fn.ponerEstado(a.id, "error", "No pude responder");
                }
            }

            // Pedido a otra área
            const pa = d.pedir_a_area;
            if (pa && otras.some(o => o.id === pa.area) && String(pa.pedido || "").trim()) {
                await entreAreas(areaLider, pa.area, String(pa.pedido).trim(), g);
            }
        } catch (err) {
            await avisar(g.id, "Error: " + err.message);
            if (l) await fn.ponerEstado(l.id, "error", "No pude responder");
        } finally {
            estado.escribiendo = null;
            estado.repintar?.();
            estado.ocupado = false;
            $("ofEnviar").disabled = false;
        }
    }

    /* ---------- Un área le escribe a otra (tú lo ves; el trabajo espera tu aprobación) ---------- */
    async function entreAreas(desde, hacia, pedido, origen) {
        const ld = fn.liderArea(desde), lh = fn.liderArea(hacia);
        if (!ld || !lh) { if (origen) await avisar(origen.id, `${fn.nombreArea(hacia)} no tiene líder activo; no le pude escribir.`); return null; }
        const ids = [desde, hacia].sort();
        const gid = `entre-${ids.join("-")}`;
        if (!estado.guardados.some(x => x.id === gid)) {
            estado.guardados.push({ id: gid, nombre: ids.map(fn.nombreArea).join(" ↔ "), tipo: "entre_areas", areas: ids, miembros: [] });
            await guardarGrupos().catch(() => {});
        }
        if (origen) await avisar(origen.id, `↪ ${ld.nombre} le escribió a ${fn.nombreArea(hacia)}. Lo ves en el grupo «${ids.map(fn.nombreArea).join(" ↔ ")}».`);
        await guardar(gid, { de: "agente", agente: ld.id, texto: `Para ${fn.nombreArea(hacia)}: ${pedido}` });

        // Historial de ese chat para que el otro líder tenga contexto
        let historial = [];
        if (!ctx.local) {
            try {
                const snap = await getDocs(query(collection(ctx.db, ...ruta(gid)), orderBy("creadoEn", "desc"), limit(10)));
                historial = snap.docs.map(x => x.data()).reverse();
            } catch { /* sin historial */ }
        } else historial = estado.localMsgs?.[gid] || [];
        const conversacion = comoMensajes(historial, 8);
        if (!conversacion.length || !conversacion[conversacion.length - 1].content.includes(pedido)) conversacion.push({ role: "user", content: `[${ld.nombre}] Para ${fn.nombreArea(hacia)}: ${pedido}` });
        else conversacion[conversacion.length - 1].role = "user";

        await fn.ponerEstado(lh.id, "trabajando", `Le contesto a ${fn.nombreArea(desde)}…`);
        const extra = [`CHAT ENTRE ÁREAS (el dueño lo ve). Eres ${lh.nombre}, líder del área ${fn.nombreArea(hacia)}. Te escribe ${ld.nombre}, líder de ${fn.nombreArea(desde)}.`,
            `Contéstale. Si su pedido implica trabajo de tu área, propónlo en "tarea": un objetivo concreto para tu área (qué se entrega). El trabajo NO empieza hasta que el dueño lo apruebe: no digas que ya lo hiciste. Si es solo una duda, respóndela y deja "tarea" vacío.`,
            `Devuelve SOLO JSON: {"respuesta": "...", "tarea": ""}`].join("\n");
        try {
            const r = await fn.llamarModelo(lh, conversacion, { json: true, extra });
            const d = leerJSON(r.texto);
            const respuesta = String(d.respuesta || r.texto || "").trim();
            await guardar(gid, { de: "agente", agente: lh.id, texto: respuesta, modelo: r.modelo || "" });
            const tarea = String(d.tarea || "").trim();
            if (tarea && !ctx.local && ctx.canEdit) {
                const datos = { objetivo: recortar(tarea, 400), estado: "por_aprobar", area: hacia, desde, chat: gid, plan: [], areas: [hacia],
                    detalle: `${ld.nombre}: ${recortar(pedido, 600)}\n${lh.nombre}: ${recortar(respuesta, 600)}`, creadoPor: ctx.currentUser?.email || "", creadoEn: serverTimestamp(), actualizadoEn: serverTimestamp() };
                await addDoc(collection(ctx.db, COL_TAREAS), datos);
                await avisar(gid, `📋 Quedó una solicitud para ${fn.nombreArea(hacia)} esperando tu aprobación en «Tareas del equipo»: ${recortar(tarea, 160)}`);
                await fn.recargarTareas();
                await fn.ponerEstado(lh.id, "esperando", "Una solicitud espera tu aprobación");
            } else await fn.ponerEstado(lh.id, "libre", recortar(respuesta, 40));
            return gid;
        } catch (err) {
            await avisar(gid, `${lh.nombre} no pudo contestar: ${err.message}`);
            await fn.ponerEstado(lh.id, "error", "No pude responder");
            return null;
        }
    }

    /* ---------- Crear y editar grupos ---------- */
    function abrirEditorGrupo(g = null) {
        estado.editando = g?.id || null;
        $("ofgTitulo").textContent = g ? "Editar grupo" : "Nuevo grupo";
        $("ofgNombre").value = g?.nombre || "";
        const pintarChecks = (cont, items, marcados) => {
            cont.innerHTML = "";
            items.forEach(([id, txt]) => {
                const l = document.createElement("label");
                l.innerHTML = `<input type="checkbox" value="${id}" ${marcados.includes(id) ? "checked" : ""}> <span></span>`;
                l.querySelector("span").textContent = txt;
                cont.appendChild(l);
            });
        };
        pintarChecks($("ofgAreas"), fn.areas().map(a => [a.id, `${a.nombre} (todo el área)`]), g?.areas || []);
        pintarChecks($("ofgAgentes"), ctx.agentes.map(a => [a.id, `${a.nombre} · ${a.rol} · ${fn.nombreArea(fn.areaDe(a))}`]), g?.miembros || []);
        $("ofgBorrar").hidden = !g;
        ctx.setMsg($("ofgMsg"), "");
        $("oficinaGrupoDialog").showModal();
    }
    async function guardarEditorGrupo() {
        const nombre = $("ofgNombre").value.trim();
        const areasSel = [...$("ofgAreas").querySelectorAll("input:checked")].map(i => i.value);
        const agentesSel = [...$("ofgAgentes").querySelectorAll("input:checked")].map(i => i.value);
        if (!nombre) { ctx.setMsg($("ofgMsg"), "Ponle un nombre al grupo.", "error"); return; }
        if (!areasSel.length && !agentesSel.length) { ctx.setMsg($("ofgMsg"), "Elige al menos un área o un agente.", "error"); return; }
        const id = estado.editando || nombre.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) + "-" + Math.random().toString(36).slice(2, 6);
        const g = { id, nombre, tipo: "grupo", areas: areasSel, miembros: agentesSel };
        estado.guardados = [...estado.guardados.filter(x => x.id !== id), g];
        try {
            await guardarGrupos();
            $("oficinaGrupoDialog").close();
            pintar();
            abrir(id);
        } catch (err) { ctx.setMsg($("ofgMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
    }
    async function borrarGrupo() {
        const id = estado.editando;
        if (!id || !confirm("¿Borrar este grupo? Los agentes no se borran.")) return;
        estado.guardados = estado.guardados.filter(x => x.id !== id);
        try { await guardarGrupos(); } catch (err) { ctx.setMsg($("ofgMsg"), "No se pudo borrar: " + (err.code || err.message), "error"); return; }
        $("oficinaGrupoDialog").close();
        if (estado.actual?.id === id) $("ofCerrarChat").click();
        pintar();
    }

    // Pestañas Personas | Grupos
    document.querySelectorAll("[data-of-tab]").forEach(b => b.addEventListener("click", () => {
        document.querySelectorAll("[data-of-tab]").forEach(x => { x.classList.toggle("is-on", x === b); x.setAttribute("aria-selected", x === b ? "true" : "false"); });
        const grupos = b.dataset.ofTab === "grupos";
        $("ofLista").hidden = grupos;
        $("ofGruposWrap").hidden = !grupos;
    }));
    $("ofNuevoGrupoBtn").hidden = !ctx.canEdit;
    $("ofNuevoGrupoBtn").addEventListener("click", () => abrirEditorGrupo(null));
    $("ofgForm").addEventListener("submit", (e) => { e.preventDefault(); guardarEditorGrupo(); });
    $("ofgCerrar").addEventListener("click", () => $("oficinaGrupoDialog").close());
    $("ofgCancelar").addEventListener("click", () => $("oficinaGrupoDialog").close());
    $("ofgBorrar").addEventListener("click", borrarGrupo);

    cargar();
    return {
        pintar, abrir, cerrar, enviar, avisar, entreAreas,
        editarActual: () => estado.actual && abrirEditorGrupo(estado.guardados.find(x => x.id === estado.actual.id)),
        get actual() { return estado.actual; },
        detener: () => estado.unsub?.()
    };
}
