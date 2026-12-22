// Pruebas del reparto de modelos: node --test cloudflare/reparto.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { asignar, bolsaDe, encaje, fichaModelo, motivoNoApto, perfilDe, repartir, repartoDe } from "../JDTTechnologies/wwwroot/js/admin-oficina-reparto.js";
import { esGratis, laborDe } from "../JDTTechnologies/wwwroot/js/admin-oficina-modelos.js";
import { ordenarConReparto, repartoActivo, clasificarError, _reiniciarCache } from "./cuotas.js";
import { chatConCadena, estadoModelos } from "./oficina.js";

// El catálogo y el equipo reales del 2026-12-22.
const CATALOGO = `gemini:gemini-3.5-flash-lite|500 gemini:gemini-3.8-flash|20 groq:openai/gpt-oss-120b|60 groq:openai/gpt-oss-20b|60 openrouter:google/gemma-4-31b-it:free|15
openrouter:google/gemma-4-26b-a4b-it:free|10 openrouter:nvidia/nemotron-3.5-lightning:free|0 openrouter:openrouter/free|0 openrouter:meta/muse-ember-1.1:free|8 openrouter:scaledown/toolcall:free|8
openrouter:nvidia/nemotron-3.5-super-vl:free|8 openrouter:~z-ai/glm-latest:free|8 openrouter:z-ai/glm-5.3:free|8 openrouter:liquid/lfm-3-1.7b:free|8 openrouter:prime-intellect/intellect-4:free|8
cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast|40 cloudflare:@cf/openai/gpt-oss-120b|25 cloudflare:@cf/mistralai/mistral-small-3.1-24b-instruct|60 cloudflare:@cf/google/gemma-3-12b-it|80
groq:meta-llama/llama-4-scout-17b-16e-instruct|200 groq:qwen/qwen3.8-27b|60 groq:llama-3.3-70b-versatile|200 groq:qwen/qwen3-32b|200 openrouter:nvidia/nemotron-3-ultra-550b-a55b:free|25`
    .split(/\s+/).map(x => { const i = x.lastIndexOf("|"); return { id: x.slice(0, i), nombre: x.slice(0, i), limiteDia: +x.slice(i + 1) }; });
const EQUIPO = [["jefe", "Jefe de comunicaciones", "contenido"], ["investigador", "Investigador de tendencias", "contenido"], ["prospector", "Prospección de clientes", "contenido"],
    ["dana", "Investigador de tecnología", "contenido"], ["douglas", "Jefe de IT", "it"], ["seo", "Especialista SEO", "it"], ["juan", "Desarrollador de software", "it"], ["posicionamiento", "Posicionamiento web (SEO)", "it"],
    ["revisor", "Revisor de calidad", "qa"], ["sofia", "QA tester", "qa"], ["marco", "Jefe de calidad", "qa"], ["guionista", "Guionista de Reels", "redaccion"], ["maria", "Jefe de redacción", "redaccion"],
    ["disenador", "Diseñador de banners", "diseno"], ["lia", "Animador de escenas", "diseno"], ["andrea", "Jefe de diseño", "diseno"]].map(([id, rol, area]) => ({ id, nombre: id, rol, area, esJefe: id === "jefe" }));
const reparte = (extra = {}, equipo = EQUIPO, cat = CATALOGO) => repartir(cat, equipo, { laborDe, esGratis, ...extra });
const de = (r, id) => r.agentes.find(x => x.a.id === id);

test("ningún modelo tiene dos dueños y los 16 agentes quedan con uno propio", () => {
    const r = reparte(), todos = r.agentes.flatMap(x => x.modelos);
    assert.equal(r.agentes.filter(x => x.modelos.length).length, 16);
    assert.equal(new Set(todos).size, todos.length);
    assert.ok(r.reserva.every(id => !todos.includes(id)));
});

test("los modelos que no sirven se apartan y se explica por qué", () => {
    const fuera = Object.fromEntries(reparte().fuera.map(f => [f.m.id, f.motivo]));
    assert.match(fuera["openrouter:scaledown/toolcall:free"], /otra tarea/);
    assert.match(fuera["openrouter:liquid/lfm-3-1.7b:free"], /muy pequeño/);
    assert.match(fuera["openrouter:~z-ai/glm-latest:free"], /mismo modelo/);
    assert.match(fuera["openrouter:openrouter/free"], /respaldo/);
    assert.match(motivoNoApto({ id: "groq:x/modelo-70b" }, { existe: false }), /ya no lo ofrece/);
    const sinGroq = reparte({ estado: { conClave: ["gemini", "openrouter", "cloudflare"] } });
    assert.ok(sinGroq.agentes.every(x => x.modelos.every(id => !id.startsWith("groq:"))));
});

test("lo que necesita un agente sale de su ficha de hoy, no de su id", () => {
    assert.equal(laborDe({ id: "investigador", rol: "Jefe de IT" }), "jefe");
    assert.equal(laborDe({ id: "revisor", rol: "Guionista de blogs" }), "guionista");
    assert.equal(laborDe({ id: "seo", rol: "" }), "seo");
    const antes = perfilDe({ id: "n", rol: "Asistente" }, "general"), despues = perfilDe({ id: "n", rol: "Asistente", prompt: "Escribes scripts de Python, corriges código y revisas la API del repositorio en GitHub." }, "general");
    assert.ok(despues.necesita.codigo > antes.necesita.codigo + .2);
    assert.equal(despues.principales[0], "codigo");
    assert.ok(Math.abs(Object.values(despues.necesita).reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test("cambiar las instrucciones de un agente cambia el modelo que se le sugiere", () => {
    const cat = [{ id: "groq:qwen/qwen3-coder-32b", limiteDia: 100 }, { id: "groq:mistral-24b", limiteDia: 100 }];
    const dos = (prompt) => reparte({}, [{ id: "a", rol: "Asistente", prompt }, { id: "b", rol: "Asistente", prompt: "" }], cat).agentes[0].modelos[0];
    assert.equal(dos("Programas en python, revisas código y scripts del repositorio de github"), "groq:qwen/qwen3-coder-32b");
    assert.equal(dos("Redactas mensajes, textos, captions y titulares con buena ortografía"), "groq:mistral-24b");
});

test("quien más trabaja recibe cuota de sobra y quien maneja archivos largos no recibe un modelo que los corta", () => {
    const r = reparte({ estado: { info: { "groq:openai/gpt-oss-120b": { topeTokens: 8000 }, "groq:openai/gpt-oss-20b": { topeTokens: 8000 }, "groq:qwen/qwen3-32b": { topeTokens: 6000 }, "groq:qwen/qwen3.8-27b": { topeTokens: 6000 } } } });
    for (const id of ["guionista", "lia", "juan"]) assert.ok(CATALOGO.find(m => m.id === de(r, id).modelos[0]).limiteDia >= 40, id);
    assert.ok(!/gpt-oss|qwen/.test(de(r, "juan").modelos[0].replace("cloudflare", "")) || de(r, "juan").modelos[0].startsWith("cloudflare"));
});

test("lo que ya le funcionó a un agente pesa, y un modelo de pago nunca se reparte solo", () => {
    const cat = [{ id: "groq:llama-3.3-70b-versatile", limiteDia: 100 }, { id: "cloudflare:@cf/meta/llama-3.3-70b", limiteDia: 100 }, { id: "openai:gpt-6", limiteDia: 0 }];
    const eq = [{ id: "x", rol: "Guionista" }];
    const sin = reparte({}, eq, cat).agentes[0].modelos[0], otro = cat.find(m => m.id !== sin && !m.id.startsWith("openai")).id;
    assert.equal(reparte({ estado: { aciertos: { x: { [sin]: 0, [otro]: 1 } } } }, eq, cat).agentes[0].modelos[0], otro);
    assert.ok(reparte({}, eq, cat).fuera.some(f => f.m.id === "openai:gpt-6"));
});

test("con menos modelos que agentes, escogen primero los que más trabajan y nadie repite", () => {
    const r = reparte({}, EQUIPO, CATALOGO.slice(0, 5)), con = r.agentes.filter(x => x.modelos.length);
    assert.equal(con.length, 5);
    assert.ok(con.every(x => x.perfil.carga >= 3));
    assert.equal(new Set(con.map(x => x.modelos[0])).size, 5);
    assert.deepEqual(reparte({}, EQUIPO, []).agentes.map(x => x.modelos.length), Array(16).fill(0));
});

test("avisa qué modelos comparten una sola cuota", () => {
    assert.equal(bolsaDe("openrouter:a/b:free"), bolsaDe("openrouter:c/d:free"));
    assert.notEqual(bolsaDe("groq:a"), bolsaDe("groq:b"));
    assert.ok(reparte().compartidas.some(c => c.bolsa === "openrouter" && c.quienes.length > 1));
});

test("la asignación es la mejor posible (contra fuerza bruta)", () => {
    let s = 7; const azar = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let k = 0; k < 60; k++) {
        const n = 1 + k % 4, m = n + k % 3, v = Array.from({ length: n }, () => Array.from({ length: m }, azar)), a = asignar(v);
        const mejor = (i, u) => i === n ? 0 : Math.max(...v[i].map((x, j) => (u.has(j) ? -1 : x + mejor(i + 1, new Set([...u, j])))));
        assert.equal(new Set(a).size, n);
        assert.ok(Math.abs(a.reduce((t, j, i) => t + v[i][j], 0) - mejor(0, new Set())) < 1e-9);
    }
    assert.ok(encaje(perfilDe({}, "guionista"), fichaModelo({ id: "gemini:gemini-3.8-flash" })) > encaje(perfilDe({}, "guionista"), fichaModelo({ id: "x:raro-7b" })));
});

const REPARTO = { activo: true, duenos: [{ modelo: "groq:a", agente: "vic" }, { modelo: "groq:b", agente: "lia" }, { modelo: "gemini:c", agente: "tom" }], reserva: ["groq:r1", "groq:r2"] };
const CAT = ["groq:a", "groq:b", "gemini:c", "groq:r1", "groq:r2", "groq:z"].map(id => ({ id, limiteDia: 100 }));

test("al trabajar: lo suyo, luego la reserva, y lo de otro solo al final y con más cupo libre", () => {
    const ids = (ag, pide, uso) => ordenarConReparto(pide.map(id => ({ id, limiteDia: 100 })), CAT, REPARTO, ag, uso).map(m => m.id);
    const v = ids("vic", ["groq:a", "gemini:c"], { groq_b: 90 });          // «gemini:c» viene de los respaldos de fábrica, pero es de Tomás
    assert.equal(v[0], "groq:a");
    assert.deepEqual(new Set(v.slice(1, 3)), new Set(["groq:r1", "groq:r2"]));
    assert.deepEqual(v.slice(3), ["gemini:c", "groq:b", "groq:z"]);
    assert.deepEqual(new Set(EQUIPO.map(a => ids(a.id, [])[0])).size, 2);   // no todos caen en el mismo de reserva
    assert.equal(repartoActivo(REPARTO), true);
    assert.equal(repartoActivo({ activo: true, duenos: [] }), false);
});

test("guardar el reparto: el principal de uno manda sobre el respaldo de otro", () => {
    const r = repartoDe([{ id: "a", modelos: ["m1", "m2"] }, { id: "b", modelos: ["m2"] }, { id: "c", modelos: ["m3"], activo: false }], ["m1", "m3"]);
    assert.deepEqual(r.duenos, [{ modelo: "m1", agente: "a" }, { modelo: "m2", agente: "b" }]);
    assert.deepEqual(r.reserva, ["m3"]);
});

const fsFalso = (docs) => ({ get: async (p) => docs[p] || null, set: async () => {}, incrementar: async () => {}, list: async (c) => docs[c] || [] });

test("el enrutador usa el modelo de cada agente aunque pidan lo mismo", async () => {
    const usados = [], antes = globalThis.fetch;
    globalThis.fetch = async (url, o) => { usados.push(JSON.parse(o.body).model); return new Response(JSON.stringify({ choices: [{ message: { content: "hola" } }] })); };
    try {
        const env = { GROQ_API_KEY: "x", __fsPruebas: fsFalso({ "Oficina/config": { modelos: CAT, reparto: REPARTO } }) };
        for (const agente of ["vic", "lia"]) { _reiniciarCache(); await chatConCadena(env, { modelos: [{ id: "groq:a" }, { id: "groq:b" }], mensajes: [{ role: "user", content: "hola" }], agente }); }
        assert.deepEqual(usados, ["a", "b"]);
        env.__fsPruebas = fsFalso({ "Oficina/config": { modelos: CAT } });    // sin reparto todo sigue como antes
        _reiniciarCache(); await chatConCadena(env, { modelos: [{ id: "groq:b" }, { id: "groq:a" }], mensajes: [{ role: "user", content: "hola" }], agente: "vic" });
        assert.equal(usados.at(-1), "b");
    } finally { globalThis.fetch = antes; _reiniciarCache(); }
});

test("el estado de los modelos sale de los proveedores, las cuotas y la hoja de vida", async () => {
    _reiniciarCache();
    const env = { GROQ_API_KEY: "x", __fsPruebas: fsFalso({ "Oficina/config": { modelos: [{ id: "groq:a" }, { id: "groq:viejo" }, { id: "openrouter:e:free" }] },
        "Oficina/cuotas": { tope_groq_a: { id: "groq:a", limite: 8000 }, x: { id: "openrouter:e:free", motivo: "el modelo no existe (quítalo del catálogo)", hasta: new Date(Date.now() + 1e6).toISOString() } },
        Agentes: [{ id: "juan", rol: "Desarrollador de software" }], OficinaDesempeno: [{ id: "p-desarrollador-de-software", modelos: { a: { id: "groq:a", intentos: 8, aciertos: 7 } } }] }) };
    const e = await estadoModelos(env, async () => ({ a: { contexto: 131072 } }));
    assert.deepEqual(e.info, { "groq:a": { existe: true, contexto: 131072, topeTokens: 8000 }, "groq:viejo": { existe: false }, "openrouter:e:free": { existe: false } });
    assert.equal(e.aciertos.juan["groq:a"], .8);
    _reiniciarCache();
});

test("un modelo que dejó de ser gratis se salta en vez de reintentarlo en cada pedido", () => {
    assert.match(clasificarError("openrouter:baidu/ernie:free", 'HTTP 404: {"error":{"message":"This model is unavailable for free. The paid version is available now"}}')[0].motivo, /no existe/);
});
