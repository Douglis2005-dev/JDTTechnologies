// Pruebas del revisor visual. Correr con: node --test cloudflare/revisor-visual.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { revisarVisual, normalizarVisual, visualBloquea, erroresVisuales, aBase64, pedidoVisual } from "./revisor-visual.js";
import { chatConCadena } from "./oficina.js";
import { previaLista, leerJSON, limiteDe } from "./produccion.js";

const ayudas = { leerJSON, limiteDe };
const PIEZA = { guion: { hyperframes: "<!doctype html>", escenas: [{ tipo: "hyperframes", escena: "Un chat", voz: "Hola", texto: "Hola" }, { tipo: "cierre", texto: "Hablemos" }] }, tema: { titulo: "Pedidos" }, banner_tema: { titulo: "Inventario" }, banner: { titulo: "x" } };
const GRAVE = { nota: 4, problemas: [{ pieza: "reel", escena: 1, grave: true, que: "La escena está vacía" }, { pieza: "banner", grave: true, que: "Texto encimado" }, { pieza: "reel", grave: false, que: "Poco aire" }] };

/** fetch de mentira: la hoja de cuadros, Gemini y GitHub. */
function conRed(respuestaGemini, fn) {
    const real = globalThis.fetch, pedidos = [];
    globalThis.fetch = async (url, op = {}) => {
        url = String(url); pedidos.push({ url, cuerpo: typeof op.body === "string" ? op.body : "" });
        if (url.includes("raw.githubusercontent.com")) return new Response(new Uint8Array([255, 216, 255, 1]));
        if (url.includes("generativelanguage")) {
            const r = typeof respuestaGemini === "function" ? respuestaGemini(op.body) : respuestaGemini;
            return r instanceof Response ? r : Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] });
        }
        return new Response(null, { status: 204 });
    };
    return Promise.resolve(fn(pedidos)).finally(() => { globalThis.fetch = real; });
}
function memoria(docs) {
    return {
        docs, get: async (r) => docs[r] ? structuredClone(docs[r]) : null,
        set: async (r, d) => { docs[r] = { ...(docs[r] || {}), ...d }; },
        list: async (c) => Object.entries(docs).filter(([k]) => k.startsWith(c + "/")).map(([k, v]) => ({ id: k.split("/").pop(), ...v })),
        where: async () => [], whereIn: async () => [], add: async () => ({}), borrar: async () => {}, incrementar: async () => {}, lote: async (cs) => { for (const c of cs) docs[c.ruta] = { ...(docs[c.ruta] || {}), ...c.datos }; }
    };
}
const COMMIT = "a".repeat(40);
const resultado = (extra = {}) => ({ base: "2026-12-21-x", video: "videos/x.mp4", banner: "banners/x.png", guion: "videos/x.json", duracion_s: 18, voz: { motor: "local" },
    informe: { resumen: "ok", graves: [], avisos: [], revision: "borradores/2026-12-21-x.revision.jpg", ...extra } });

test("la imagen viaja a Gemini y nunca a un modelo de solo texto", () => conRed({ nota: 9, problemas: [] }, async (pedidos) => {
    const v = await revisarVisual({ GEMINI_API_KEY: "k", GROQ_API_KEY: "k" }, PIEZA, "https://raw.githubusercontent.com/a/b.jpg", {}, { id: "tomas", modelos: ["groq:openai/gpt-oss-120b", "gemini:gemini-3.5-flash-lite"] }, ayudas);
    assert.equal(v.nota, 9); assert.equal(v.modelo, "gemini:gemini-3.5-flash-lite"); assert.equal(visualBloquea(v), false);
    const g = JSON.parse(pedidos.find(x => x.url.includes("generativelanguage")).cuerpo);
    assert.deepEqual(g.contents.at(-1).parts[1], { inlineData: { mimeType: "image/jpeg", data: aBase64(new Uint8Array([255, 216, 255, 1])) } });
    assert.ok(!pedidos.some(x => x.url.includes("groq")));
}));
test("sin imágenes, el pedido a Gemini queda igual que antes", () => conRed({ a: 1 }, async (pedidos) => {
    await chatConCadena({ GEMINI_API_KEY: "k" }, { modelos: [{ id: "gemini:x" }], mensajes: [{ role: "user", content: "hola" }], json: true });
    assert.deepEqual(JSON.parse(pedidos[0].cuerpo).contents, [{ role: "user", parts: [{ text: "hola" }] }]);
}));
test("si el modelo falla o está apagado, la pieza no se frena", async () => {
    await conRed(() => new Response("no", { status: 400 }), async () => {
        const v = await revisarVisual({ GEMINI_API_KEY: "k" }, PIEZA, "https://raw.githubusercontent.com/a", {}, null, ayudas);
        assert.ok(v.sinRevisar); assert.equal(visualBloquea(v), false);
    });
    assert.equal(await revisarVisual({}, PIEZA, "https://x", { revisorVisual: { activa: false } }, null, ayudas), null);
    assert.equal(await revisarVisual({}, PIEZA, "", {}, null, ayudas), null);
});
test("cada fallo grave va a quien lo corrige; los leves no bloquean", () => {
    const v = normalizarVisual(GRAVE);
    assert.ok(visualBloquea(v));
    assert.deepEqual(erroresVisuales(v), ["animador: revisión visual, escena 1: La escena está vacía", "banner: revisión visual: Texto encimado"]);
    assert.equal(visualBloquea(normalizarVisual({ nota: 8, problemas: [{ que: "Poco aire", grave: false }] })), false);
    assert.equal(normalizarVisual({ nota: "alta" }), null);
    assert.ok(pedidoVisual(PIEZA).includes("Inventario"));
});
const agentes = () => ({ "Agentes/lia": { rol: "Animador", nombre: "Lía", activo: true, modelos: ["gemini:x"] }, "Agentes/pablo": { rol: "Diseñador", nombre: "Pablo", activo: true, modelos: ["gemini:x"] }, "Agentes/tomas": { rol: "Revisor", nombre: "Tomás", activo: true, modelos: ["gemini:x"] } });
const HTML = `<!doctype html><html><body><div id="root" data-composition-id="main"><div data-escena="1"></div></div><script>window.__timelines["main"]=1</script></body></html>`;
const segun = (cuerpo) => cuerpo.includes("inlineData") ? GRAVE : cuerpo.includes("rechazó este banner") ? { banner: { titulo: "Nuevo" } } : { hyperframes: HTML };

test("previaLista: con fallos graves corrige y vuelve a validar, sin llegar a la bandeja", () => conRed(segun, async (pedidos) => {
    const fs = memoria({ "Propuestas/p1": { ...PIEZA, estado: "previsualizando" }, ...agentes() });
    const r = await previaLista({ GEMINI_API_KEY: "k", GITHUB_TOKEN: "t", __fsPruebas: fs }, { id: "p1", ok: true, resultado: resultado(), commit: COMMIT }, fs);
    assert.equal(r.estado, "validando");
    const p = fs.docs["Propuestas/p1"];
    assert.equal(p.renderReparaciones, 1); assert.equal(p.banner.titulo, "Nuevo"); assert.equal(p.guion.hyperframes, HTML);
    assert.ok(pedidos.some(x => x.url.includes(`/${COMMIT}/previas/p1/borradores/`)));
    assert.ok(pedidos.some(x => x.cuerpo.includes("oficina-validar")));
}));
test("previaLista: tras dos correcciones llega marcada; con render antiguo (sin hoja) sigue como hoy", () => conRed(segun, async () => {
    const fs = memoria({ "Propuestas/p1": { ...PIEZA, renderReparaciones: 2 }, "Propuestas/p2": { ...PIEZA }, ...agentes() });
    const env = { GEMINI_API_KEY: "k", GITHUB_TOKEN: "t", __fsPruebas: fs };
    assert.equal((await previaLista(env, { id: "p1", ok: true, resultado: resultado(), commit: COMMIT }, fs)).estado, "pendiente");
    assert.equal(fs.docs["Propuestas/p1"].previa.visual.nota, 4);
    assert.equal((await previaLista(env, { id: "p2", ok: true, resultado: resultado({ revision: undefined }), commit: COMMIT }, fs)).estado, "pendiente");
    assert.equal(fs.docs["Propuestas/p2"].previa.visual, null);
}));
