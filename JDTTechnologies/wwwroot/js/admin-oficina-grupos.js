/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes: chats de grupo (como Teams)
   Archivo: wwwroot/js/admin-oficina-grupos.js (lo carga admin-oficina.js)

   - Cada área tiene su grupo (Contenido, IT…): le escribes al área y contesta su líder.
   - Puedes crear grupos con las áreas y agentes que quieras.
   - El líder puede llamar a alguien del grupo para que conteste o trabaje (el desarrollador y la
     especialista SEO crean sus tareas de verdad) y puede escribirle a otra área: esa conversación
     queda en el grupo «Área ↔ Área», que tú ves. Si implica trabajo, queda como solicitud en
     «Tareas del equipo» y solo arranca cuando la apruebas.
   - Todo eso lo hace el WORKER (cloudflare/conversaciones.js), no esta página: aquí solo se guarda tu
     mensaje y se crea el pedido. Si cierras la página, el worker termina igual.

   Datos (sin reglas nuevas de Firestore):
   - Oficina/chats                 -> { grupos: [{ id, nombre, tipo, areas, miembros }], ultimos: { id: {...} } }
   - Agentes/grupo-<id>/mensajes   -> mensajes del grupo (misma regla que los chats de cada agente)
   ============================================ */
import {
    collection, doc, setDoc, addDoc, onSnapshot, query, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { dibujarRetrato } from "./admin-oficina-escena.js";

const DOC_CHATS = ["Oficina", "chats"];
const ruta = (id) => ["Agentes", "grupo-" + id, "mensajes"];
const recortar = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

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

    // En vivo: el worker agrega el grupo «Área ↔ Área» y la vista previa del último mensaje.
    function cargar() {
        if (ctx.local) { estado.guardados = estado.local; pintar(); return; }
        estado.unsubLista = onSnapshot(doc(ctx.db, ...DOC_CHATS), (snap) => {
            const d = snap.exists() ? snap.data() : {};
            estado.guardados = Array.isArray(d.grupos) ? d.grupos : [];
            estado.ultimos = d.ultimos || {};
            pintar();
        }, (err) => console.warn("[oficina] grupos:", err.code || err.message));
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
            miembros(g).filter(fn.escribiendo).forEach(a => fn.pintarEscribiendo(lista, a));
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

    /* ---------- Escribir en un grupo: el worker hace que conteste el líder y llame a quien haga falta ---------- */
    async function enviar(texto) {
        const g = estado.actual;
        if (!g || !texto.trim() || estado.ocupado) return;
        if (!ctx.enrutadorOk) { await ctx.enrutadorListo; if (estado.ocupado) return; }
        if (ctx.local || !ctx.enrutadorOk) { await avisar(g.id, "Sin conexión con el worker: el grupo no puede contestar ahora."); return; }
        estado.ocupado = true;
        $("ofEnviar").disabled = true;
        try {
            await guardar(g.id, { de: "usuario", texto, autor: ctx.currentUser?.email || "" });
            await fn.seguirPedido({ tipo: "grupo", grupo: g.id });
        } catch (err) {
            fn.pintarMensaje($("ofMensajes"), "sistema", "No pude enviarlo: " + err.message);
        } finally {
            estado.ocupado = false;
            $("ofEnviar").disabled = false;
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
        pintar, abrir, cerrar, enviar, avisar,
        repintar: () => estado.repintar?.(),
        editarActual: () => estado.actual && abrirEditorGrupo(estado.guardados.find(x => x.id === estado.actual.id)),
        get actual() { return estado.actual; },
        detener: () => { estado.unsub?.(); estado.unsubLista?.(); }
    };
}
