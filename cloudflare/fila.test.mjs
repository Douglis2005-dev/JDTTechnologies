// Pruebas de la fila de reintentos: node --test cloudflare/fila.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { puedeIrEnFila, esperaDeFila, devolverAFila, tomarDeFila, MAX_VUELTAS_FILA } from "./fila.js";
import { atender, avanzar, temasDe, reintentarPropuesta, reintentarTodo, vaciarFilaReintentos } from "./produccion.js";
import { _reiniciarCache } from "./cuotas.js";

const CUOTA = "Todos los modelos de la oficina están sin cuota en este momento";
const min = (n) => new Date(Date.now() + n * 60000);
function memoria(docs) {
    const doc = (r) => (docs[r] ? { ...structuredClone(docs[r]), id: r.split("/").pop() } : null);
    const fs = {
        docs, get: async (r) => doc(r), set: async (r, d) => { docs[r] = { ...(docs[r] || {}), ...structuredClone(d) }; },
        lote: async (l) => { for (const x of l) await fs.set(x.ruta, x.datos); }, borrar: async (r) => { delete docs[r]; }, incrementar: async () => {}, add: async () => "nuevo",
        list: async (c) => Object.keys(docs).filter(k => k.startsWith(c + "/")).map(doc),
        where: async (c, campo, v) => (await fs.list(c)).filter(x => x[campo] === v),
        whereIn: async (c, campo, vs) => (await fs.list(c)).filter(x => vs.includes(x[campo]))
    };
    return fs;
}
const caida = (n, extra = {}) => ({ estado: "error", etapa: "guion", error: CUOTA, creadaEn: min(-100 + n), actualizadaEn: min(-60), progreso: [], trabajo: {}, ...extra });
const lista = () => caida(9, { etapa: "", error: "voz: muy corta", guion: { escenas: [] }, banner: { titulo: "x" } });
const enRed = async (fn) => { _reiniciarCache(); const real = globalThis.fetch, pedidos = []; globalThis.fetch = async (u, o = {}) => { pedidos.push(String(u) + (o.body || "")); return new Response(null, { status: 204 }); }; try { return await fn(pedidos); } finally { globalThis.fetch = real; _reiniciarCache(); } };
// El horario ya se miró en esta hora: el turno queda libre para la fila.
const franja = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hourCycle: "h23" }).formatToParts(new Date()).map(x => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${+p.hour}`; };

test("solo entran las piezas que se pueden retomar", () => {
    assert.ok(puedeIrEnFila(caida(1)) && puedeIrEnFila(lista()) && puedeIrEnFila({ ...lista(), estado: "error_previa" }));
    for (const p of [null, { ...caida(1), clase: "cambio" }, { ...caida(1), estado: "pendiente" }, { ...caida(1), estado: "error_publicar" }, { ...caida(1), esperaIT: true }, { estado: "error" }]) assert.ok(!puedeIrEnFila(p));
});

test("«Reintentar todas» las pone en orden de llegada, sin repetir, y se puede vaciar", async () => {
    const fs = memoria({ "Propuestas/b": caida(2), "Propuestas/a": caida(1), "Propuestas/ok": { estado: "pendiente" }, "Propuestas/pub": { ...lista(), estado: "error_publicar" } });
    const r = await reintentarTodo({}, "yo", fs);
    assert.deepEqual(fs.docs["Oficina/produccion"].fila, ["a", "b"]);
    assert.match(r.mensaje, /2 piezas quedaron/);
    assert.match((await reintentarTodo({}, "yo", fs)).mensaje, /ya estaban/);
    await vaciarFilaReintentos({}, fs);
    assert.deepEqual(fs.docs["Oficina/produccion"].fila, []);
    assert.equal(fs.docs["Propuestas/a"].estado, "error"); assert.equal(fs.docs["Propuestas/a"].enFila, false);
});

test("«Reintentar» con el equipo ocupado deja la pieza en la fila: ni da error ni la borra", async () => {
    const fs = memoria({ "Oficina/produccion": { enCurso: "otra", enCursoDesde: new Date() }, "Propuestas/a": caida(1), "Propuestas/c": caida(2, { error: "falló otra cosa" }) });
    assert.equal((await reintentarPropuesta({}, "a", "yo", fs)).estado, "en_fila");
    assert.equal((await reintentarPropuesta({}, "c", "yo", fs)).puesto, 2);
    assert.ok(fs.docs["Propuestas/c"] && fs.docs["Propuestas/c"].enFila);
    assert.equal(fs.docs["Oficina/produccion"].enCurso, "otra");
});

test("el turno toma la primera cuando el equipo está libre, y ninguna mientras trabaja", (t) => enRed(async () => {
    t.mock.timers.enable({ apis: ["Date"], now: Math.floor(Date.now() / 3600000) * 3600000 + 13 * 60000 });   // minuto 13: no es el turno de Nico
    for (const vigilar of [false, true]) {
        const fs = memoria({ "Oficina/config": { produccion: { activa: false } }, "Oficina/produccion": { franja: franja(), fila: ["borrada", "a", "b"] }, "Propuestas/a": caida(1, { enFila: true }), "Propuestas/b": caida(2, { enFila: true }) });
        await atender({ __fsPruebas: fs }, { vigilar }, fs);
        const prod = fs.docs["Oficina/produccion"];
        assert.equal(prod.enCurso, "a"); assert.deepEqual(prod.fila, ["b"]);
        assert.equal(fs.docs["Propuestas/a"].estado, "produciendo"); assert.equal(fs.docs["Propuestas/a"].etapa, "guion");
        assert.equal(fs.docs["Propuestas/b"].estado, "error");
        prod.paso = { etapa: "guion", en: new Date() };               // sigue trabajando
        await atender({ __fsPruebas: fs }, { vigilar }, fs);
        assert.deepEqual(fs.docs["Oficina/produccion"].fila, ["b"]);
    }
}));

test("si vuelve a caerse por cuota, regresa al final y todo espera; con otro error se queda para que la veas", async () => {
    const fs = memoria({ "Oficina/produccion": { fila: ["b"] }, "Propuestas/a": caida(1, { deFila: true }), "Propuestas/b": caida(2, { enFila: true }) });
    await devolverAFila(fs, await fs.get("Propuestas/a"), CUOTA);
    const prod = fs.docs["Oficina/produccion"];
    assert.deepEqual(prod.fila, ["b", "a"]);
    assert.ok(new Date(prod.filaEspera) > min(15));
    assert.ok((await tomarDeFila(fs, prod, async () => assert.fail("no debía tomar"))).esperando);
    fs.docs["Propuestas/a"].deFila = true;
    assert.ok((await devolverAFila(fs, await fs.get("Propuestas/a"), "Cannot read properties of undefined")).fuera);
    assert.ok((await devolverAFila(fs, { id: "a", deFila: true, vueltasFila: MAX_VUELTAS_FILA }, CUOTA)).fuera);
    assert.equal(await devolverAFila(fs, { id: "z" }, CUOTA), null);   // no venía de la fila: todo sigue como antes
});

test("la caída real de una etapa por cuota la devuelve a la fila", () => enRed(async () => {
    const p = caida(1, { estado: "produciendo", deFila: true, fallosEtapa: 2, error: "", trabajo: { ctx: { tipo: "util" }, plan: { tema: { titulo: "x" } } } });
    const fs = memoria({ "Oficina/config": { modelos: [{ id: "groq:a", limiteDia: 1 }] }, "Oficina/cuotas": { groq_a: { id: "groq:a", hasta: min(200).toISOString(), motivo: "cuota del día" } },
        "Oficina/produccion": { enCurso: "a", fila: [] }, "Propuestas/a": p, "Agentes/v": { rol: "Guionista de Reels", nombre: "Victoria", activo: true, modelos: ["groq:a"] } });
    const r = await avanzar({ GROQ_API_KEY: "k", __fsPruebas: fs }, fs);
    assert.equal(fs.docs["Propuestas/a"].estado, "error");
    if (/cuota/.test(r.error)) { assert.deepEqual(fs.docs["Oficina/produccion"].fila, ["a"]); assert.ok(new Date(fs.docs["Oficina/produccion"].filaEspera) > min(195)); }
    else assert.fail("falló por otra cosa: " + r.error);
}));

test("la pausa crece y, con todo agotado, espera al primer modelo que vuelve", () => {
    const m = (d) => Math.round((d - Date.now()) / 60000);
    assert.deepEqual([1, 2, 3, 4, 5, 9].map(v => m(esperaDeFila(v))), [20, 40, 80, 160, 180, 180]);
    const catalogo = [{ id: "groq:a" }, { id: "groq:b" }], hasta = (n) => ({ hasta: min(n).toISOString() });
    assert.equal(m(esperaDeFila(1, { catalogo, cuotas: { groq_a: hasta(300), groq_b: hasta(200) } })), 201);
    assert.equal(m(esperaDeFila(1, { catalogo, cuotas: { groq_a: hasta(300) } })), 20);
});

test("las piezas ya terminadas van a GitHub de a una, sin borrarse ni publicarse", () => enRed(async (pedidos) => {
    const fs = memoria({ "Oficina/produccion": { fila: ["c", "d"] }, "Propuestas/c": { ...lista(), enFila: true }, "Propuestas/d": { ...lista(), enFila: true } });
    const r = await tomarDeFila(fs, fs.docs["Oficina/produccion"], (id) => reintentarPropuesta({ GITHUB_TOKEN: "t" }, id, "fila", fs, { deFila: true }));
    assert.equal(r.estado, "validando"); assert.equal(fs.docs["Propuestas/d"].estado, "error");
    assert.ok(new Date(fs.docs["Oficina/produccion"].filaEspera) > new Date());
    assert.ok(pedidos.some(x => x.includes("oficina-validar")) && !pedidos.some(x => x.includes("oficina-aprobada")));
}));

test("una pieza que no pasó la validación se puede reintentar: se valida otra vez con la cuenta en cero", async () => {
    const pieza = { ...lista(), estado: "descartada", errores: ["animador: escena 2"], mismoError: 2, reparaciones: 4 };
    const fs = memoria({ "Propuestas/d": pieza, "Propuestas/r": { ...pieza, estado: "rechazada" } });
    await enRed(async (pedidos) => {
        assert.equal((await reintentarPropuesta({ GITHUB_TOKEN: "t" }, "d", "yo", fs)).estado, "validando");
        assert.ok(pedidos.some(x => x.includes("oficina-validar")));
    });
    const d = fs.docs["Propuestas/d"];
    assert.deepEqual([d.estado, d.errores, d.mismoError, d.reparaciones], ["validando", [], 0, 0]);
    await assert.rejects(reintentarPropuesta({}, "r", "yo", fs), /Solo se reintenta/);
    assert.ok(!puedeIrEnFila(pieza));            // «Reintentar todas» no revive descartes viejos: se hace pieza por pieza
});

test("el revisor sabe que el Reel y el banner tienen temas distintos", () => {
    const x = temasDe({ plan: { tema: { titulo: "Cómo trabaja JDT" }, banner_tema: { titulo: "Pedidos en WhatsApp" }, brief_guion: "Analizamos, desarrollamos, entregamos" } });
    assert.match(x, /Tema del REEL: Cómo trabaja JDT · encargo: Analizamos/);
    assert.match(x, /Tema del BANNER: Pedidos en WhatsApp/);
    assert.match(x, /nunca pidas que una hable del tema de la otra/);
});
