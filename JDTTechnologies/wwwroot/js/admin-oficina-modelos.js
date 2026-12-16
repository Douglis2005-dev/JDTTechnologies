/* ============================================
   JDT TECHNOLOGICS — Modelos gratuitos y ahorro de cuotas (⚙ → Modelos)
   Archivo: wwwroot/js/admin-oficina-modelos.js (módulo ES, lo carga admin-oficina.js)

   - Busca en vivo los modelos gratuitos de OpenRouter (la lista cambia seguido: no se guarda una copia vieja).
   - Ofrece gratuitos de otros proveedores (Groq, Gemini, Cloudflare Workers AI) y avisa si falta su clave.
   - Sugiere la cadena de modelos de cada agente según su labor (razonar, escribir, ser rápido…), gratuitos primero.
   - Guarda los ajustes del modo ahorro en Oficina/config.ahorro (los aplica el worker: cloudflare/cuotas.js).
   ============================================ */

export const AHORRO_BASE = { activo: true, bajaDesde: 60, normalDesde: 90, presupuesto: {} };

/** Gratuitos conocidos de otros proveedores. Si alguno ya no existe, el enrutador lo salta solo y pasa al siguiente. */
export const GRATIS_OTROS = [
    { id: "cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast", nombre: "Llama 3.3 70B (Cloudflare)", limiteDia: 40, clave: "AI" },
    { id: "cloudflare:@cf/openai/gpt-oss-120b", nombre: "GPT-OSS 120B (Cloudflare)", limiteDia: 25, clave: "AI" },
    { id: "cloudflare:@cf/mistralai/mistral-small-3.1-24b-instruct", nombre: "Mistral Small 3.1 (Cloudflare)", limiteDia: 60, clave: "AI" },
    { id: "cloudflare:@cf/google/gemma-3-12b-it", nombre: "Gemma 3 12B (Cloudflare)", limiteDia: 80, clave: "AI" },
    { id: "groq:llama-3.3-70b-versatile", nombre: "Llama 3.3 70B (Groq)", limiteDia: 200, clave: "GROQ_API_KEY" },
    { id: "groq:qwen/qwen3-32b", nombre: "Qwen3 32B (Groq)", limiteDia: 200, clave: "GROQ_API_KEY" },
    { id: "groq:meta-llama/llama-4-scout-17b-16e-instruct", nombre: "Llama 4 Scout (Groq)", limiteDia: 200, clave: "GROQ_API_KEY" },
    { id: "gemini:gemini-3.5-flash-lite", nombre: "Gemini 3.5 Flash-Lite", limiteDia: 300, clave: "GEMINI_API_KEY" }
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

/** Lo que más necesita cada agente (peso por etiqueta). Los agentes nuevos usan la labor «general». */
export const LABORES = {
    jefe: { razona: 3, espanol: 2, rapido: 1 },
    investigador: { largo: 3, razona: 2, espanol: 1 },
    guionista: { espanol: 3, razona: 1, rapido: 1 },
    disenador: { rapido: 3, espanol: 1 },
    prospector: { rapido: 3, espanol: 2 },
    revisor: { razona: 3, espanol: 1 },
    seo: { razona: 2, espanol: 2, largo: 1 },
    posicionamiento: { rapido: 2, espanol: 1 },
    animador: { codigo: 3, razona: 3, largo: 1 },
    desarrollador: { codigo: 3, razona: 3, largo: 1 },
    general: { espanol: 2, razona: 1, rapido: 1 }
};
export const puntuar = (m, labor) => etiquetasDe(m.id, m.contexto).reduce((n, t) => n + (labor[t] || 0), 0);

/**
 * Cadena sugerida para un agente: los mejores gratuitos del catálogo para su labor, de proveedores distintos
 * (si uno se queda sin cuota, el siguiente no cae por lo mismo). Con pocos gratuitos completa con los que haya.
 */
export function cadenaPorLabor(catalogo, agenteId, largo = 3) {
    const labor = LABORES[agenteId] || LABORES.general;
    const orden = (catalogo || []).filter(m => m?.id && esGratis(m.id)).map(m => ({ m, p: puntuar(m, labor) }))
        .sort((a, b) => b.p - a.p || (b.m.limiteDia || 0) - (a.m.limiteDia || 0));
    const out = [], usados = new Set();
    for (const { m } of orden) { const prov = m.id.split(":")[0]; if (!usados.has(prov)) { out.push(m.id); usados.add(prov); } if (out.length >= largo) break; }
    for (const { m } of orden) { if (out.length >= largo) break; if (!out.includes(m.id)) out.push(m.id); }
    return out;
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

/* ---------- Pantalla ---------- */
const crear = (tag, clase, texto) => { const e = document.createElement(tag); if (clase) e.className = clase; if (texto != null) e.textContent = texto; return e; };

export function iniciarModelos(ctx, { guardarAgente, proveedoresConClave }) {
    const $ = ctx.$;
    const lista = $("ofcGratis"), msg = $("ofcModelosMsg");
    if (!lista) return {};
    const lineas = () => $("ofcModelos").value.split("\n").map(l => l.split("|").map(x => x.trim())).filter(p => p[0] && p[0].includes(":"));
    const yaEsta = (id) => lineas().some(p => p[0] === id);
    const agregar = (m) => {
        if (yaEsta(m.id)) return false;
        const t = $("ofcModelos"); t.value = (t.value.trim() ? t.value.trim() + "\n" : "") + `${m.id} | ${m.nombre} | ${m.limiteDia}`;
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

    $("ofcCadenas").addEventListener("click", () => {
        const catalogo = lineas().map(([id, nombre, lim]) => ({ id, nombre: nombre || id, limiteDia: parseInt(lim, 10) || 0 }));
        const nombre = (id) => catalogo.find(m => m.id === id)?.nombre || id;
        const propuestas = ctx.agentes.map(a => ({ a, cadena: cadenaPorLabor(catalogo, a.id) })).filter(x => x.cadena.length);
        lista.replaceChildren();
        if (!propuestas.length) { aviso("Agrega primero algunos modelos gratuitos al catálogo.", "error"); return; }
        lista.appendChild(crear("li", "of-mod-titulo", "Cadena sugerida por labor: gratuitos, de proveedores distintos, el que mejor encaja primero."));
        for (const { a, cadena } of propuestas) {
            const li = crear("li", "of-mod-fila"), info = crear("div", "of-mod-info");
            info.append(crear("strong", "", `${a.nombre} · ${a.rol || ""}`), crear("small", "", cadena.map(nombre).join("  →  ")));
            li.appendChild(info); lista.appendChild(li);
        }
        const ap = crear("li", "of-mod-aplicar"), b = crear("button", "adm-btn adm-btn-primary", "Aplicar estas cadenas a los agentes");
        b.type = "button";
        b.addEventListener("click", async () => {
            b.disabled = true;
            try { for (const { a, cadena } of propuestas) await guardarAgente(ctx, a.id, { modelos: cadena }); aviso(`Listo: se cambiaron los modelos de ${propuestas.length} agentes.`, "success"); b.textContent = "Aplicado"; }
            catch (err) { b.disabled = false; aviso("No se pudo aplicar: " + (err.code || err.message), "error"); }
        });
        ap.appendChild(b); lista.appendChild(ap);
        aviso("Esto solo cambia el orden de modelos de cada agente; el catálogo no se toca.");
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
