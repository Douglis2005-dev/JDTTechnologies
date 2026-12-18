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

/** Lo que más necesita cada labor (peso por etiqueta). */
export const LABORES = {
    jefe: { razona: 3, espanol: 2, rapido: 1 },
    investigador: { largo: 3, razona: 2, espanol: 1 },
    guionista: { espanol: 3, razona: 1, rapido: 1 },
    disenador: { rapido: 3, espanol: 1 },
    prospector: { rapido: 3, espanol: 2 },
    revisor: { razona: 3, espanol: 1 },
    qa: { razona: 3, codigo: 2, largo: 1 },
    seo: { razona: 2, espanol: 2, largo: 1 },
    posicionamiento: { rapido: 2, espanol: 1 },
    animador: { codigo: 3, razona: 3, largo: 1 },
    desarrollador: { codigo: 3, razona: 3, largo: 1 },
    general: { espanol: 2, razona: 1, rapido: 1 }
};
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
 * Labor de un agente: la que elegiste en su ficha; si no hay, la de su id (agentes de fábrica);
 * si tampoco, se deduce de su rol y, como último recurso, de sus instrucciones.
 */
export function laborDe(a) {
    if (a?.labor && LABORES[a.labor]) return a.labor;
    if (a?.esJefe) return "jefe";
    if (a?.id && LABORES[a.id]) return a.id;
    for (const texto of [a?.rol, a?.prompt]) {
        if (!texto) continue;
        for (const [labor, rx] of PISTAS_LABOR) if (rx.test(texto)) return labor;
    }
    return "general";
}

export const puntuar = (m, labor) => etiquetasDe(m.id, m.contexto).reduce((n, t) => n + (labor[t] || 0), 0);

/**
 * Cadena sugerida para un agente: los gratuitos del catálogo que mejor encajan con su labor, en orden de puntaje.
 * Entre modelos con el mismo puntaje se prefiere un proveedor que aún no esté en la cadena (si uno se queda sin cuota,
 * el siguiente no cae por lo mismo) y luego el de mayor límite diario. Si se sabe qué proveedores tienen clave,
 * los que no la tienen se saltan.
 */
export function cadenaPorLabor(catalogo, agente, largo = 3, conClave = null) {
    const labor = LABORES[laborDe(typeof agente === "string" ? { id: agente } : agente)];
    const sirve = (m) => m?.id && esGratis(m.id) && (!conClave?.length || conClave.includes(m.id.split(":")[0]));
    const quedan = (catalogo || []).filter(sirve).map(m => ({ m, p: puntuar(m, labor), prov: m.id.split(":")[0] }));
    const out = [], usados = new Set();
    while (out.length < largo && quedan.length) {
        quedan.sort((a, b) => b.p - a.p || (usados.has(a.prov) - usados.has(b.prov)) || (b.m.limiteDia || 0) - (a.m.limiteDia || 0));
        const { m, prov } = quedan.shift();
        out.push(m.id); usados.add(prov);
    }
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

/* ---------- Líneas del catálogo: proveedor:modelo | nombre | límite diario | contexto en miles (opcional) ---------- */
export const lineaModelo = (m) => `${m.id} | ${m.nombre} | ${m.limiteDia || 0}` + (m.contexto ? ` | ${Math.round(m.contexto / 1000)}k` : "");
export function leerLinea([id, nombre, lim, ctxK]) {
    const k = parseInt(String(ctxK || "").replace(/[^0-9]/g, ""), 10);
    return { id, nombre: nombre || id, limiteDia: Math.max(0, parseInt(lim, 10) || 0), ...(k > 0 ? { contexto: k * 1000 } : {}) };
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
        const catalogo = lineas().map(leerLinea);
        const nombre = (id) => catalogo.find(m => m.id === id)?.nombre || id;
        const provClave = await claves();
        const propuestas = ctx.agentes.map(a => ({ a, labor: laborDe(a), cadena: cadenaPorLabor(catalogo, a, 3, provClave) })).filter(x => x.cadena.length);
        lista.replaceChildren();
        if (!propuestas.length) { aviso(provClave.length ? "No hay modelos gratuitos con clave configurada en el catálogo." : "Agrega primero algunos modelos gratuitos al catálogo.", "error"); return; }
        lista.appendChild(crear("li", "of-mod-titulo", "Cadena sugerida por labor: gratuitos con clave, el que mejor encaja primero. La labor sale de la ficha del agente o de su rol."));
        for (const { a, labor, cadena } of propuestas) {
            const li = crear("li", "of-mod-fila"), info = crear("div", "of-mod-info");
            info.append(crear("strong", "", `${a.nombre} · ${a.rol || ""}`), crear("small", "of-mod-tags", "Labor: " + NOMBRE_LABOR[labor] + (a.labor ? "" : " (deducida)")), crear("small", "", cadena.map(nombre).join("  →  ")));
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
        aviso("Esto solo cambia el orden de modelos de cada agente; el catálogo no se toca. Si una labor quedó mal deducida, cámbiala en la ficha del agente.");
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
