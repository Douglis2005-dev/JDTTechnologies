/* ============================================
   JDT TECHNOLOGICS — Posicionamiento (menú ⚙ de la oficina)
   Archivo: wwwroot/js/admin-oficina-posicion.js (módulo ES, lo carga admin-oficina.js)

   Configuración en Oficina/config.posicionamiento; resultados (solo lectura) en Oficina/posicion.
   El agente que revisa vive en el worker (cloudflare/posicionamiento.js).
   ============================================ */
import { api } from "./admin-oficina-bandeja.js";

export const POS_BASE = { activo: true, cadaHoras: 24, sitio: "jdt.technologicsjdt.workers.dev", sitioGsc: "", palabras: [], meta: 10, crearTareas: true, maxTareas: 2, esperaDias: 14 };
const entero = (v, min, max, base) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : base; };

export function dominioLimpio(t) {
    const s = String(t || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0];
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : "";
}

/** Valida los campos del formulario. Devuelve { valor } o { error }. */
export function prepararPos(f) {
    const sitio = dominioLimpio(f.sitio);
    if (!sitio) return { error: "Escribe el dominio de la página (por ejemplo midominio.com)." };
    const palabras = [...new Set(String(f.palabras || "").split(/\r?\n/).map(p => p.trim().replace(/\s+/g, " ")).filter(Boolean))];
    if (palabras.length > 20) return { error: "Máximo 20 palabras clave." };
    return { valor: {
        activo: !!f.activo, cadaHoras: entero(f.cadaHoras, 1, 336, POS_BASE.cadaHoras), sitio, sitioGsc: String(f.sitioGsc || "").trim().slice(0, 200), palabras,
        meta: entero(f.meta, 1, 50, POS_BASE.meta), crearTareas: !!f.crearTareas, maxTareas: entero(f.maxTareas, 0, 5, POS_BASE.maxTareas), esperaDias: entero(f.esperaDias, 1, 90, POS_BASE.esperaDias)
    } };
}

export function iniciarPosicion(ctx, guardarConfig, leerEstado) {
    const $ = ctx.$, dlg = $("oficinaPosDialog");
    if (!dlg) return;
    const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

    function pintarResultados(st) {
        const box = $("ofpResultados");
        box.innerHTML = "";
        if (!st || !st.ultima) { box.appendChild(el("p", "adm-muted", "Todavía no hay una revisión. Guarda las palabras y pulsa «Revisar ahora».")); return; }
        box.appendChild(el("p", "adm-hint", `${st.resumen || ""} · última revisión: ${new Date(st.ultima).toLocaleString("es-CO")}`));
        if (st.error) box.appendChild(el("p", "adm-msg adm-msg-error", st.error));
        const meta = Number(ctx.config?.posicionamiento?.meta) || POS_BASE.meta;
        const ul = el("ul", "of-pos-lista");
        for (const r of st.resultados || []) {
            const li = el("li", "of-pos-fila");
            const pos = r.error ? "error" : r.posicion ? "#" + r.posicion : r.fuente === "gsc" ? "sin impresiones" : "fuera del top 100";
            const flecha = r.anterior == null || !r.posicion ? "" : r.posicion < r.anterior ? ` ▲${r.anterior - r.posicion}` : r.posicion > r.anterior ? ` ▼${r.posicion - r.anterior}` : " =";
            li.appendChild(el("span", "of-pos-palabra", r.palabra));
            const b = el("b", r.posicion && r.posicion <= meta ? "of-pos-ok" : "of-pos-mal", pos + flecha);
            li.appendChild(b);
            ul.appendChild(li);
        }
        box.appendChild(ul);
        const g = st.gsc;
        if (g && !g.error) box.appendChild(el("p", "adm-hint", `Search Console (28 días): posición media ${g.posicionMedia ?? "—"}, ${g.clics} clics, ${g.impresiones} impresiones.`));
        else if (g?.error) box.appendChild(el("p", "adm-hint", g.error));
    }

    async function abrir() {
        const c = { ...POS_BASE, ...(ctx.config?.posicionamiento || {}) };
        if (!ctx.config?.posicionamiento) c.palabras = ["desarrollo de software a medida Bogotá", "desarrollo de aplicaciones móviles Colombia", "automatización de procesos para empresas Colombia", "desarrollo web a medida Bogotá"];
        $("ofpActivo").checked = c.activo !== false; $("ofpSitio").value = c.sitio; $("ofpHoras").value = c.cadaHoras; $("ofpMeta").value = c.meta;
        $("ofpMaxTareas").value = c.maxTareas; $("ofpEspera").value = c.esperaDias; $("ofpGscSitio").value = c.sitioGsc || "";
        $("ofpCrear").checked = c.crearTareas !== false; $("ofpPalabras").value = (c.palabras || []).join("\n");
        ctx.setMsg($("ofpMsg"), "");
        pintarResultados(null);
        dlg.showModal();
        try { pintarResultados(await leerEstado()); } catch (err) { ctx.setMsg($("ofpMsg"), "No se pudieron leer los resultados: " + (err.code || err.message), "error"); }
    }
    const leer = () => prepararPos({ activo: $("ofpActivo").checked, sitio: $("ofpSitio").value, cadaHoras: $("ofpHoras").value, meta: $("ofpMeta").value, maxTareas: $("ofpMaxTareas").value,
        esperaDias: $("ofpEspera").value, sitioGsc: $("ofpGscSitio").value, crearTareas: $("ofpCrear").checked, palabras: $("ofpPalabras").value });

    async function guardar() {
        const r = leer();
        if (r.error) { ctx.setMsg($("ofpMsg"), r.error, "error"); return false; }
        try { await guardarConfig({ ...ctx.config, posicionamiento: r.valor }); return true; }
        catch (err) { ctx.setMsg($("ofpMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); return false; }
    }
    async function ahora() {
        if (!(await guardar())) return;
        $("ofpAhora").disabled = true;
        try { const d = await api(ctx, "/posicion/revisar", {}); ctx.setMsg($("ofpMsg"), d.mensaje || "Listo.", d.error ? "error" : undefined); pintarResultados(await leerEstado().catch(() => null)); }
        catch (err) { ctx.setMsg($("ofpMsg"), err.message, "error"); }
        finally { $("ofpAhora").disabled = false; }
    }

    $("oficinaPosBtn").hidden = !ctx.canEdit;
    $("oficinaPosBtn").addEventListener("click", abrir);
    $("ofpForm").addEventListener("submit", async (e) => { e.preventDefault(); if (await guardar()) dlg.close(); });
    $("ofpAhora").addEventListener("click", ahora);
    $("ofpCerrar").addEventListener("click", () => dlg.close());
    $("ofpCancelar").addEventListener("click", () => dlg.close());
}
