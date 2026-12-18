// Pruebas de la variedad de componentes del KIT. Correr con: node --test cloudflare/variedad.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
    reglaVariedad, KIT_COMPONENTES, componentesUsados, transicionesUsadas,
    elegirComponentes, directivaComponentes, revisarComponentes, huellaComponentes
} from "./variedad.mjs";

const regla = reglaVariedad({});
const fijo = () => 0.5;
// Lo que Lía venía haciendo: siempre el kit base.
const REPETIDO = `KIT.fondo(tl);KIT.titular(tl,1,"x",0);const t=KIT.telefono(tl,1,0,{});KIT.toca(tl,t.filas[0],1);KIT.estado(tl,t.filas[0],1,"ok");
KIT.notificacion(tl,2,3,{});KIT.anillo(tl,3,5,{});KIT.profundidad(tl,1,0);KIT.transicion(tl,E[1].inicio,"iris");KIT.transicion(tl,I(2),"barrido")`;

test("componentesUsados ignora las piezas de apoyo y no repite", () => {
    assert.deepEqual(componentesUsados(REPETIDO), ["telefono", "notificacion", "anillo", "profundidad"]);
    assert.deepEqual(transicionesUsadas(REPETIDO), ["iris", "barrido"]);
    assert.equal(huellaComponentes(REPETIDO).claro, false);
});

test("sin historial: reparte obligatorios de varias tandas y no prohíbe nada", () => {
    const sel = elegirComponentes([], regla, fijo);
    assert.equal(sel.obligatorios.length, regla.obligatorios);
    assert.deepEqual(sel.prohibidos, []);
    const tandas = new Set(sel.obligatorios.map(c => Object.keys(KIT_COMPONENTES).find(k => KIT_COMPONENTES[k].includes(c))));
    assert.ok(tandas.size >= 2, "no salen todos de la misma tanda");
});

test("prohíbe lo de los últimos videos y no lo vuelve obligatorio", () => {
    const recientes = [{ pieza: "a", componentes: ["telefono", "anillo"] }, { pieza: "b", componentes: ["notificacion", "profundidad"], transiciones: ["iris", "barrido"] }];
    const sel = elegirComponentes(recientes, regla, fijo);
    for (const c of ["telefono", "anillo", "notificacion", "profundidad"]) {
        assert.ok(sel.prohibidos.includes(c));
        assert.ok(!sel.obligatorios.includes(c));
    }
    assert.deepEqual(sel.transicionesPrevias.sort(), ["barrido", "iris"]);
});

test("rechaza el HTML repetido y acepta uno que cumple", () => {
    const recientes = [{ pieza: "a", componentes: ["telefono", "notificacion", "anillo", "profundidad"], transiciones: ["barrido", "iris"], claro: true }];
    const sel = elegirComponentes(recientes, regla, fijo);
    const malos = revisarComponentes(REPETIDO, sel, regla);
    assert.ok(malos.some(e => e.includes("obligatorios")));
    assert.ok(malos.some(e => e.includes("prohibidos")));
    assert.ok(malos.some(e => e.includes("transiciones")));
    const bueno = sel.obligatorios.slice(0, 3).map((c, i) => `KIT.${c}(tl,${i + 1},0);`).join("") + 'KIT.transicion(tl,E[1].inicio,"persiana");';
    assert.deepEqual(revisarComponentes(bueno, sel, regla), []);
});

test("pide escena clara cuando lleva claroCada-1 videos sin ella", () => {
    const sin = [{ pieza: "a", componentes: ["mapa"], claro: false }, { pieza: "b", componentes: ["globo"], claro: false }];
    const sel = elegirComponentes(sin, regla, fijo);
    assert.equal(sel.claro, true);
    assert.ok(revisarComponentes(`KIT.${sel.obligatorios[0]}();KIT.${sel.obligatorios[1]}();KIT.${sel.obligatorios[2]}();`, sel, regla).some(e => e.includes("clara")));
    assert.ok(directivaComponentes(sel, regla).includes("escena clara"));
    const con = [{ pieza: "a", componentes: ["mapa"], claro: true }, { pieza: "b", componentes: ["globo"], claro: false }];
    assert.equal(elegirComponentes(con, regla, fijo).claro, false);
});

test("en 15 videos seguidos se recorre casi todo el KIT", () => {
    const recientes = [], vistos = new Set();
    for (let v = 0; v < 15; v++) {
        const sel = elegirComponentes(recientes, regla, Math.random);
        const usa = sel.obligatorios.slice(0, regla.minObligatorios);
        usa.forEach(c => vistos.add(c));
        recientes.push({ pieza: "p" + v, componentes: usa });
    }
    const total = Object.values(KIT_COMPONENTES).flat().length;
    assert.ok(vistos.size >= total * 0.75, `vio ${vistos.size} de ${total}`);
});

test("la configuración se respeta y se acota", () => {
    const r = reglaVariedad({ produccion: { variedad: { obligatorios: 99, evitarComponentes: 0, claroCada: 0 } } });
    assert.equal(r.obligatorios, 5);
    assert.equal(r.evitarComponentes, 0);
    assert.equal(r.claroCada, 0);
    const sel = elegirComponentes([{ pieza: "a", componentes: ["telefono"] }], r, fijo);
    assert.deepEqual(sel.prohibidos, []);
    assert.equal(sel.claro, false);
});
