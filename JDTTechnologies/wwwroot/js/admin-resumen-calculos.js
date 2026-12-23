/* ============================================
   JDT TECHNOLOGICS — Cuentas de «Resumen → Agentes y modelos»
   Archivo: wwwroot/js/admin-resumen-calculos.js (módulo ES sin DOM ni red; pruebas en cloudflare/resumen.test.mjs)
   ============================================ */
export const DIA = 86400000;
const BOGOTA = 5 * 3600000;
const PASO_MAX = 20 * 60000;        // un paso que quedó abierto (pausa, cuota agotada) no cuenta como horas de trabajo
const DE_AGENTE = /^agente[_:]/;
// OpenRouter da UNA cuota diaria para todos sus modelos gratuitos juntos (50 al día sin créditos comprados).
export const CUPO_OPENROUTER = 50;

// Cada proveedor conserva siempre su color. Validados para daltonismo sobre el fondo del panel.
const PROVEEDORES = { openrouter: ["OpenRouter", "#338ced"], groq: ["Groq", "#e76624"], gemini: ["Gemini", "#00a888"], cloudflare: ["Cloudflare", "#d28e05"], otros: ["Otros", "#e24d8b"] };

/* ---------- Formato ---------- */
export const numero = (n) => Math.round(n || 0).toLocaleString("es-CO");
export function duracion(ms) {
    const m = Math.round((ms || 0) / 60000);
    if (!m) return ms > 0 ? "< 1 min" : "0 min";
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
export const hora = (f) => new Date(f).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
export const claveDia = (t) => new Date(new Date(t).getTime() - BOGOTA).toISOString().slice(0, 10);
export const inicioDia = (t) => new Date(claveDia(t) + "T05:00:00Z").getTime();
const deClave = (k) => new Date(k + "T12:00:00Z");
export const diaCorto = (k) => deClave(k).toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).replace(/\.| de/g, "");
export const diaLargo = (k) => deClave(k).toLocaleDateString("es-CO", { day: "numeric", month: "long", timeZone: "UTC" });

/* ---------- Firestore por REST → objetos ---------- */
function valor(v) {
    if ("mapValue" in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, valor(x)]));
    if ("arrayValue" in v) return (v.arrayValue.values || []).map(valor);
    if ("integerValue" in v) return Number(v.integerValue);
    if ("nullValue" in v) return null;
    return Object.values(v)[0];
}
export const desdeFirestore = (d) => ({ id: d.name.split("/").pop(), ...Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, valor(v)])) });
const ms = (f) => { const t = f?.toDate ? f.toDate().getTime() : f ? new Date(f).getTime() : NaN; return Number.isFinite(t) ? t : 0; };

/* ---------- Modelos ---------- */
/** El mismo nombre de campo que usa el worker (cuotas.js → claveCampo). */
export const claveCampo = (id) => String(id).replace(/[^\w]+/g, "_").slice(0, 140);
const proveedorDe = (idOCampo) => { const p = String(idOCampo).split(/[:_]/)[0]; return PROVEEDORES[p] && p !== "otros" ? p : "otros"; };
const esPoolOpenRouter = (id) => /^openrouter:/.test(id) && (/:free$/.test(id) || id === "openrouter:openrouter/free");
const limpiarNombre = (m) => String(m.nombre || m.id).trim() || m.id;

/* ---------- Trabajos por agente ---------- */
export function trabajos({ propuestas = [], tareas = [], desde = 0 }, agentes = []) {
    const porId = new Map(agentes.map(a => [a.id, a])), porNombre = new Map(agentes.map(a => [String(a.nombre || "").toLowerCase(), a]));
    const filas = new Map(agentes.map(a => [a.id, { id: a.id, nombre: a.nombre || a.id, rol: a.rol || "", agente: a, trabajos: 0, errores: 0, ms: 0, modelos: {} }]));
    const sumar = (id, nombre, estado, cuando, dura, modelo) => {
        if (cuando < desde || (estado !== "hecho" && estado !== "error")) return;
        const a = porId.get(id) || porNombre.get(String(nombre || "").toLowerCase());
        const clave = a?.id || id;
        if (!clave) return;                                  // GitHub, el dueño y «Oficina» no son agentes
        if (!filas.has(clave)) filas.set(clave, { id: clave, nombre: nombre || clave, rol: "Ya no está en el equipo", agente: null, trabajos: 0, errores: 0, ms: 0, modelos: {} });
        const f = filas.get(clave);
        if (estado === "hecho") f.trabajos++; else f.errores++;
        f.ms += dura;
        const m = String(modelo || "").replace(/\s*\(tras.*$/, "");
        if (m) f.modelos[m] = (f.modelos[m] || 0) + 1;
    };
    for (const p of propuestas) for (const x of Array.isArray(p.progreso) ? p.progreso : []) {
        const ini = ms(x.inicio), fin = ms(x.fin) || ini;
        // QA que devuelve un cambio hizo su trabajo: el paso queda en rojo por el cambio, no porque ella fallara.
        const devolvio = x.rol === "qa" && x.estado === "error" && /\(QA\) lo devolvió/.test(x.detalle || "");
        sumar(x.agenteId, x.agente, devolvio ? "hecho" : x.estado, fin, Math.min(PASO_MAX, Math.max(0, fin - ini)), x.modelo);
    }
    for (const t of tareas) for (const x of Array.isArray(t.plan) ? t.plan : []) sumar(x.agente, "", x.estado, ms(t.creadoEn), 0, x.modelo);
    return [...filas.values()];
}

/* ---------- Uso por día y proveedor ---------- */
export function serieDias(dias = [], n = 14, hoy = claveDia(Date.now())) {
    const porDia = new Map(dias.map(d => [d.dia, d.uso || {}]));
    const primero = n ? null : dias.map(d => d.dia).sort()[0] || hoy;
    const total = n || Math.max(1, Math.round((deClave(hoy) - deClave(primero)) / DIA) + 1);
    const cols = [];
    for (let i = total - 1; i >= 0; i--) {
        const k = new Date(deClave(hoy).getTime() - i * DIA).toISOString().slice(0, 10), por = {};
        for (const [campo, v] of Object.entries(porDia.get(k) || {})) if (!DE_AGENTE.test(campo)) { const p = proveedorDe(campo); por[p] = (por[p] || 0) + v; }
        cols.push({ dia: k, por });
    }
    // Más de un mes: por semanas, para que las columnas se puedan leer y tocar en el celular.
    const semanal = cols.length > 31, grupos = [];
    if (semanal) for (let f = cols.length; f > 0; f -= 7) {
        const g = cols.slice(Math.max(0, f - 7), f), por = {};
        for (const c of g) for (const [p, v] of Object.entries(c.por)) por[p] = (por[p] || 0) + v;
        grupos.unshift({ dia: g[0].dia, por });
    }
    const columnas = (semanal ? grupos : cols).map(c => ({ ...c, total: Object.values(c.por).reduce((a, b) => a + b, 0), etiqueta: diaCorto(c.dia), etiquetaLarga: (semanal ? "Semana del " : "") + diaLargo(c.dia) }));
    const usados = new Set(columnas.flatMap(c => Object.keys(c.por)));
    return { semanal, columnas, proveedores: Object.entries(PROVEEDORES).filter(([id]) => usados.has(id)).map(([id, [nombre, color]]) => ({ id, nombre, color })) };
}
/** Marcas redondas para el eje: 0, 25, 50, 75, 100… */
export function escala(max) {
    const bruto = Math.max(1, max) / 4, p = 10 ** Math.floor(Math.log10(bruto));
    const paso = Math.max(1, [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= bruto && Number.isInteger(x)) || 10 * p);
    const tope = Math.ceil(max / paso) * paso || paso, marcas = [];
    for (let x = 0; x <= tope; x += paso) marcas.push(x);
    return { tope, marcas };
}

/* ---------- Todo junto ---------- */
const nivelDe = (pct) => (pct >= 100 ? "lleno" : pct >= 80 ? "alto" : "");
export function resumen(d, { agentes = [], catalogo = [], ahora = Date.now() }) {
    const hoyK = claveDia(ahora), dias = d.uso?.dias || [], usoHoy = dias.find(x => x.dia === hoyK)?.uso || {};
    const nombreModelo = new Map(catalogo.map(m => [m.id, limpiarNombre(m)]));
    const llamadas = {}, conLlamadas = [];
    for (const { dia, uso } of dias) for (const [k, v] of Object.entries(uso || {})) if (DE_AGENTE.test(k)) { const id = k.replace(DE_AGENTE, ""); llamadas[id] = (llamadas[id] || 0) + v; conLlamadas.push(dia); }

    const filas = trabajos(d, agentes).map(f => {
        const top = Object.entries(f.modelos).sort((a, b) => b[1] - a[1])[0]?.[0];
        return { ...f, llamadas: llamadas[claveCampo(f.id)] || 0, resultado: f.agente?.desempeno?.texto || "", modelo: top ? nombreModelo.get(top) || top.replace(/^[^:]+:/, "") : "" };
    }).sort((a, b) => b.trabajos - a.trabajos || b.ms - a.ms || a.nombre.localeCompare(b.nombre));

    const hastaDe = (campo) => { const h = ms(d.cuotas?.[campo]?.hasta); return h > ahora ? h : 0; };
    const pool = hastaDe("pool_openrouter_free"), dueno = (id) => agentes.find(a => a.modelos?.[0] === id)?.nombre || "";
    const vistos = new Set();
    const modelos = catalogo.filter(m => m?.id && !vistos.has(m.id) && vistos.add(m.id)).map(m => {
        const campo = claveCampo(m.id), usadas = usoHoy[campo] || 0, limite = m.limiteDia || 0, pct = limite ? Math.round(usadas / limite * 100) : 0;
        const propio = hastaDe(campo), hasta = Math.max(propio, esPoolOpenRouter(m.id) ? pool : 0);
        return { id: m.id, nombre: limpiarNombre(m), proveedor: PROVEEDORES[proveedorDe(m.id)][0], usadas, limite, pct, nivel: nivelDe(pct), dueno: dueno(m.id),
            sinCupoHasta: hasta || null, motivo: hasta ? (propio === hasta ? d.cuotas[campo].motivo : "cuota compartida de OpenRouter") || "" : "" };
    }).sort((a, b) => b.pct - a.pct || b.usadas - a.usadas || a.nombre.localeCompare(b.nombre));

    const gratisOR = modelos.filter(m => esPoolOpenRouter(m.id)), bolsas = [];
    if (gratisOR.length > 1) {
        const usadas = gratisOR.reduce((n, m) => n + m.usadas, 0), pct = Math.round(usadas / CUPO_OPENROUTER * 100);
        bolsas.push({ nombre: "OpenRouter, gratuitos juntos", proveedor: "OpenRouter", usadas, limite: CUPO_OPENROUTER, pct, nivel: nivelDe(pct), sinCupoHasta: pool || null, motivo: pool ? d.cuotas.pool_openrouter_free.motivo || "" : "" });
    }
    const conLimite = modelos.filter(m => m.limite), cupo = conLimite.reduce((n, m) => n + m.limite, 0);
    const usadas = Object.entries(usoHoy).reduce((n, [k, v]) => n + (DE_AGENTE.test(k) ? 0 : v), 0);
    const pct = cupo ? Math.round(conLimite.reduce((n, m) => n + Math.min(m.limite, m.usadas), 0) / cupo * 100) : 0;
    const piezas = (d.propuestas || []).filter(p => p.clase !== "cambio" && ms(p.creadaEn) >= (d.desde || 0));
    return {
        agentes: filas, modelos, bolsas, llamadasDesde: conLlamadas.sort()[0] || "",
        hoy: { usadas, cupo, pct },
        sinCupo: modelos.filter(m => m.sinCupoHasta).sort((a, b) => a.sinCupoHasta - b.sinCupoHasta),
        piezas: { total: piezas.length, publicadas: piezas.filter(p => p.estado === "publicada").length },
        serie: serieDias(dias, d.dias, hoyK)
    };
}
