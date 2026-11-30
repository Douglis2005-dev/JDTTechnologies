/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes: bandeja de aprobación
   Archivo: wwwroot/js/admin-oficina-bandeja.js

   Muestra las propuestas que el equipo produce solo (Firestore: Propuestas) y deja
   aprobarlas o rechazarlas. Aprobar -> el worker manda a GitHub Actions a renderizar
   y subir el Reel y el banner a jdt-contenido. Rechazar -> el motivo queda como lección.
   ============================================ */
import { collection, onSnapshot, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const ESTADOS = {
    produciendo: { txt: "El equipo la está armando", clase: "trabajando" },
    validando: { txt: "Revisando con los scripts", clase: "trabajando" },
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
const TIPOS = { util: "Útil · se guarda", detras: "Detrás de cámaras", venta: "Venta directa" };

export function iniciarBandeja(ctx) {
    const $ = ctx.$;
    const lista = $("ofBandeja");
    if (!lista) return { detener() {} };
    let filtro = "activas";

    $("ofProducirBtn").hidden = !ctx.canEdit;
    $("ofProducirBtn").addEventListener("click", () => producirAhora(ctx));
    document.querySelectorAll("[data-of-filtro]").forEach(b => b.addEventListener("click", () => {
        filtro = b.dataset.ofFiltro;
        document.querySelectorAll("[data-of-filtro]").forEach(x => x.classList.toggle("is-on", x === b));
        pintar();
    }));

    let propuestas = [];
    const pintar = () => {
        const visibles = propuestas.filter(p => filtro === "todas" ? true
            : filtro === "activas" ? !["publicada", "rechazada", "descartada"].includes(p.estado)
            : p.estado === filtro);
        lista.innerHTML = "";
        visibles.forEach(p => lista.appendChild(tarjeta(ctx, p)));
        $("ofBandejaVacio").hidden = visibles.length > 0;
        const pend = propuestas.filter(p => p.estado === "pendiente").length;
        $("ofBandejaPend").textContent = pend;
        $("ofBandejaPend").hidden = pend === 0;
    };

    if (ctx.local) {
        $("ofBandejaVacio").textContent = "La bandeja necesita Firestore (reglas de la colección Propuestas).";
        return { detener() {} };
    }
    const q = query(collection(ctx.db, "Propuestas"), orderBy("creadaEn", "desc"), limit(30));
    const unsub = onSnapshot(q, (snap) => {
        propuestas = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        pintar();
    }, (err) => {
        $("ofBandejaVacio").hidden = false;
        $("ofBandejaVacio").textContent = "No se pudo leer la bandeja (" + (err.code || err.message) + "). Revisa las reglas de Firestore para Propuestas.";
    });
    return { detener: unsub };
}

async function api(ctx, ruta, body) {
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
    ctx.setMsg(msg, "El equipo está trabajando en una propuesta nueva. Puede tardar 1 o 2 minutos; mira la oficina…");
    try {
        const r = await api(ctx, "/producir");
        ctx.setMsg(msg, r.saltado ? "No se produjo: " + r.saltado : `Lista: «${r.tema}» (nota ${r.nota}/10). Ahora se valida con los scripts.`, r.saltado ? "" : "success");
    } catch (err) {
        ctx.setMsg(msg, "No se pudo producir: " + err.message, "error");
    } finally { btn.disabled = false; }
}

function tarjeta(ctx, p) {
    const est = ESTADOS[p.estado] || { txt: p.estado, clase: "" };
    const art = document.createElement("article");
    art.className = "of-prop of-prop-" + (p.estado || "");

    // Encabezado
    const head = el("header", "of-prop-head");
    const titulos = el("div", "of-prop-titulos");
    titulos.append(el("small", "", `${TIPOS[p.tipo] || p.tipo || ""}${p.creadaEn ? " · " + fecha(p.creadaEn) : ""}`), el("h3", "", p.tema?.titulo || "Propuesta"));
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

    // Vista previa real: el video y el banner ya generados, para verlos antes de aprobar
    if (p.previa?.video) {
        const muestra = el("div", "of-muestra");
        const video = document.createElement("video");
        video.controls = true; video.preload = "metadata"; video.playsInline = true;
        video.src = p.previa.video;
        const img = document.createElement("img");
        img.src = p.previa.banner; img.alt = "Banner generado"; img.loading = "lazy";
        const figV = el("figure", "of-muestra-video"); figV.append(video, el("figcaption", "", `Reel${p.previa.duracion ? " · " + Math.round(p.previa.duracion) + " s" : ""} · ${p.previa.voz || ""}`));
        const figB = el("figure", "of-muestra-banner"); figB.append(img, el("figcaption", "", "Banner" + (p.previa.estiloBanner ? " · estilo " + p.previa.estiloBanner : "")));
        // Respaldo si el navegador no reproduce el archivo directo de GitHub
        video.addEventListener("error", () => figV.appendChild(enlace("Abrir el video en otra pestaña", p.previa.video)));
        muestra.append(figV, figB);
        art.appendChild(muestra);
    }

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
    } else art.appendChild(cuerpo);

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
    if (p.estado === "rechazada" && p.motivo) art.appendChild(el("p", "of-prop-nota", "Tu motivo: " + p.motivo));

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
        motivo.placeholder = "¿Qué no te gustó? El equipo lo tendrá en cuenta en las próximas (opcional)";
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
        art.append(acciones, rechazo, msg);
        return art;
    }
    if (acciones.children.length) art.appendChild(acciones);
    return art;
}

/* ---------- utilidades ---------- */
function el(tag, clase, texto) {
    const n = document.createElement(tag);
    if (clase) n.className = clase;
    if (texto !== undefined) n.textContent = texto;
    return n;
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
