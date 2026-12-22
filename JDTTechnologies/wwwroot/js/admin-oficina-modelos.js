/* ============================================
   JDT TECHNOLOGICS — Modelos gratuitos y ahorro de cuotas (⚙ → Modelos)
   Archivo: wwwroot/js/admin-oficina-modelos.js (módulo ES, lo carga admin-oficina.js)

   - Busca en vivo los modelos gratuitos de OpenRouter (la lista cambia seguido: no se guarda una copia vieja).
   - Ofrece gratuitos de otros proveedores (Groq, Gemini, Cloudflare Workers AI) y avisa si falta su clave.
   - Reparte los modelos entre los agentes según lo que necesita cada uno, sin repetir modelo (admin-oficina-reparto.js).
   - Guarda los ajustes del modo ahorro en Oficina/config.ahorro (los aplica el worker: cloudflare/cuotas.js).
   ============================================ */

import { repartir, repartoDe, HABILIDADES, NOMBRE_BOLSA } from "./admin-oficina-reparto.js";

export const AHORRO_BASE = { activo: true, bajaDesde: 60, normalDesde: 90, presupuesto: {} };

/** Gratuitos conocidos de otros proveedores. Si alguno ya no existe, el enrutador lo salta solo y pasa al siguiente. */
export const GRATIS_OTROS = [
    { id: "cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast", nombre: "Llama 3.3 70B (Cloudflare)", limiteDia: 40, clave: "AI" },
    { id: "cloudflare:@cf/openai/gpt-oss-120b", nombre: "GPT-OSS 120B (Cloudflare)", limiteDia: 25, clave: "AI" },
    { id: "cloudflare:@cf/mistralai/mistral-small-3.1-24b-instruct", nombre: "Mistral Small 3.1 (Cloudflare)", limiteDia: 60, clave: "AI" },
    { id: "cloudflare:@cf/google/gemma-3-12b-it", nombre: "Gemma 3 12B (Cloudflare)", limiteDia: 80, clave: "AI" },
    { id: "groq:llama-3.3-70b-versatile", nombre: "Llama 3.3 70B (Groq)", limiteDia: 200, clave: "GROQ_API_KEY" },
    { id: "groq:qwen/qwen3-32b", nombre: "Qwen3 32B (Groq)", limiteDia: 200, clave: "GROQ_API_KEY" },
    { id: "groq:meta-llama/llama-4-scout-17b-16e-instruct", nombre: "Llama 4 Scout (Groq)", limiteDia: 200, contexto: 131072, clave: "GROQ_API_KEY" },
    { id: "gemini:gemini-3.5-flash-lite", nombre: "Gemini 3.5 Flash-Lite", limiteDia: 300, contexto: 1048576, clave: "GEMINI_API_KEY" }
];
const CLAVE_DE = { openrouter: "OPENROUTER_API_KEY", groq: "GROQ_API_KEY", gemini: "GEMINI_API_KEY", cloudflare: "AI", openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY" };

/** ¿Es gratuito? (OpenRouter solo los «:free»; OpenAI y Anthropic son de pago.) */
export function esGratis(id) {
    const [p] = String(id).split(":");
    if (p === "openrouter") return /:free$/.test(id) || id === "openrouter:openrouter/free";
    return ["groq", "gemini", "cloudflare"].includes(p);
}

/* ---------- Qué sabe hacer cada modelo (a partir de su nombre y contexto) ---------- */
export function etiquetasDe(id, contexto = 0) {
    const n = String(id).toLowerCase();
    const t = new Set();
    if (/gpt-oss-120|nemotron|ultra|235b|405b|120b|\b70b|-pro|large|\br1\b|reason|thinking|deepseek|qwen3-32|qwen3-30/.test(n)) t.add("razona");
    if (/flash|lite|mini|small|[^0-9.]([1-9]|1[0-4])b[^a-z]|[^0-9.]([1-9]|1[0-4])b$|[^0-9]20b|nano|instant|a4b|scout/.test(n)) t.add("rapido");
    if (contexto >= 200000 || /gemini|muse|scout/.test(n)) t.add("largo");
    if (/gemma|llama|gemini|mistral|muse|qwen|gpt-oss|nemotron/.test(n)) t.add("espanol");
    if (/coder|code|devstral/.test(n)) t.add("codigo");
    return [...t];
}
export const NOMBRE_ETIQUETA = { razona: "razona", rapido: "rápido", largo: "contexto largo", espanol: "español", codigo: "código" };

/** Labores que se pueden elegir en la ficha del agente (lo que necesita cada una está en admin-oficina-reparto.js). */
export const LABORES = Object.fromEntries(["jefe", "investigador", "guionista", "disenador", "prospector", "revisor", "qa", "seo", "posicionamiento", "animador", "desarrollador", "general"].map(l => [l, true]));
export const NOMBRE_LABOR = {
    jefe: "Jefe / coordinación", investigador: "Investigación", guionista: "Guion y textos", disenador: "Diseño",
    prospector: "Prospección", revisor: "Revisión de calidad", qa: "QA / pruebas de código", seo: "SEO",
    posicionamiento: "Posicionamiento", animador: "Animación en código", desarrollador: "Desarrollo de software", general: "General"
};

/** Pistas en el rol (y, si no basta, en las instrucciones) para deducir la labor. Va de lo más específico a lo más general. */
const PISTAS_LABOR = [
    ["qa", /\bqa\b|calidad de(l)? (c[oó]digo|software)|pruebas|tester|testing/i],
    ["desarrollador", /desarroll|programad|developer|ingenier[oa] de software|\bc[oó]digo\b/i],
    ["animador", /anim|motion|gsap|remotion|hyperframes/i],
    ["posicionamiento", /posicionamiento|search console|ranking/i],
    ["seo", /\bseo\b/i],
    ["revisor", /revis|calific|auditor/i],
    ["jefe", /jef[ea]|l[ií]der|coordinad|project manager|gerente/i],
    ["investigador", /investig|tendenc|research|analista/i],
    ["guionista", /guion|redact|copy|escrit|textos/i],
    ["disenador", /dise[nñ]|banner|gr[aá]fic|ilustr/i],
    ["prospector", /prospec|ventas|comercial|clientes/i]
];

/**
 * Labor de un agente: la que elegiste en su ficha; si no hay, la que dice su rol de hoy (un agente de fábrica puede haber
 * cambiado de puesto y conservar su id viejo); si el rol no dice nada, la de su id y, como último recurso, sus instrucciones.
 */
export function laborDe(a) {
    if (a?.labor && LABORES[a.labor]) return a.labor;
    if (a?.esJefe || /^\s*(jef[ea]|l[ií]der|gerente)\b/i.test(a?.rol || "")) return "jefe";
    const deTexto = (t) => (t ? PISTAS_LABOR.find(([, rx]) => rx.test(t))?.[0] : "") || "";
    return deTexto(a?.rol) || (a?.id && LABORES[a.id] ? a.id : "") || deTexto(a?.prompt) || "general";
}

/* ---------- Ahorro ---------- */
const entero = (v, min, max, base) => { v = Math.round(Number(v)); return Number.isFinite(v) && String(v) !== "" ? Math.min(max, Math.max(min, v)) : base; };
export function leerAhorro(f) {
    const presupuesto = {};
    for (const l of String(f.agentes || "").split(/\r?\n/)) {
        const m = l.match(/^\s*([\w-]+)\s*[=:|]\s*(\d+)\s*$/);
        if (m && +m[2] > 0) presupuesto[m[1]] = Math.min(100000, +m[2]);
    }
    return { activo: !!f.activo, bajaDesde: entero(f.baja, 10, 100, AHORRO_BASE.bajaDesde), normalDesde: entero(f.normal, 10, 100, AHORRO_BASE.normalDesde), presupuesto };
}

/* ---------- Líneas del catálogo: proveedor:modelo | nombre | límite diario | contexto en miles (opcional) ---------- */
export const lineaModelo = (m) => `${m.id} | ${m.nombre} | ${m.limiteDia || 0}` + (m.contexto ? ` | ${Math.round(m.contexto / 1000)}k` : "");
export function leerLinea([id, nombre, lim, ctxK]) {
    const k = parseInt(String(ctxK || "").replace(/[^0-9]/g, ""), 10);
    return { id, nombre: nombre || id, limiteDia: Math.max(0, parseInt(lim, 10) || 0), ...(k > 0 ? { contexto: k * 1000 } : {}) };
}

/** Lo que OpenRouter informa hoy de sus modelos gratuitos (contexto y si ven imágenes). null si no se pudo leer. */
async function fichasOpenRouter() {
    try {
        const r = await fetch("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(8000) });
        const datos = r.ok ? (await r.json()).data || [] : [];
        if (!datos.length) return null;
        return Object.fromEntries(datos.map(m => ["openrouter:" + m.id, { existe: true, contexto: m.context_length || 0, vision: (m.architecture?.input_modalities || []).includes("image") ? 1 : 0 }]));
    } catch { return null; }
}

/* ---------- Pantalla ---------- */
const crear = (tag, clase, texto) => { const e = document.createElement(tag); if (clase) e.className = clase; if (texto != null) e.textContent = texto; return e; };

export function iniciarModelos(ctx, { guardarAgente, guardarReparto, proveedoresConClave, estadoModelos }) {
    const $ = ctx.$;
    const lista = $("ofcGratis"), msg = $("ofcModelosMsg");
    if (!lista) return {};
    const lineas = () => $("ofcModelos").value.split("\n").map(l => l.split("|").map(x => x.trim())).filter(p => p[0] && p[0].includes(":"));
    const yaEsta = (id) => lineas().some(p => p[0] === id);
    const agregar = (m) => {
        if (yaEsta(m.id)) return false;
        const t = $("ofcModelos"); t.value = (t.value.trim() ? t.value.trim() + "\n" : "") + lineaModelo(m);
        return true;
    };
    const aviso = (t, tipo) => ctx.setMsg(msg, t, tipo);
    let conClave = null;
    const claves = async () => { if (!conClave) conClave = await proveedoresConClave().catch(() => []); return conClave; };

    const fila = async (m, extra) => {
        const li = crear("li", "of-mod-fila");
        const info = crear("div", "of-mod-info");
        info.append(crear("strong", "", m.nombre), crear("small", "", m.id));
        const tags = etiquetasDe(m.id, m.contexto).map(t => NOMBRE_ETIQUETA[t]);
        if (m.contexto) tags.push(Math.round(m.contexto / 1000) + "k de contexto");
        if (tags.length) info.appendChild(crear("small", "of-mod-tags", tags.join(" · ")));
        const prov = m.id.split(":")[0];
        const falta = (await claves()).length && !(await claves()).includes(prov);
        if (falta) info.appendChild(crear("small", "of-mod-falta", prov === "cloudflare" ? "Falta activar Workers AI en el worker (se hace con el deploy)" : `Falta el secreto ${CLAVE_DE[prov]} en Cloudflare`));
        const b = crear("button", "adm-btn adm-btn-ghost", yaEsta(m.id) ? "Ya está" : "Agregar");
        b.type = "button"; b.disabled = yaEsta(m.id);
        b.addEventListener("click", () => { if (agregar(m)) { b.textContent = "Agregado"; b.disabled = true; aviso(`Agregado: ${m.nombre}. Pulsa «Guardar» para conservarlo.`, "success"); } });
        li.append(info, b);
        if (extra) li.appendChild(extra);
        return li;
    };
    const pintar = async (titulo, modelos) => {
        lista.replaceChildren();
        lista.appendChild(crear("li", "of-mod-titulo", titulo));
        for (const m of modelos) lista.appendChild(await fila(m));
        if (!modelos.length) lista.appendChild(crear("li", "of-mod-vacio", "No hay nada nuevo para agregar."));
    };

    $("ofcBuscarGratis").addEventListener("click", async () => {
        aviso("Buscando modelos gratuitos en OpenRouter…");
        try {
            const r = await fetch("https://openrouter.ai/api/v1/models");
            if (!r.ok) throw new Error("OpenRouter respondió " + r.status);
            const datos = (await r.json()).data || [];
            const gratis = datos.filter(m => /:free$/.test(m.id) && !/^openrouter\/(auto|free)/.test(m.id))
                .filter(m => !m.architecture?.output_modalities || m.architecture.output_modalities.includes("text"))
                .filter(m => (m.supported_parameters || []).includes("response_format") || (m.supported_parameters || []).includes("structured_outputs") || (m.context_length || 0) >= 100000)
                .map(m => ({ id: "openrouter:" + m.id, nombre: String(m.name || m.id).replace(/\s*\(free\)\s*/i, "").slice(0, 60), contexto: m.context_length || 0, limiteDia: 8 }))
                .filter(m => !yaEsta(m.id))
                .sort((a, b) => b.contexto - a.contexto).slice(0, 25);
            await pintar(`Gratuitos de OpenRouter hoy (${gratis.length}). Comparten UNA cuota diaria de 50 pedidos, así que cada uno entra con un límite bajo.`, gratis);
            aviso("");
        } catch (err) { aviso("No pude leer la lista de OpenRouter: " + err.message, "error"); }
    });

    $("ofcGratisOtros").addEventListener("click", async () => {
        await pintar("Gratuitos de otros proveedores (Cloudflare no necesita clave; Groq y Gemini sí).", GRATIS_OTROS.filter(m => !yaEsta(m.id)));
        aviso("");
    });

    $("ofcCadenas").addEventListener("click", async () => {
        const catalogo = lineas().map(leerLinea), nombre = (id) => catalogo.find(m => m.id === id)?.nombre || id;
        aviso("Revisando qué necesita cada agente y qué modelos responden hoy…");
        const [estado, router] = await Promise.all([
            estadoModelos().catch(async () => ({ conClave: await claves(), info: {} })),   // sin el estado en vivo se reparte igual, solo con el catálogo
            fichasOpenRouter()
        ]);
        const info = { ...(estado.info || {}) };
        if (router) for (const m of catalogo) if (m.id.startsWith("openrouter:") && m.id !== "openrouter:openrouter/free") info[m.id] = { ...info[m.id], ...(router[m.id] || { existe: false }) };
        const r = repartir(catalogo, ctx.agentes, { laborDe, esGratis, estado: { ...estado, info } });
        const propuestas = r.agentes.filter(x => x.modelos.length);
        lista.replaceChildren();
        if (!propuestas.length) { aviso("No hay modelos gratuitos disponibles en el catálogo. Agrega algunos con los botones de arriba.", "error"); return; }
        lista.appendChild(crear("li", "of-mod-titulo", `Cada agente con su propio modelo (${propuestas.length} de ${r.agentes.length}), según lo que pide su trabajo. Ningún modelo se repite.`));
        for (const x of r.agentes) {
            const li = crear("li", "of-mod-fila"), caja = crear("div", "of-mod-info");
            caja.append(crear("strong", "", `${x.a.nombre} · ${x.a.rol || ""}`), crear("small", "of-mod-tags", "Necesita: " + x.perfil.principales.map(h => HABILIDADES[h]).join(", ")));
            caja.appendChild(crear("small", "", x.modelos.length ? `${nombre(x.modelos[0])} (encaja ${x.encaje}%)` + (x.modelos[1] ? ` · respaldo: ${nombre(x.modelos[1])}` : "") : "Sin modelo propio: usará la reserva"));
            if (x.corta) caja.appendChild(crear("small", "of-mod-falta", "Su cuota puede quedar corta en un día cargado"));
            li.appendChild(caja); lista.appendChild(li);
        }
        if (r.reserva.length) lista.appendChild(crear("li", "of-mod-titulo", "Reserva para quien se quede sin cupo: " + r.reserva.map(nombre).join(", ")));
        for (const c of r.compartidas) lista.appendChild(crear("li", "of-mod-titulo of-mod-falta", `${c.quienes.join(", ")} tienen modelos distintos, pero ${NOMBRE_BOLSA[c.bolsa]} les cuenta una sola cuota diaria entre todos.`));
        if (r.fuera.length) lista.appendChild(crear("li", "of-mod-titulo", "No se repartieron: " + r.fuera.map(f => `${f.m.nombre} (${f.motivo})`).join("; ")));
        const ap = crear("li", "of-mod-aplicar"), b = crear("button", "adm-btn adm-btn-primary", "Aplicar este reparto");
        b.type = "button";
        b.addEventListener("click", async () => {
            b.disabled = true;
            try {
                for (const { a, modelos } of r.agentes) await guardarAgente(ctx, a.id, { modelos });
                await guardarReparto(repartoDe(r.agentes.map(x => ({ id: x.a.id, modelos: x.modelos })), r.reserva), catalogo);
                aviso(`Listo: ${propuestas.length} agentes con modelo propio.`, "success"); b.textContent = "Aplicado";
            } catch (err) { b.disabled = false; aviso("No se pudo aplicar completo: " + (err.code || err.message) + ". Pulsa de nuevo.", "error"); }
        });
        ap.appendChild(b); lista.appendChild(ap);
        aviso("Nada cambia hasta que pulses «Aplicar». Si cambias el rol o las instrucciones de un agente, vuelve a sugerir: el reparto se calcula de nuevo.");
    });

    return {
        pintarAhorro(cfg) {
            const a = { ...AHORRO_BASE, ...(cfg || {}) };
            $("ofcAhorroActivo").checked = a.activo !== false;
            $("ofcAhorroBaja").value = a.bajaDesde; $("ofcAhorroNormal").value = a.normalDesde;
            $("ofcAhorroAgentes").value = Object.entries(a.presupuesto || {}).map(([k, v]) => `${k} = ${v}`).join("\n");
            $("ofcAgentesIds").textContent = ctx.agentes.map(x => x.id).join(", ");
            lista.replaceChildren(); aviso(""); conClave = null;
        },
        leerAhorro: () => leerAhorro({ activo: $("ofcAhorroActivo").checked, baja: $("ofcAhorroBaja").value, normal: $("ofcAhorroNormal").value, agentes: $("ofcAhorroAgentes").value })
    };
}
