// Reglas fijas de la pieza. Correr con: node --test cloudflare/reglas-pieza.test.mjs
// Los textos son los que dejaron los agentes en las piezas del 21 de diciembre de 2026.
import test from "node:test";
import assert from "node:assert/strict";
import { largoVoz, marcasEnVoz, sinMarcas, filtrarPedidos, datosMedidos, planCoherente, pideOtroCierre } from "./reglas-pieza.js";
import { avanzar } from "./produccion.js";

const guion = (n, extra = "") => ({ guion: { escenas: [
    { escena: "Una hoja de cálculo con un error en rojo que late", voz: (extra + "a".repeat(400)).slice(0, n - 26) },
    { tipo: "cierre", texto: "Hablemos de tu proyecto", subtexto: "@technologicsjdt", voz: "¡Hablemos de tu proyecto!" }] }, caption: "c" });
const BIEN = guion(270), CORTA = guion(198);

test("mide la voz como el validador de Python", () => {
    assert.equal(largoVoz(BIEN), 270); assert.equal(largoVoz(CORTA), 198);
    assert.deepEqual(marcasEnVoz(guion(270, "Con Claude, listo. ")), ["claude"]);
    assert.deepEqual(marcasEnVoz(guion(270, "Con Excel y WhatsApp ")), []);
});

test("quita los nombres de productos de IA y respeta el resto", () => {
    assert.equal(sinMarcas("Cómo Claude Opus 5.6 reduce los errores de facturación manual en pymes colombianas"), "Cómo la inteligencia artificial reduce los errores de facturación manual en pymes colombianas");
    assert.equal(sinMarcas("ChatGPT y Gemini 3.5 Flash para tu tienda"), "La inteligencia artificial para tu tienda");
    for (const s of ["Haz zoom a la meta del negocio", "Exporta de Excel a WhatsApp", "https://x.co/claude-opus", "Claudia factura a mano", "#Claude"]) assert.equal(sinMarcas(s), s);
});

test("descarta lo que ya cumple o no se puede cumplir", () => {
    const pedidos = [
        "Ampliar la locución total (voz) para que supere los 220 caracteres y cumpla el rango requerido.",
        "Aumentar la locución total para que supere estrictamente los 220 caracteres, ya que actualmente es muy corta.",
        "Incluir explícitamente la referencia a Claude Opus 5.6 dentro de la locución del guion.",
        "Asegurar que el CTA coincida exactamente con lo pedido en el brief ('Descubre cómo →').",
        "Asegurar que el texto del botón o cierre final coincida exactamente con el CTA requerido: “Descubre cómo →”"];
    const r = filtrarPedidos(pedidos, BIEN);
    assert.deepEqual(r.validas, []); assert.equal(r.descartadas.length, 5);
    assert.equal(filtrarPedidos(['Cambiar el campo "cta" a "Descubre cómo →"'], BIEN, "banner").validas.length, 0);
});

test("conserva los pedidos válidos", () => {
    const pedidos = [
        "Asegurar que las escenas mantengan transiciones fluidas sin elementos superpuestos.",
        "Incluir el campo 'texto' obligatorio (máximo 8 palabras) en todas las escenas del guion.",
        "Quitar la mención a Claude en la voz de la escena 2",
        "Cambiar el CTA «Descubre cómo» por «Hablemos de tu proyecto»",
        "Hacer la voz de la escena 1 más cercana, con una situación concreta",
        "El caption supera los 600 caracteres: recórtalo",
        "Reforzar el llamado a la acción con un beneficio claro"];
    assert.deepEqual(filtrarPedidos(pedidos, BIEN).validas, pedidos);
});

test("si la voz de verdad no cumple, el pedido lleva la cuenta exacta y va una sola vez", () => {
    const r = filtrarPedidos(["Ampliar la voz a 220 caracteres", "Extender la locución", "Mejorar el gancho"], CORTA);
    assert.equal(r.validas.length, 2); assert.match(r.validas[0], /tiene 198 caracteres/); assert.match(r.validas[0], /Agrega unos 62/);
    assert.match(datosMedidos(CORTA), /NO cumple/); assert.match(datosMedidos(BIEN), /270 caracteres: CUMPLE/);
});

test("el plan sale sin marcas y sin otro cierre", () => {
    const p = planCoherente({ tema: { titulo: "Cómo Claude Opus 5.6 reduce errores", url: "https://a.co/claude-opus-5-6" }, banner_tema: { titulo: "Inventario" },
        brief_guion: "Muestra facturas en papel. Menciona Claude Opus 5.6 como solución. Cierra con el CTA «Descubre cómo →».", brief_banner: "Tres señales de alerta." });
    assert.equal(p.tema.titulo, "Cómo la inteligencia artificial reduce errores"); assert.equal(p.tema.url, "https://a.co/claude-opus-5-6");
    assert.equal(p.brief_guion, "Muestra facturas en papel. Menciona la inteligencia artificial como solución."); assert.equal(p.brief_banner, "Tres señales de alerta.");
    assert.equal(pideOtroCierre("Llamado a la acción: «Hablemos de tu proyecto»"), false);
});

/* ---------- Dentro del flujo real (con Gemini de mentira) ---------- */
function memoria(docs) {
    return { docs, get: async (r) => docs[r] ? structuredClone(docs[r]) : null, set: async (r, d) => { docs[r] = { ...(docs[r] || {}), ...d }; },
        list: async (c) => Object.entries(docs).filter(([k]) => k.startsWith(c + "/")).map(([k, v]) => ({ id: k.split("/").pop(), ...structuredClone(v) })),
        where: async () => [], whereIn: async () => [], add: async () => ({}), borrar: async () => {}, incrementar: async () => {},
        lote: async (cs) => { for (const c of cs) docs[c.ruta] = { ...(docs[c.ruta] || {}), ...structuredClone(c.datos) }; } };
}
async function turno(etapa, trabajo, respuesta, { vuelta = 0 } = {}) {
    const ag = (id, nombre, rol, area) => ({ id, nombre, rol, area, activo: true, modelos: ["gemini:gemini-3.5-flash-lite"] });
    const fs = memoria({
        "Oficina/config": { areas: [{ id: "redaccion", nombre: "Redacción", lider: "maria" }, { id: "qa", nombre: "Calidad" }] },
        "Oficina/produccion": { enCurso: "p1" },
        "Agentes/guionista": ag("guionista", "Victoria", "Guionista de Reels", "redaccion"), "Agentes/maria": ag("maria", "Maria", "Jefe de redacción", "redaccion"),
        "Agentes/revisor": ag("revisor", "Tomás", "Revisor de calidad", "qa"), "Agentes/jefe": ag("jefe", "Teno", "Jefe de comunicaciones", "qa"),
        "Propuestas/p1": { id: "p1", estado: "produciendo", etapa, vuelta, trabajo, progreso: [{ rol: "x", estado: "trabajando", inicio: new Date().toISOString() }] } });
    const real = globalThis.fetch, pedidos = [];
    globalThis.fetch = async (url, op = {}) => { pedidos.push(String(op.body || "")); return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(respuesta) }] } }] }); };
    try { return { r: await avanzar({ GEMINI_API_KEY: "k" }, fs), p: fs.docs["Propuestas/p1"], pedidos }; } finally { globalThis.fetch = real; }
}
const base = () => ({ ctx: { tipo: "util", lecciones: "", temas: [] }, plan: { tema: { titulo: "Facturas" }, banner_tema: { titulo: "Inventario" }, brief_guion: "b", brief_banner: "b" }, guion: BIEN, banner: { banner: { titulo: "x" } } });

test("flujo: Tomás recalifica una sola vez cuando solo pidió algo falso", async () => {
    const mala = { nota: 7, fuertes: [], correcciones_guion: ["Ampliar la locución total para que supere los 220 caracteres"], correcciones_banner: [] };
    const a = await turno("revisar", base(), mala);
    assert.equal(a.r.siguiente, "revisar", JSON.stringify(a.r)); assert.equal(a.p.vuelta, 0);
    assert.match(a.pedidos.join(""), /270 caracteres: CUMPLE/);
    const b = await turno("revisar", a.p.trabajo, mala);
    assert.match(b.pedidos.join(""), /NO PROCEDEN/);
    assert.equal(b.r.siguiente, "corregir_guion");   // sigue baja: ahora sí corrige (mejora general), no entra en bucle
});

test("flujo: el jefe no devuelve por pedidos falsos, y sí por los reales", async () => {
    const rev = () => ({ ...base(), revJefe: { que: "guion", rol: "guionista", cont: { k: "siguiente", desde: "guion" }, jefe: "maria", historial: [] } });
    const falso = "Extender la locución a entre 220 y 340 caracteres";
    const a = await turno("revision_jefe", rev(), { veredicto: "devuelto", motivo: "Voz insuficiente", correcciones: [falso, "Mencionar Claude Opus 5.6"] });
    assert.equal(a.r.siguiente, "animar", JSON.stringify(a.r));
    const b = await turno("revision_jefe", rev(), { veredicto: "devuelto", motivo: "La locución total tiene menos de 220 caracteres", correcciones: [falso, "El gancho no muestra el problema"] });
    assert.equal(b.r.siguiente, "rehacer_jefe");
    assert.deepEqual(b.p.trabajo.revJefe.historial[0].correcciones, ["El gancho no muestra el problema"]);
    assert.doesNotMatch(b.p.trabajo.revJefe.historial[0].motivo, /220/);
});
