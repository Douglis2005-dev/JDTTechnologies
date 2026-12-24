/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes: bandeja de aprobación
   Archivo: wwwroot/js/admin-oficina-bandeja.js

   Muestra las propuestas que el equipo produce solo (Firestore: Propuestas) y deja
   aprobarlas o rechazarlas. Aprobar -> el worker manda a GitHub Actions a renderizar
   y subir el Reel y el banner a jdt-contenido. Rechazar -> el motivo queda como lección.
   ============================================ */
import { collection, doc, onSnapshot, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { dibujarRetrato } from "./admin-oficina-escena.js";

const ESTADOS = {
    produciendo: { txt: "El equipo la está armando", clase: "trabajando" },
    validando: { txt: "Revisando con los scripts", clase: "trabajando" },
    reparando: { txt: "El equipo corrige lo que marcaron los scripts", clase: "trabajando" },
    previsualizando: { txt: "Generando el video de muestra", clase: "trabajando" },
    pendiente: { txt: "Lista para que la veas y apruebes", clase: "esperando" },
    publicando: { txt: "Subiendo al repositorio", clase: "trabajando" },
    renderizando: { txt: "Generando video y banner", clase: "trabajando" },
    publicada: { txt: "Publicada en el repositorio", clase: "libre" },
    rechazada: { txt: "Rechazada", clase: "rechazada" },
    descartada: { txt: "No pasó la validación", clase: "error" },
    error_render: { txt: "Falló el render", clase: "error" },
    error_previa: { txt: "No se pudo generar la muestra", clase: "error" },
    error_publicar: { txt: "No se pudo subir al repositorio", clase: "error" },
    error: { txt: "Falló la producción", clase: "error" }
};
// Estados en los que el progreso se muestra abierto por defecto.
const PROGRESO_ABIERTO = new Set(["cambio_en_curso", "cambio_probando", "cambio_aplicando", "cambio_error", "produciendo", "reparando", "validando", "previsualizando", "publicando", "renderizando", "error", "error_previa", "error_publicar", "descartada"]);
const TXT_PASO = { trabajando: "trabajando", hecho: "listo", error: "falló" };
const TIPOS = { util: "Útil · se guarda", detras: "Detrás de cámaras", venta: "Venta directa" };

// Estado real de la bandeja en texto plano, para el prompt del chat: así los agentes cuentan lo que de verdad pasa
// y no se inventan proyectos. Solo lo que está en Firestore (Propuestas): hoy en detalle y un resumen de antes.
export function resumenBandeja(ctx) {
    const lista = ctx.propuestas;
    if (!Array.isArray(lista)) return "No se pudo leer la bandeja de aprobación.";
    if (!lista.length) return "La bandeja de aprobación está vacía: no hay propuestas registradas.";
    const hoy = new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
    const dia = (v) => { const d = v?.toDate ? v.toDate() : new Date(v); return isNaN(d) ? "" : d.toLocaleDateString("es-CO", { timeZone: "America/Bogota" }); };
    const linea = (p) => {
        const partes = [fecha(p.creadaEn), TIPOS[p.tipo] || p.tipo, `«${p.tema?.titulo || "tema aún sin elegir"}»`,
            (ESTADOS[p.estado]?.txt || p.estado || "").toLowerCase()];
        if (p.nota) partes.push(`nota del revisor ${p.nota}/10`);
        if (p.estado === "produciendo" && p.etapa) partes.push(`etapa: ${p.etapa}`);
        if (/error|descartada/.test(p.estado || "") && p.error) partes.push(`error: ${String(p.error).slice(0, 120)}`);
        return "- " + partes.filter(Boolean).join(" · ");
    };
    const deHoy = lista.filter(p => dia(p.creadaEn) === hoy);
    const cuenta = (est) => lista.filter(p => p.estado === est).length;
    const out = [deHoy.length ? `Propuestas creadas hoy (${deHoy.length}):` : "Hoy todavía no se ha creado ninguna propuesta."];
    deHoy.slice(0, 8).forEach(p => out.push(linea(p)));
    const antes = lista.filter(p => dia(p.creadaEn) !== hoy).slice(0, 4);
    if (antes.length) { out.push("Últimas propuestas de días anteriores:"); antes.forEach(p => out.push(linea(p))); }
    if (ctx.ultimoTurno?.en) out.push(`Último turno automático (${fecha(ctx.ultimoTurno.en)}): ${ctx.ultimoTurno.iniciada ? "el equipo arrancó" : "no arrancó: " + (ctx.ultimoTurno.motivo || "sin motivo")}.`);
    const abiertos = (ctx.cambios || []).filter(c => /en_curso|probando|listo|aplicando/.test(c.estado));
    if (abiertos.length) out.push(`Cambios de código abiertos del desarrollador: ${abiertos.map(c => `«${String(c.pedido || "").slice(0, 60)}» (${(ESTADOS_CAMBIO[c.estado]?.txt || c.estado).toLowerCase()})`).join("; ")}.`);
    out.push(`En las últimas ${lista.length}: ${cuenta("pendiente")} esperan aprobación, ${cuenta("publicada")} publicadas, ${cuenta("rechazada")} rechazadas, ${lista.filter(p => /error|descartada/.test(p.estado || "")).length} con error.`);
    return out.join("\n");
}

export function iniciarBandeja(ctx) {
    const $ = ctx.$;
    const lista = $("ofBandeja");
    if (!lista) return { detener() {} };
    let filtro = "activas";

    $("ofProducirBtn").hidden = !ctx.canEdit;
    $("ofProducirBtn").addEventListener("click", () => producirAhora(ctx));
    const deFila = (id, ruta, espera) => $(id)?.addEventListener("click", async (ev) => {
        const msg = $("ofBandejaMsg"), b = ev.currentTarget;
        b.disabled = true; ctx.setMsg(msg, espera);
        try { ctx.setMsg(msg, (await api(ctx, ruta)).mensaje || "Listo.", "success"); }
        catch (err) { ctx.setMsg(msg, "No se pudo: " + err.message, "error"); }
        finally { b.disabled = false; }
    });
    deFila("ofReintentarTodas", "/fila/reintentar", "Poniendo las piezas en la fila…");
    deFila("ofFilaVaciar", "/fila/vaciar", "Vaciando la fila…");
    document.querySelectorAll("[data-of-filtro]").forEach(b => b.addEventListener("click", () => {
        filtro = b.dataset.ofFiltro;
        document.querySelectorAll("[data-of-filtro]").forEach(x => x.classList.toggle("is-on", x === b));
        pintar();
    }));

    let propuestas = [];
    const tarjetas = new Map();   // id -> { firma, nodo }: la tarjeta pintada y con qué datos se pintó
    // El usuario puede abrir o cerrar el progreso; se respeta aunque la tarjeta se vuelva a pintar.
    ctx.progresoAbierto = ctx.progresoAbierto || new Map();
    const reloj = setInterval(() => document.querySelectorAll("[data-of-desde]").forEach(n => { n.textContent = duracion(n.dataset.ofDesde); }), 1000);
    const pintar = () => {
        // Una propuesta rechazada sigue "activa" mientras el desarrollador trabaja en el código que la arregla.
        const visibles = propuestas.filter(p => filtro === "todas" ? true
            : filtro === "activas" ? !["publicada", "rechazada", "descartada"].includes(p.estado) || p.rechazo?.estado === "por_analizar" || cambiosDe(ctx, p.id).some(abierto)
            : p.estado === filtro);
        // Solo se rehace la tarjeta que cambió, y en su sitio: antes se borraba toda la bandeja en cada avance del equipo
        // (cada minuto), así que se cerraba lo que tenías abierto, se perdía el motivo que estabas escribiendo y el video se detenía.
        const deseadas = visibles.map(p => {
            const firma = JSON.stringify([p, cambiosDe(ctx, p.id), !!ctx.canEdit]);
            const previa = tarjetas.get(p.id);
            if (previa && previa.firma === firma) return previa.nodo;
            const nodo = tarjeta(ctx, p);
            nodo.dataset.ofId = p.id;
            if (previa) pasarEstado(previa.nodo, nodo);
            tarjetas.set(p.id, { firma, nodo });
            return nodo;
        });
        deseadas.forEach((nodo, i) => {
            const actual = lista.children[i];
            if (actual === nodo) return;
            if (actual && actual.dataset.ofId === nodo.dataset.ofId) lista.replaceChild(nodo, actual);   // la misma propuesta, con datos nuevos
            else lista.insertBefore(nodo, actual || null);
        });
        while (lista.children.length > deseadas.length) lista.lastElementChild.remove();
        const vivas = new Set(visibles.map(p => p.id));
        for (const id of [...tarjetas.keys()]) if (!vivas.has(id)) tarjetas.delete(id);
        $("ofBandejaVacio").hidden = visibles.length > 0;
        const pend = propuestas.filter(p => p.estado === "pendiente" || cambiosDe(ctx, p.id).some(c => c.estado === "cambio_listo")).length;
        $("ofBandejaPend").textContent = pend;
        $("ofBandejaPend").hidden = pend === 0;
        const enError = propuestas.filter(puedeIrEnFila).length, todas = $("ofReintentarTodas");
        if (todas) { todas.hidden = !ctx.canEdit || !enError; todas.textContent = `Reintentar todas (${enError})`; }
    };

    if (ctx.local) {
        $("ofBandejaVacio").textContent = "La bandeja necesita Firestore (reglas de la colección Propuestas).";
        return { detener() {} };
    }
    // Los cambios de código del desarrollador viven en la misma colección (clase "cambio"): los que salen de una
    // propuesta (rechazo o script que falló) se ven dentro de esa propuesta; los demás, como tareas del equipo.
    // 80 y no 40: los cambios de código viven en la misma colección y, con varios rechazos, empujaban fuera a propuestas pendientes.
    const q = query(collection(ctx.db, "Propuestas"), orderBy("creadaEn", "desc"), limit(80));
    const unsub = onSnapshot(q, (snap) => {
        const todos = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        propuestas = todos.filter(p => p.clase !== "cambio");
        ctx.propuestas = propuestas;   // el chat la usa para contar el estado real (resumenBandeja)
        ctx.cambios = todos.filter(p => p.clase === "cambio");
        pintar();
        pintarCambios(ctx);
    }, (err) => {
        $("ofBandejaVacio").hidden = false;
        $("ofBandejaVacio").textContent = "No se pudo leer la bandeja (" + (err.code || err.message) + "). Revisa las reglas de Firestore para Propuestas.";
    });
    const unsubTurno = escucharTurno(ctx);
    return { detener() { unsub(); unsubTurno(); clearInterval(reloj); } };
}

/** Las piezas en error que el equipo puede retomar (misma regla que cloudflare/fila.js) y que todavía no están en la fila. */
const puedeIrEnFila = (p) => ["error", "error_previa"].includes(p.estado) && !p.esperaIT && !p.enFila && !!(p.etapa || (p.guion && p.banner));

/** «3 piezas en la fila…»: cuántas esperan y por qué no han seguido. */
export function textoFila(prod, ahora = Date.now()) {
    const n = (prod.fila || []).length;
    if (!n) return "";
    const hasta = prod.filaEspera?.toDate ? prod.filaEspera.toDate() : prod.filaEspera ? new Date(prod.filaEspera) : null;
    const espera = hasta && hasta.getTime() > ahora + 3 * 60000 ? ` Los modelos se quedaron sin cuota: vuelve a intentar a las ${hasta.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" })}`.replace(/\.?$/, ".")
        : prod.enCurso ? " Sigue cuando el equipo termine la pieza en curso." : " Empieza en el próximo turno.";
    return `${n === 1 ? "1 pieza en la fila" : n + " piezas en la fila"} de reintentos.${espera}`;
}
function pintarFila(ctx, prod) {
    const caja = ctx.$("ofFila"), t = textoFila(prod);
    if (!caja) return;
    caja.hidden = !t; ctx.$("ofFilaTxt").textContent = t; ctx.$("ofFilaVaciar").hidden = !ctx.canEdit;
}

// Último turno automático (Oficina/produccion.ultimoHorario, lo escribe el worker): así se ve si el horario
// arrancó al equipo o por qué se lo saltó, sin adivinar.
function escucharTurno(ctx) {
    const cab = ctx.$("ofBandejaHorario");
    if (!cab) return () => {};
    let nodo = document.getElementById("ofBandejaTurno");
    if (!nodo) { nodo = el("small", "of-turno"); nodo.id = "ofBandejaTurno"; nodo.hidden = true; cab.after(nodo); }
    return onSnapshot(doc(ctx.db, "Oficina", "produccion"), (snap) => {
        const u = snap.data()?.ultimoHorario;
        pintarFila(ctx, snap.data() || {});
        ctx.ultimoTurno = u || null;
        if (!u?.en) { nodo.hidden = true; return; }
        const cuando = fecha(u.en);
        nodo.textContent = u.iniciada
            ? `Último turno automático: ${cuando}, el equipo arrancó.`
            : `Último turno automático: ${cuando}, no arrancó (${u.motivo || "sin motivo registrado"}).`;
        nodo.classList.toggle("is-error", !u.iniciada);
        nodo.hidden = false;
    }, () => { nodo.hidden = true; });
}

export async function api(ctx, ruta, body) {
    const token = await ctx.currentUser.getIdToken();
    const r = await fetch(ctx.config.endpoint.replace(/\/$/, "") + ruta, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body || {})
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
    return d;
}

async function producirAhora(ctx) {
    const btn = ctx.$("ofProducirBtn"), msg = ctx.$("ofBandejaMsg");
    btn.disabled = true;
    ctx.setMsg(msg, "Enviando la solicitud…");
    try {
        // El worker solo deja la solicitud; el turno de cada minuto arranca al equipo en segundo plano.
        const r = await api(ctx, "/producir");
        ctx.setMsg(msg, r.mensaje || (r.encolado ? "Listo: el equipo empieza en menos de un minuto." : "No se pudo encolar."), r.encolado ? "success" : "");
    } catch (err) {
        ctx.setMsg(msg, "No se pudo producir: " + err.message, "error");
    } finally { btn.disabled = false; }
}

/** Lo que el dueño tenía abierto o escrito en una tarjeta pasa a la tarjeta nueva cuando cambian sus datos. */
function pasarEstado(viejo, nuevo) {
    const dv = viejo.querySelectorAll("details"), dn = nuevo.querySelectorAll("details");
    dv.forEach((d, i) => { if (dn[i] && dn[i].className === d.className) dn[i].open = d.open; });
    const tv = viejo.querySelectorAll("textarea"), tn = nuevo.querySelectorAll("textarea");
    tv.forEach((t, i) => {
        if (!tn[i] || !t.value) return;
        tn[i].value = t.value;
        const caja = tn[i].closest(".of-rechazo");
        if (caja) caja.hidden = false;
        if (document.activeElement === t) { tn[i].focus(); tn[i].setSelectionRange(t.selectionStart, t.selectionEnd); }
    });
    const vv = viejo.querySelector("video"), vn = nuevo.querySelector("video");
    if (vv && vn && vv.currentSrc && vn.src === vv.src) { vn.currentTime = vv.currentTime; if (!vv.paused) vn.play().catch(() => {}); }
}

function tarjeta(ctx, p) {
    const art = tarjetaPropuesta(ctx, p);
    // Lo que el desarrollador hace en el código por esta propuesta (rechazo o script que falló), con su propio progreso.
    const cambios = cambiosDe(ctx, p.id);
    if (cambios.length) {
        const caja = el("div", "of-prop-cambios");
        cambios.slice(0, 3).forEach(c => caja.appendChild(tarjetaCambio(ctx, c, true)));
        art.appendChild(caja);
    }
    return art;
}

function tarjetaPropuesta(ctx, p) {
    const est = { ...(ESTADOS[p.estado] || { txt: p.estado, clase: "" }) };
    if (p.pausada && p.estado === "produciendo") { est.txt = "En pausa"; est.clase = "esperando"; }
    const art = document.createElement("article");
    art.className = "of-prop of-prop-" + (p.estado || "");

    // Encabezado
    const head = el("header", "of-prop-head");
    const titulos = el("div", "of-prop-titulos");
    titulos.append(el("small", "", [TIPOS[p.tipo] || p.tipo, p.creadaEn && fecha(p.creadaEn)].filter(Boolean).join(" · ")), el("h3", "", p.tema?.titulo || (p.estado === "produciendo" ? "Eligiendo el tema…" : "Propuesta")));
    const lado = el("div", "of-prop-lado");
    if (p.nota) {
        const n = el("span", "of-nota" + (p.nota >= 8 ? " is-alta" : p.nota < 7 ? " is-baja" : ""), String(p.nota));
        n.title = "Nota del revisor (1 a 10)";
        lado.appendChild(n);
    }
    const pill = el("span", "of-pill of-pill-" + est.clase, est.txt);
    lado.appendChild(pill);
    head.append(titulos, lado);
    art.appendChild(head);

    if (p.guion?.concepto) art.appendChild(el("p", "of-prop-concepto", p.guion.concepto));
    if (Array.isArray(p.progreso) && p.progreso.length) art.appendChild(lineaProgreso(ctx, p));
    else if (p.estado === "produciendo") art.appendChild(el("p", "of-prop-concepto", "El equipo está arrancando…"));


    // Vista previa real: el video y el banner ya generados, para verlos antes de aprobar
    if (p.previa?.video) art.appendChild(nodoMuestra(p.previa));

    // Cuerpo: guion del Reel y banner
    const cuerpo = el("div", "of-prop-cuerpo");
    const reel = el("section", "of-prop-reel");
    reel.appendChild(el("h4", "", "Reel"));
    const ol = el("ol", "of-escenas");
    (p.guion?.escenas || []).forEach(e => {
        const li = document.createElement("li");
        li.appendChild(el("span", "of-escena-tipo", e.tipo + (e.look && e.look !== "oscuro" ? " · " + e.look : "")));
        const vis = e.texto || (e.frases || e.palabras || e.etiquetas || e.lineas || []).join(" · ") || e.valor || "";
        if (vis) li.appendChild(el("b", "", vis.replace(/\*/g, "")));
        if (e.voz) li.appendChild(el("i", "", e.voz));
        ol.appendChild(li);
    });
    reel.appendChild(ol);
    if (p.caption) reel.appendChild(detalles("Caption del Reel", p.caption));
    cuerpo.appendChild(reel);

    const ban = el("section", "of-prop-banner");
    ban.appendChild(el("h4", "", "Banner" + (p.banner_tema?.titulo ? " · " + p.banner_tema.titulo : "")));
    const maqueta = el("div", "of-maqueta");
    const t = el("div", "of-maqueta-titulo");
    String(p.banner?.titulo || "").split(/(\*[^*]+\*)/).forEach(parte => {
        if (/^\*[^*]+\*$/.test(parte)) t.appendChild(el("mark", "", parte.slice(1, -1)));
        else if (parte) t.appendChild(document.createTextNode(parte));
    });
    maqueta.appendChild(el("span", "of-maqueta-marca", p.banner?.etiqueta || "JDT TECHNOLOGICS"));
    maqueta.appendChild(t);
    if (p.banner?.subtitulo) maqueta.appendChild(el("p", "", p.banner.subtitulo));
    const ul = el("ul", "");
    (p.banner?.puntos || []).forEach(x => ul.appendChild(el("li", "", x)));
    maqueta.appendChild(ul);
    maqueta.appendChild(el("span", "of-maqueta-cta", p.banner?.cta || "Hablemos de tu proyecto"));
    ban.appendChild(maqueta);
    if (p.caption_banner) ban.appendChild(detalles("Caption del banner", p.caption_banner));
    cuerpo.appendChild(ban);
    if (p.previa?.video) {
        const plegable = el("details", "of-prop-plegable");
        plegable.append(el("summary", "of-prop-guion-toggle", "Ver guion, captions y textos del banner"), cuerpo);
        art.appendChild(plegable);
    } else if (p.guion?.escenas?.length || p.banner?.titulo) art.appendChild(cuerpo);   // mientras el equipo redacta, todavía no hay nada que mostrar

    // Quién hizo qué
    if (p.agentes && Object.keys(p.agentes).length) {
        const quien = el("p", "of-prop-quien");
        quien.textContent = Object.values(p.agentes).join("  ·  ");
        art.appendChild(quien);
    }
    if (p.revision?.fuertes?.length) art.appendChild(el("p", "of-prop-revision", "Revisor: " + p.revision.fuertes.join(" · ")));

    // Errores, enlaces y acciones
    if (["error_render", "error_previa", "error_publicar", "descartada", "error"].includes(p.estado) && (p.error || p.errores?.length)) {
        art.appendChild(detalles("Detalle del error", p.error || p.errores.join("\n"), true));
    }
    if (p.estado === "validando" && p.reparaciones) art.appendChild(el("p", "of-prop-nota", `El equipo ya corrigió ${p.reparaciones} vez(es) lo que marcaron los scripts.`));
    if (p.pausada) art.appendChild(el("p", "of-prop-nota", "⏸ En pausa: el equipo no avanza hasta que le des «Continuar»."));
    if (p.estado === "rechazada" && p.motivo) art.appendChild(el("p", "of-prop-nota", "Tu motivo: " + p.motivo));
    // Rechazo con motivo: el jefe lo analiza y reparte la corrección; la misma propuesta vuelve a tu bandeja corregida.
    if (p.rechazo?.estado === "por_analizar" && p.estado === "rechazada") art.appendChild(el("p", "of-prop-nota", "El jefe va a analizar tu rechazo y repartir la corrección a quien le toca."));
    if ((p.rechazo?.analisis && p.estado !== "rechazada") || p.rechazo?.estado === "delegado") {
        const asignado = Object.values(p.rechazo.asignado || {}).map(x => `${x.agente}: ${x.tarea}`).join("\n");
        art.appendChild(detalles(p.estado === "rechazada" ? "Tu rechazo: solo era de código" : "Corrección de tu rechazo",
            [`Tu motivo: ${p.rechazo.motivo || p.motivo || ""}`, p.rechazo.analisis && `Análisis del jefe: ${p.rechazo.analisis}`, asignado && `Reparto:\n${asignado}`].filter(Boolean).join("\n\n"), false));
    }

    const acciones = el("footer", "of-prop-acciones");
    if (p.estado === "publicada" && p.archivos) {
        acciones.append(enlace("Ver video", p.archivos.video), enlace("Ver banner", p.archivos.banner), enlace("Guion", p.archivos.guion));
        if (p.voz) acciones.appendChild(el("small", "", "Voz: " + p.voz));
    }
    if (p.ejecucion && p.estado !== "publicada") acciones.appendChild(enlace("Ver ejecución en GitHub", p.ejecucion));
    if (ctx.canEdit && (p.estado === "pendiente" || p.estado === "error_publicar")) {
        const msg = el("p", "adm-msg");
        const rechazo = el("div", "of-rechazo");
        rechazo.hidden = true;
        const motivo = document.createElement("textarea");
        motivo.rows = 2; motivo.maxLength = 500;
        motivo.placeholder = "¿Qué no te gustó? El jefe lo analiza y le pasa la corrección a quien le toca (sin motivo, solo se rechaza)";
        const confirmar = boton("Rechazar", "adm-btn adm-btn-ghost of-peligro");
        rechazo.append(motivo, confirmar);

        const aprobarBtn = boton(p.estado === "error_publicar" ? "Reintentar subida" : "Aprobar y subir al repositorio", "adm-btn adm-btn-primary");
        const rechazarBtn = boton("Rechazar…", "adm-btn adm-btn-ghost");
        aprobarBtn.addEventListener("click", async () => {
            aprobarBtn.disabled = rechazarBtn.disabled = true;
            ctx.setMsg(msg, "Subiendo a jdt-contenido los mismos archivos que viste…");
            try { await api(ctx, `/propuestas/${p.id}/aprobar`); ctx.setMsg(msg, ""); }
            catch (err) { ctx.setMsg(msg, "No se pudo aprobar: " + err.message, "error"); aprobarBtn.disabled = rechazarBtn.disabled = false; }
        });
        rechazarBtn.addEventListener("click", () => { rechazo.hidden = !rechazo.hidden; if (!rechazo.hidden) motivo.focus(); });
        confirmar.addEventListener("click", async () => {
            confirmar.disabled = true;
            try { await api(ctx, `/propuestas/${p.id}/rechazar`, { motivo: motivo.value }); }
            catch (err) { ctx.setMsg(msg, "No se pudo rechazar: " + err.message, "error"); confirmar.disabled = false; }
        });
        acciones.append(aprobarBtn, rechazarBtn);
        botonEliminarPropuesta(ctx, p, acciones, msg);
        art.append(acciones, rechazo, msg);
        return art;
    }
    // Reintentar: una pieza en error o que lleva rato sin avanzar vuelve a intentarlo (sin guion ni banner, el equipo empieza otra).
    // Eliminar: la quita de la bandeja (lo ya publicado en el repositorio no se toca).
    if (ctx.canEdit) {
        const msg = el("p", "adm-msg");
        const trabada = ESPERA_GITHUB.has(p.estado) && minutosDesdeFecha(p.actualizadaEn) >= 3;
        if (p.enFila && /^error/.test(p.estado || "")) acciones.appendChild(el("small", "of-fila", "En la fila: el equipo la retoma cuando le toque."));
        else if (/^(error|descartada$)/.test(p.estado || "") && !p.esperaIT || trabada) {
            const b = botonIcono("reintentar", "Reintentar", "of-ico-primario");
            b.addEventListener("click", async () => {
                b.disabled = true;
                ctx.setMsg(msg, p.guion && p.banner ? "Enviando la pieza otra vez a GitHub…" : "Empezando otra pieza…");
                try { const r = await api(ctx, `/propuestas/${p.id}/reintentar`); ctx.setMsg(msg, r.mensaje || "", r.mensaje ? "success" : ""); }
                catch (err) { ctx.setMsg(msg, "No se pudo reintentar: " + err.message, "error"); b.disabled = false; }
            });
            acciones.appendChild(b);
        }
        if (p.estado === "produciendo") botonPausa(ctx, `/propuestas/${p.id}`, p.pausada, acciones, msg);
        botonEliminarPropuesta(ctx, p, acciones, msg);
        art.append(acciones, msg);
        return art;
    }
    if (acciones.children.length) art.appendChild(acciones);
    return art;
}

const ESPERA_GITHUB = new Set(["produciendo", "validando", "previsualizando", "publicando"]);
function minutosDesdeFecha(f) {
    const ms = f?.toMillis ? f.toMillis() : f?.seconds ? f.seconds * 1000 : f ? new Date(f).getTime() : 0;
    return ms ? (Date.now() - ms) / 60000 : 0;
}

/** «Eliminar» una ejecución de la bandeja: pide confirmación y la borra (lo ya publicado en el repositorio se queda). */
/** «Pausar» / «Continuar»: el trabajo se queda quieto (sin gastar modelos) hasta que se retome donde iba. */
function botonPausa(ctx, base, pausada, acciones, msg) {
    if (!ctx.canEdit) return;
    const b = botonIcono(pausada ? "continuar" : "pausar", pausada ? "Continuar" : "Pausar");
    b.addEventListener("click", async () => {
        b.disabled = true; ctx.setMsg(msg, pausada ? "Retomando…" : "Pausando…");
        try { await api(ctx, `${base}/${pausada ? "continuar" : "pausar"}`); ctx.setMsg(msg, ""); }
        catch (err) { ctx.setMsg(msg, "No se pudo: " + err.message, "error"); b.disabled = false; }
    });
    acciones.appendChild(b);
}

function botonEliminarPropuesta(ctx, p, acciones, msg) {
    if (!ctx.canEdit) return;
    const b = botonIcono("eliminar", "Eliminar", "of-peligro");
    b.addEventListener("click", async () => {
        const aviso = p.estado === "publicada" ? "¿Quitar esta pieza de la bandeja? Lo que ya está en el repositorio se queda."
            : ESPERA_GITHUB.has(p.estado) ? "¿Eliminar esta ejecución? El equipo la deja y GitHub puede seguir un rato con ella, pero su resultado se descarta."
            : "¿Eliminar esta ejecución de la bandeja? No se puede deshacer.";
        if (!confirm(aviso)) return;
        b.disabled = true; ctx.setMsg(msg, "Eliminando…");
        try { await api(ctx, `/propuestas/${p.id}/borrar`); ctx.setMsg(msg, ""); }
        catch (err) { ctx.setMsg(msg, "No se pudo eliminar: " + err.message, "error"); b.disabled = false; }
    });
    acciones.appendChild(b);
}

/** Línea de tiempo por agente, igual que en las tareas de equipo: quién, qué paso, con qué modelo, cuánto tardó. */
function lineaProgreso(ctx, p) {
    const pasos = p.progreso;
    const hechos = pasos.filter(x => x.estado === "hecho").length;
    const activo = pasos.find(x => x.estado === "trabajando");
    const det = el("details", "of-prop-progreso");
    det.open = ctx.progresoAbierto.has(p.id) ? ctx.progresoAbierto.get(p.id) : PROGRESO_ABIERTO.has(p.estado);
    det.addEventListener("toggle", () => ctx.progresoAbierto.set(p.id, det.open));

    const sum = el("summary", "of-prop-progreso-sum");
    sum.append(el("b", "", "Progreso del equipo"),
        el("small", "", activo ? `Ahora: ${activo.agente} · ${activo.paso}` : `${hechos} de ${pasos.length} pasos listos`));
    det.appendChild(sum);

    const barra = el("div", "of-progreso" + (activo ? " is-vivo" : ""));
    barra.innerHTML = "<i></i>";
    barra.firstChild.style.width = Math.max(6, Math.round(hechos / pasos.length * 100)) + "%";
    det.appendChild(barra);

    const ol = el("ol", "of-linea");
    pasos.forEach(x => {
        const a = (ctx.agentes || []).find(g => g.id === x.agenteId) || (ctx.agentes || []).find(g => g.nombre === x.agente);
        const li = el("li", "of-paso of-paso-" + (x.estado || "pendiente"));
        li.style.setProperty("--c", a?.color || "#94A3B8");
        const av = document.createElement("canvas"); av.width = av.height = 32; av.className = "of-paso-avatar";
        if (a) dibujarRetrato(av, a); else pintarIniciales(av, x.agente);
        const cuerpo = el("div");
        const h = el("div", "of-paso-head");
        const est = el("em", "", TXT_PASO[x.estado] || x.estado || "");
        if (x.modelo) est.textContent += " · " + nombreModelo(ctx, x.modelo);
        const t = el("em", "of-paso-tiempo");
        if (x.estado === "trabajando" && x.inicio) { t.dataset.ofDesde = x.inicio; t.textContent = duracion(x.inicio); }
        else if (x.inicio && x.fin) t.textContent = duracion(x.inicio, x.fin);
        h.append(el("strong", "", x.agente || x.rol || "?"), est, t);
        cuerpo.append(h, el("span", "of-paso-tarea", x.paso || ""));
        if (x.detalle) cuerpo.appendChild(el("p", "", x.detalle));
        li.append(av, cuerpo);
        ol.appendChild(li);
    });
    det.appendChild(ol);
    return det;
}
function nombreModelo(ctx, id) {
    const [base, resto] = String(id).split(/\s(.*)/);
    const m = (ctx.config?.modelos || []).find(x => x.id === base || x.modelo === base);
    return (m?.nombre || base.split("/").pop()) + (resto ? " " + resto : "");
}
function pintarIniciales(canvas, nombre) {
    const g = canvas.getContext("2d");
    g.fillStyle = nombre === "GitHub" ? "#24292f" : nombre === "Tú" ? "#b45309" : "#334155";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#fff"; g.font = "bold 14px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(nombre === "GitHub" ? "GH" : (nombre || "?").slice(0, 2), canvas.width / 2, canvas.height / 2 + 1);
}
function duracion(desde, hasta) {
    const ms = (hasta ? new Date(hasta) : new Date()) - new Date(desde);
    if (!(ms >= 0)) return "";
    const s = Math.round(ms / 1000);
    return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min`;
}

/* ---------- Cambios de código (agente desarrollador) ---------- */
const ESTADOS_CAMBIO = {
    cambio_en_curso: { txt: "En trabajo", clase: "trabajando" },
    cambio_probando: { txt: "Probando en GitHub", clase: "trabajando" },
    cambio_listo: { txt: "Listo para que lo revises", clase: "esperando" },
    cambio_mostrado: { txt: "Muestra lista", clase: "esperando" },
    cambio_aplicando: { txt: "Pasando a main", clase: "trabajando" },
    cambio_aplicado: { txt: "Aplicado en main", clase: "libre" },
    cambio_rechazado: { txt: "Rechazado", clase: "rechazada" },
    cambio_descartado: { txt: "No hacía falta tocar código", clase: "libre" },
    cambio_error: { txt: "No se pudo", clase: "error" }
};
const ORIGEN_CAMBIO = { chat: "Lo pediste en el chat", manual: "Pedido tuyo", rechazo: "Por un rechazo", error: "Falló un script", tendencias: "Tendencias de la semana" };
const REPO_CONTENIDO = "https://github.com/Douglis2005-dev/jdt-contenido";
const REPO_WEB = "https://github.com/Douglis2005-dev/JDTTechnologies";
const repoDe = (c) => c.destino === "repo" ? `https://github.com/${c.repoCfg?.repo || ""}` : c.destino === "web" ? REPO_WEB : REPO_CONTENIDO;
const ramaBase = (c) => c.destino === "repo" ? (c.repoCfg?.rama || "main") : "main";

/** Una línea por cambio de código, para el estado real que ven los agentes en el chat. */
export function lineasCambios(ctx, n = 6) {
    return (ctx.cambios || []).slice(0, n).map(c => `- ${c.destino === "web" ? "[SEO de la página] " : ""}«${String(c.pedido || "").slice(0, 80)}» (${ORIGEN_CAMBIO[c.origen] || c.origen}): ${(ESTADOS_CAMBIO[c.estado]?.txt || c.estado || "").toLowerCase()}`);
}

const abierto = (c) => /en_curso|probando|listo|aplicando/.test(c.estado || "");
/** Cambios de código ligados a una propuesta, el más nuevo primero. */
function cambiosDe(ctx, propuestaId) {
    return propuestaId ? (ctx.cambios || []).filter(c => c.propuestaId === propuestaId) : [];
}

/** Los cambios que no vienen de una propuesta (pedidos en el chat del desarrollador o por tendencias) son tareas del equipo. */
function pintarCambios(ctx) {
    const cont = ctx.$("ofCambios");
    if (!cont) return;
    const ids = new Set((ctx.propuestas || []).map(p => p.id));
    const lista = (ctx.cambios || []).filter(c => !c.propuestaId || !ids.has(c.propuestaId));
    ctx.cambiosTarea = lista;
    ctx.repintarCambios = () => pintarCambios(ctx);
    // Lo abierto o escrito en una tarjeta de cambio se conserva al repintar (el motivo de un rechazo, el diff desplegado).
    const antes = new Map([...cont.children].filter(n => n.dataset?.ofId).map(n => [n.dataset.ofId, n]));
    cont.innerHTML = "";
    const visibles = lista.filter(c => pasaFiltroTarea(ctx, c.estado));
    visibles.slice(0, 15).forEach(c => {
        const nodo = tarjetaCambio(ctx, c);
        nodo.dataset.ofId = c.id;
        if (antes.has(c.id)) pasarEstado(antes.get(c.id), nodo);
        cont.appendChild(nodo);
    });
    ctx.cambiosVisibles = visibles.length;
    ctx.actualizarVacioTareas?.();
    const pend = lista.filter(c => c.estado === "cambio_listo").length;
    ctx.$("ofCambiosPend").textContent = pend;
    ctx.$("ofCambiosPend").hidden = pend === 0;
}

/** Video y banner generados (vista previa de una propuesta o muestra de un cambio de código). */
/** Lo mismo que ven y oyen los agentes: medidas de la voz, escenas y alertas, más la hoja de contacto del Reel. */
function nodoInforme(inf) {
    const d = document.createElement("details");
    d.className = "of-informe";
    const graves = inf.graves?.length || 0, avisos = inf.avisos?.length || 0;
    const s = document.createElement("summary");
    s.textContent = "Informe de inspección · " + (graves ? `${graves} fallo${graves > 1 ? "s" : ""} grave${graves > 1 ? "s" : ""}` : avisos ? `${avisos} aviso${avisos > 1 ? "s" : ""}` : "sin alertas");
    if (graves) s.classList.add("of-informe-grave"); else if (avisos) s.classList.add("of-informe-aviso");
    d.appendChild(s);
    d.appendChild(el("p", "of-informe-nota", "Es el mismo informe que reciben Tomás, Sofi y el desarrollador para corregir lo que no pueden ver ni oír."));
    for (const g of inf.graves || []) d.appendChild(el("p", "of-informe-item of-informe-grave", "⛔ " + g));
    for (const a of inf.avisos || []) d.appendChild(el("p", "of-informe-item of-informe-aviso", "⚠ " + a));
    const pre = document.createElement("pre");
    pre.className = "of-informe-texto";
    pre.textContent = inf.resumen || "";
    d.appendChild(pre);
    if (inf.hoja) {
        const img = document.createElement("img");
        img.src = inf.hoja; img.alt = "Hoja de contacto: dos cuadros por escena"; img.loading = "lazy"; img.className = "of-informe-hoja";
        d.appendChild(img);
    }
    return d;
}

/** Lo que vio el revisor visual en el video y el banner terminados. */
function nodoVisual(v) {
    if (v.sinRevisar) return el("p", "of-informe-item of-informe-aviso", "👁 Sin revisión visual: " + v.sinRevisar);
    const d = document.createElement("details");
    d.className = "of-informe";
    const graves = (v.problemas || []).filter(x => x.grave).length;
    d.open = graves > 0;
    const s = document.createElement("summary");
    s.textContent = `Revisión visual · ${v.nota}/10 · ` + (graves ? `${graves} fallo${graves > 1 ? "s" : ""} grave${graves > 1 ? "s" : ""}` : "sin fallos graves");
    if (graves) s.classList.add("of-informe-grave");
    d.appendChild(s);
    for (const x of v.problemas || []) d.appendChild(el("p", "of-informe-item " + (x.grave ? "of-informe-grave" : "of-informe-aviso"),
        `${x.grave ? "⛔" : "⚠"} ${x.pieza === "banner" ? "Banner" : x.escena ? "Escena " + x.escena : "Reel"}: ${x.que}`));
    if (v.bien) d.appendChild(el("p", "of-informe-nota", "Lo mejor: " + v.bien));
    return d;
}

function nodoMuestra(m, titulo = "") {
    const caja = el("div", "of-muestra-caja");
    if (titulo) caja.appendChild(el("p", "of-muestra-titulo", titulo));
    const muestra = el("div", "of-muestra");
    if (m.video) {
        const video = document.createElement("video");
        video.controls = true; video.preload = "metadata"; video.playsInline = true;
        video.src = m.video;
        const figV = el("figure", "of-muestra-video"); figV.append(video, el("figcaption", "", `Reel${m.duracion ? " · " + Math.round(m.duracion) + " s" : ""} · ${m.voz || ""}`));
        // Respaldo si el navegador no reproduce el archivo directo de GitHub
        video.addEventListener("error", () => figV.appendChild(enlace("Abrir el video en otra pestaña", m.video)));
        muestra.appendChild(figV);
    }
    if (m.banner) {
        const img = document.createElement("img");
        img.src = m.banner; img.alt = "Banner generado"; img.loading = "lazy";
        const figB = el("figure", "of-muestra-banner"); figB.append(img, el("figcaption", "", "Banner" + (m.estiloBanner ? " · estilo " + m.estiloBanner : "")));
        muestra.appendChild(figB);
    }
    caja.appendChild(muestra);
    if (m.audio) {
        const audio = document.createElement("audio");
        audio.controls = true; audio.preload = "metadata"; audio.src = m.audio;
        const figA = el("figure", "of-muestra-audio"); figA.append(audio, el("figcaption", "", "Solo la voz · " + (m.voz || "")));
        audio.addEventListener("error", () => figA.appendChild(enlace("Abrir el audio en otra pestaña", m.audio)));
        caja.appendChild(figA);
    }
    if (m.visual) caja.appendChild(nodoVisual(m.visual));
    if (m.informe?.resumen) caja.appendChild(nodoInforme(m.informe));
    return caja;
}

function tarjetaCambio(ctx, c, anidado = false) {
    const est = { ...(ESTADOS_CAMBIO[c.estado] || { txt: c.estado, clase: "" }) };
    if (c.estado === "cambio_en_curso") {
        const ag = c.destino === "repo" ? (ctx.agentes || []).find(a => a.id === c.agenteId) : (ctx.agentes || []).find(a => c.destino === "web" ? (a.id === "seo" || /\bseo\b/i.test(a.rol || "")) : (a.id === "desarrollador" || /desarroll/i.test(a.rol || "")));
        est.txt = c.pausada ? "En pausa" : `${ag?.nombre || (c.destino === "web" ? "SEO" : c.destino === "repo" ? "El agente" : "El desarrollador")} está trabajando`;
        if (c.pausada) est.clase = "esperando";
    }
    const art = el(anidado ? "section" : "article", (anidado ? "of-cambio of-cambio-anidado " : "of-prop of-cambio ") + "of-prop-" + (c.estado || ""));
    const head = el("header", "of-prop-head");
    const titulos = el("div", "of-prop-titulos");
    const quien = c.destino === "repo" ? ((ctx.agentes || []).find(a => a.id === c.agenteId)?.nombre || "El agente") : c.destino === "web" ? ((ctx.agentes || []).find(a => a.id === "seo" || /\bseo\b/i.test(a.rol || ""))?.nombre || "SEO")
        : (ctx.agentes || []).find(a => a.id === "desarrollador" || /desarroll/i.test(a.rol || ""))?.nombre || "El desarrollador";
    const sello = c.destino === "web" ? "IT · SEO de la página" : c.destino === "repo" ? `Repositorio · ${c.repoCfg?.repo || ""}` : "";
    titulos.append(el("small", "", [sello, anidado ? `${quien} · cambio de código` : ORIGEN_CAMBIO[c.origen] || c.origen, c.creadaEn && fecha(c.creadaEn)].filter(Boolean).join(" · ")),
        el(anidado ? "h4" : "h3", "", anidado ? (c.origen === "error" ? "Arreglar el script que falló" : "Ajustar el código por tu rechazo") : String(c.pedido || "Cambio").slice(0, 160)));
    const lado = el("div", "of-prop-lado");
    lado.appendChild(el("span", "of-pill of-pill-" + est.clase, est.txt));
    head.append(titulos, lado);
    art.appendChild(head);
    const texto = c.resumen || c.razon;
    if (texto) art.appendChild(el("p", "of-prop-concepto", texto));
    if (c.archivos?.length) {
        const chips = el("div", "of-cambio-archivos");
        c.archivos.forEach(a => chips.appendChild(el("code", "", a)));
        art.appendChild(chips);
    }
    if (Array.isArray(c.progreso) && c.progreso.length) art.appendChild(lineaProgreso(ctx, c));
    if (c.muestra?.video || c.muestra?.banner) {
        art.appendChild(nodoMuestra(c.muestra, c.tipoTarea === "muestra" ? "Muestra con el código actual" : "Muestra con el código nuevo"));
        if (c.muestra.voz === "voz local" && c.tipoTarea !== "muestra") art.appendChild(el("p", "of-prop-nota", "La voz de la muestra es la local de respaldo: ElevenLabs solo se usa cuando se produce de verdad."));
    } else if (c.muestraError && c.estado === "cambio_listo") {
        art.appendChild(el("p", "of-prop-nota", "No se pudo generar la muestra: " + String(c.muestraError).split("\n").filter(Boolean).slice(-2).join(" ")));
    }
    if (c.prueba?.diff) art.appendChild(detallesDiff(c.destino === "web" ? "Ver los cambios en la página" : "Ver los cambios en el código", c.prueba.diff, c.estado === "cambio_listo"));
    if (c.prueba?.salida) art.appendChild(detalles(c.destino === "web" ? "Auditoría SEO de GitHub" : c.destino === "repo" ? "Revisión del cambio" : "Resultado de las pruebas", c.prueba.salida));
    if (c.estado === "cambio_error" && c.error) art.appendChild(detalles("Detalle del error", c.error, true));
    if (c.estado === "cambio_rechazado" && c.motivo) art.appendChild(el("p", "of-prop-nota", "Tu motivo: " + c.motivo));

    const acciones = el("footer", "of-prop-acciones");
    if (c.rama && c.estado === "cambio_listo") acciones.appendChild(enlace("Comparar en GitHub", `${repoDe(c)}/compare/${ramaBase(c)}...${c.rama}`));
    if (c.estado === "cambio_aplicado" && c.commit) acciones.appendChild(enlace(`Ver el commit en ${ramaBase(c)}`, `${repoDe(c)}/commit/${c.commit}`));
    if (c.ejecucion) acciones.appendChild(enlace("Ver ejecución en GitHub", c.ejecucion));
    if (ctx.canEdit && c.estado === "cambio_listo") {
        const msg = el("p", "adm-msg");
        const rechazo = el("div", "of-rechazo"); rechazo.hidden = true;
        const motivo = document.createElement("textarea");
        motivo.rows = 2; motivo.maxLength = 500;
        motivo.placeholder = "¿Qué no te gustó del cambio? El desarrollador lo tendrá en cuenta (opcional)";
        const confirmar = boton("Rechazar", "adm-btn adm-btn-ghost of-peligro");
        rechazo.append(motivo, confirmar);
        const aprobar = boton(c.destino === "web" ? "Aprobar y publicar en la página" : c.destino === "repo" ? `Aprobar y pasar a ${ramaBase(c)}` : "Aprobar y pasar a main", "adm-btn adm-btn-primary");
        const rechazar = boton("Rechazar…", "adm-btn adm-btn-ghost");
        aprobar.addEventListener("click", async () => {
            aprobar.disabled = rechazar.disabled = true;
            ctx.setMsg(msg, c.destino === "repo" ? `Pasando el cambio a ${ramaBase(c)}…` : c.destino === "web" ? "Publicando el cambio en la página…" : "Pasando el cambio a Claude-testing, main y SandBox…");
            try { await api(ctx, `/cambios/${c.id}/aprobar`); ctx.setMsg(msg, ""); }
            catch (err) { ctx.setMsg(msg, "No se pudo aprobar: " + err.message, "error"); aprobar.disabled = rechazar.disabled = false; }
        });
        rechazar.addEventListener("click", () => { rechazo.hidden = !rechazo.hidden; if (!rechazo.hidden) motivo.focus(); });
        confirmar.addEventListener("click", async () => {
            confirmar.disabled = true;
            try { await api(ctx, `/cambios/${c.id}/rechazar`, { motivo: motivo.value }); }
            catch (err) { ctx.setMsg(msg, "No se pudo rechazar: " + err.message, "error"); confirmar.disabled = false; }
        });
        acciones.append(aprobar, rechazar);
        botonesDueño(ctx, c, acciones, msg);
        art.append(acciones, rechazo, msg);
        return art;
    }
    const msg = el("p", "adm-msg");
    botonesDueño(ctx, c, acciones, msg);
    if (acciones.children.length) art.append(acciones, msg);
    return art;
}

/** Reintentar (si quedó en error, descartado o rechazado) y eliminar (si GitHub no está trabajando en él). */
function botonesDueño(ctx, c, acciones, msg) {
    if (!ctx.canEdit) return;
    const llamar = async (b, ruta, aviso) => {
        b.disabled = true; ctx.setMsg(msg, aviso);
        try { await api(ctx, `/cambios/${c.id}/${ruta}`); ctx.setMsg(msg, ""); }
        catch (err) { ctx.setMsg(msg, "No se pudo: " + err.message, "error"); b.disabled = false; }
    };
    if (c.estado === "cambio_en_curso") botonPausa(ctx, `/cambios/${c.id}`, c.pausada, acciones, msg);
    if (/error|descartado|rechazado|mostrado/.test(c.estado || "")) {
        const b = botonIcono("reintentar", c.estado === "cambio_mostrado" ? "Generar otra" : "Reintentar");
        b.addEventListener("click", () => llamar(b, "reintentar", c.tipoTarea === "muestra" ? "Pidiendo otra muestra a GitHub…" : c.destino === "web" ? "La especialista SEO lo retoma en los próximos minutos…" : "El desarrollador lo retoma en los próximos minutos…"));
        acciones.appendChild(b);
    }
    if (!/probando|aplicando/.test(c.estado || "")) {
        const b = botonIcono("eliminar", "Eliminar", "of-peligro");
        b.addEventListener("click", () => {
            if (confirm("¿Eliminar este cambio de código? Se borra su historial" + (c.rama && c.estado !== "cambio_aplicado" ? " y su rama en GitHub" : "") + (c.estado === "cambio_aplicado" ? " (lo que ya está en main se queda)" : "") + ".")) llamar(b, "borrar", "Eliminando…");
        });
        acciones.appendChild(b);
    }
}

/** Filtro de «Tareas del equipo»: activas (incluye las que esperan tu revisión), por revisar, terminadas, con error. */
export function grupoTarea(estado) {
    const e = String(estado || "");
    if (/error/.test(e)) return "error";
    if (/listo|mostrado|por_aprobar/.test(e)) return "revisar";
    if (/aplicado|descartado|rechazad|terminada|aprobada/.test(e)) return "terminadas";
    return "activas";
}
export function pasaFiltroTarea(ctx, estado) {
    const f = ctx.filtroTareas || "activas", g = grupoTarea(estado);
    return f === "todas" || f === g || (f === "activas" && g === "revisar");
}

/** Diff con las líneas agregadas y quitadas en color. */
function detallesDiff(titulo, diff, abierto) {
    const d = el("details", "of-prop-detalle of-diff");
    d.open = abierto;
    const pre = el("pre");
    String(diff).split("\n").forEach(l => {
        const clase = l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ") ? "is-meta"
            : l.startsWith("@@") ? "is-hunk" : l.startsWith("+") ? "is-mas" : l.startsWith("-") ? "is-menos" : "";
        pre.appendChild(el("span", clase, l + "\n"));
    });
    d.append(el("summary", "", titulo), pre);
    return d;
}

/* ---------- utilidades ---------- */
function el(tag, clase, texto) {
    const n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto !== undefined) n.textContent = texto;
    return n;
}
/** Iconos de acción (trazo fino, hereda el color del texto). */
const ICONOS_ACCION = {
    reintentar: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
    pausar: '<rect x="6.5" y="5" width="3.5" height="14" rx="1"/><rect x="14" y="5" width="3.5" height="14" rx="1"/>',
    continuar: '<path d="M7 4.8v14.4a.8.8 0 0 0 1.2.7l11.5-7.2a.8.8 0 0 0 0-1.4L8.2 4.1A.8.8 0 0 0 7 4.8Z"/>',
    eliminar: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l.8 12.2a1 1 0 0 0 1 .8h7.4a1 1 0 0 0 1-.8L17.5 7"/><path d="M10 11v5M14 11v5"/>'
};
/** Botón de solo icono: accesible (aria-label) y con la etiqueta como ayuda al pasar el cursor. */
export function botonIcono(icono, etiqueta, clase = "") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "of-ico " + clase;
    b.title = etiqueta;
    b.setAttribute("aria-label", etiqueta);
    b.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONOS_ACCION[icono]}</svg>`;
    return b;
}
function boton(texto, clase) { const b = el("button", clase, texto); b.type = "button"; return b; }
function enlace(texto, url) {
    const a = el("a", "adm-link", texto);
    if (/^https:\/\//.test(url || "")) { a.href = url; a.target = "_blank"; a.rel = "noopener"; }
    return a;
}
function detalles(titulo, texto, abierto = false) {
    const d = el("details", "of-prop-detalle");
    d.open = abierto;
    d.append(el("summary", "", titulo), el("pre", "", texto));
    return d;
}
function fecha(v) {
    const d = v?.toDate ? v.toDate() : new Date(v);
    return isNaN(d) ? "" : d.toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
