// Pruebas de «Resumen → Agentes y modelos»: node --test cloudflare/resumen.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as c from "../JDTTechnologies/wwwroot/js/admin-resumen-calculos.js";
import { sumarUsoDia, usoPorDias, usoDelDia, _reiniciarCache } from "./cuotas.js";
import { chatConCadena } from "./oficina.js";

const AHORA = Date.parse("2026-12-23T22:00:00Z");       // 5 p. m. en Bogotá
const EQUIPO = [{ id: "guionista", nombre: "Victoria", rol: "Guionista", modelos: ["gemini:g"], desempeno: { texto: "8/10 piezas aprobadas" } }, { id: "lia", nombre: "Lía", rol: "Animadora", modelos: ["groq:q"] }, { id: "juan", nombre: "Juan", rol: "Desarrollador" }];
const CATALOGO = [{ id: "gemini:g", nombre: "Gemini", limiteDia: 20 }, { id: "groq:q", nombre: "Qwen", limiteDia: 100 }, { id: "openrouter:a:free", nombre: "A", limiteDia: 8 }, { id: "openrouter:b:free", nombre: "B", limiteDia: 0 }];
const paso = (agenteId, agente, estado, inicio, min, modelo = "") => ({ agenteId, agente, estado, inicio, fin: new Date(Date.parse(inicio) + min * 60000).toISOString(), modelo });
const DATOS = {
    dias: 7, desde: c.inicioDia(AHORA) - 6 * c.DIA,
    propuestas: [
        { creadaEn: "2026-12-23T14:00:00Z", estado: "publicada", progreso: [paso("guionista", "Victoria", "hecho", "2026-12-23T14:00:00Z", 2, "gemini:g (tras 1 fallido)"), paso("", "Lía", "hecho", "2026-12-23T14:05:00Z", 300), paso("", "GitHub", "hecho", "2026-12-23T14:10:00Z", 20), { agente: "Tú", estado: "hecho", inicio: "2026-12-23T15:00:00Z" }] },
        { creadaEn: "2026-12-22T14:00:00Z", estado: "error", progreso: [paso("guionista", "Victoria", "hecho", "2026-12-22T14:00:00Z", 3, "gemini:g"), paso("lia", "Lía", "error", "2026-12-22T14:05:00Z", 1), paso("guionista", "Victoria", "hecho", "2026-12-01T14:00:00Z", 3)] },
        { clase: "cambio", creadaEn: "2026-12-22T14:00:00Z", estado: "cambio_listo", progreso: [paso("viejo", "Pedro", "hecho", "2026-12-22T14:00:00Z", 1)] }
    ],
    tareas: [{ creadoEn: "2026-12-23T10:00:00Z", plan: [{ agente: "guionista", estado: "hecho", modelo: "groq:q" }, { agente: "lia", estado: "pendiente" }] }],
    uso: { dias: [{ dia: "2026-12-22", uso: { gemini_g: 4 } }, { dia: "2026-12-23", uso: { gemini_g: 17, groq_q: 10, openrouter_a_free: 8, openrouter_b_free: 40, agente_guionista: 30 } }] },
    cuotas: { pool_openrouter_free: { hasta: "2026-12-24T00:05:00Z", motivo: "cuota del día" }, groq_q: { hasta: "2026-12-23T20:00:00Z", motivo: "límite por minuto" } }
};
const R = c.resumen(DATOS, { agentes: EQUIPO, catalogo: CATALOGO, ahora: AHORA });
const ag = (id) => R.agentes.find(f => f.id === id), mo = (id) => R.modelos.find(m => m.id === id);

test("cuenta los trabajos de cada agente dentro del rango y deja fuera a GitHub y al dueño", () => {
    assert.equal(R.agentes[0].nombre, "Victoria");
    assert.equal(ag("guionista").trabajos, 3);                      // dos piezas y una tarea; la del 1 de diciembre queda fuera
    assert.deepEqual([ag("lia").trabajos, ag("lia").errores], [1, 1]);   // un paso viejo sin agenteId se reconoce por el nombre
    assert.equal(ag("juan").trabajos, 0);                           // quien no trabajó también sale
    assert.equal(ag("viejo").rol, "Ya no está en el equipo");
    assert.equal(R.agentes.length, 4);
});
test("cuando QA devuelve un cambio cuenta como trabajo suyo, no como error", () => {
    const qa = (detalle) => ({ rol: "qa", ...paso("sofia", "Sofía", "error", "2026-12-23T14:00:00Z", 1), detalle });
    const [f] = c.trabajos({ propuestas: [{ progreso: [qa("Sofía (QA) lo devolvió:\n- falta probar"), qa("Ningún modelo respondió")] }] }, [{ id: "sofia", nombre: "Sofía" }]);
    assert.deepEqual([f.trabajos, f.errores], [1, 1]);
});
test("un paso que quedó abierto horas no infla el tiempo", () => {
    assert.equal(c.duracion(ag("lia").ms), "21 min");
    assert.equal(c.duracion(ag("guionista").ms), "5 min");
    assert.equal(c.duracion(3 * 3600000 + 5 * 60000), "3 h 5 min");
});
test("muestra las llamadas, el resultado y el modelo que más usó", () => {
    assert.deepEqual([ag("guionista").llamadas, ag("guionista").modelo, ag("guionista").resultado], [30, "Gemini", "8/10 piezas aprobadas"]);
    assert.equal(R.llamadasDesde, "2026-12-23");
});
test("cuota de hoy: usadas contra límite, avisos y modelos sin cupo", () => {
    assert.deepEqual([mo("gemini:g").usadas, mo("gemini:g").pct, mo("gemini:g").nivel], [17, 85, "alto"]);
    assert.equal(mo("openrouter:a:free").nivel, "lleno");
    assert.equal(mo("groq:q").sinCupoHasta, null);                  // esa pausa ya pasó
    assert.match(mo("openrouter:b:free").motivo, /compartida/);
    assert.equal(mo("gemini:g").dueno, "Victoria");
    assert.deepEqual([R.bolsas[0].usadas, R.bolsas[0].limite], [48, 50]);
    assert.equal(R.sinCupo.length, 2);
    assert.deepEqual(R.hoy, { usadas: 75, cupo: 128, pct: 27 });    // los agentes no se suman como si fueran modelos
    assert.deepEqual(R.piezas, { total: 2, publicadas: 1 });
});
test("uso por día: todos los días del rango y por semanas si es largo", () => {
    assert.equal(R.serie.columnas.length, 7);
    assert.deepEqual(R.serie.columnas.at(-1).por, { gemini: 17, groq: 10, openrouter: 48 });
    assert.deepEqual(R.serie.proveedores.map(p => p.id), ["openrouter", "groq", "gemini"]);
    const largo = c.serieDias(DATOS.uso.dias, 90, "2026-12-23");
    assert.ok(largo.semanal && largo.columnas.length === 13 && largo.columnas.at(-1).total === 79);
    assert.equal(c.serieDias(DATOS.uso.dias, 0, "2026-12-23").columnas.length, 2);
    for (const n of [1, 3, 7, 44, 99, 260, 1234]) { const e = c.escala(n); assert.ok(e.tope >= n && e.marcas.length <= 6 && e.marcas.every(Number.isInteger), String(n)); }
});
test("sin datos no se cae", () => {
    const v = c.resumen({ propuestas: [], tareas: [], uso: null, cuotas: {}, dias: 14, desde: 0 }, { agentes: [], catalogo: [] });
    assert.equal(v.hoy.usadas + v.modelos.length + v.agentes.length, 0);
});
test("lee los valores de Firestore por REST", () => {
    const d = c.desdeFirestore({ name: "a/b/x1", fields: { estado: { stringValue: "publicada" }, n: { integerValue: "3" }, creadaEn: { timestampValue: "2026-12-23T14:00:00Z" }, progreso: { arrayValue: { values: [{ mapValue: { fields: { agente: { stringValue: "Lía" }, ok: { booleanValue: false } } } }] } }, vacio: { arrayValue: {} } } });
    assert.deepEqual(d, { id: "x1", estado: "publicada", n: 3, creadaEn: "2026-12-23T14:00:00Z", progreso: [{ agente: "Lía", ok: false }], vacio: [] });
});
test("el worker cuenta el modelo y el agente en una sola petición", async () => {
    _reiniciarCache();
    const pedidos = [], fs = { get: async () => null, incrementarVarios: async (ruta, s) => { pedidos.push([ruta, s]); } };
    await sumarUsoDia(fs, "groq:q", "agente:guionista");
    assert.equal(pedidos.length, 1);
    assert.deepEqual(pedidos[0][1], { groq_q: 1, agente_guionista: 1 });
    assert.equal((await usoDelDia(fs)).agente_guionista, 1);
    _reiniciarCache();
});
test("cada llamada con agente se cuenta aunque el agente no tenga tope", async (t) => {
    _reiniciarCache();
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ choices: [{ message: { content: "hola" } }] }), { status: 200 }));
    const sumas = [], fs = { get: async () => null, set: async () => {}, incrementarVarios: async (_, s) => { sumas.push(s); } };
    await chatConCadena({ __fsPruebas: fs, GROQ_API_KEY: "x" }, { modelos: [{ id: "groq:q", limiteDia: 5 }], mensajes: [{ role: "user", content: "hola" }], agente: "lia" });
    assert.deepEqual(sumas, [{ groq_q: 1, agente_lia: 1 }]);
    _reiniciarCache();
});
test("el uso por días sale en orden y solo del rango pedido", async () => {
    const hoy = c.claveDia(Date.now()), ayer = c.claveDia(Date.now() - c.DIA);
    const fs = { list: async () => [{ id: hoy, a: 2, texto: "x" }, { id: "2020-01-01", a: 9 }, { id: ayer, a: 1 }] };
    assert.deepEqual(await usoPorDias(fs, 2), [{ dia: ayer, uso: { a: 1 } }, { dia: hoy, uso: { a: 2 } }]);
});
