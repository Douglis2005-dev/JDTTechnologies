// Pruebas de la receta de JDT Estudio: node --test cloudflare/estudio.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { CATALOGO, COMPONENTES_ESTUDIO, componenteDe, normalizarReceta, modoReceta, huellaReceta, directivaReceta, revisarReceta, SIS_ANIMADOR_ESTUDIO, copiaDelEjemplo, pedidosValidosReceta } from "./estudio.mjs";
import { motorAnimador, motorDePieza, leerAnimacion, aplicarAnimacion, sinCodigo, vistaGuion, conservarCodigo, sinEntrega, propuestaParaGithub } from "./produccion.js";
import { KIT_COMPONENTES, elegirComponentes, reglaVariedad } from "./variedad.mjs";

const EJEMPLO = JSON.parse(SIS_ANIMADOR_ESTUDIO.split("EJEMPLO (solo la forma; tu historia sale del guion):\n")[1].split("\nRespondes SOLO JSON")[0]);
const guion = (n = 3) => ({ escenas: [...Array.from({ length: n }, (_, i) => ({ escena: `Escena ${i + 1}`, voz: "Una frase de la voz" })), { tipo: "cierre", texto: "Hablemos de tu proyecto", voz: "Hablemos" }] });

test("el ejemplo que ve Lia es una receta válida con los tres modos", () => {
    const r = normalizarReceta(EJEMPLO, guion());
    assert.equal(r.error, undefined);
    assert.equal(modoReceta(r.estudio), "ambos");
    assert.deepEqual(r.escenas.map(e => e.tipo), ["hyperframes", "hyperframes", "hyperframes", "cierre"]);
    assert.deepEqual(huellaReceta(r.estudio), { componentes: ["flujo", "telefono"], transiciones: ["iris", "barrido"], claro: true, modo: "ambos", protagonista: "vale" });
});

test("cada componente del catálogo trae datos que se pueden leer y va en las instrucciones", () => {
    for (const [n, [para, datos]] of Object.entries(CATALOGO)) {
        assert.ok(para.length > 8 && typeof JSON.parse(datos) === "object", n);
        assert.ok(SIS_ANIMADOR_ESTUDIO.includes(`\n${n}: `), n);
    }
    const kit = Object.values(KIT_COMPONENTES).flat();
    assert.deepEqual(COMPONENTES_ESTUDIO.filter(c => !kit.includes(c)), []);
    assert.ok(SIS_ANIMADOR_ESTUDIO.length < 12000);
});

test("acepta las formas en que un modelo suele escribir la receta", () => {
    assert.equal(componenteDe({ kit: "KIT.Chat" }), "chat");
    assert.equal(componenteDe({ kit: { menu3D: {} } }), "menu3d");
    assert.equal(componenteDe({ kit: [{ componente: "Teléfono" }] }), "telefono");
    const fichas = [{ personajes: ["vale"] }, { kit: "chat" }, { personajes: { quien: "nico" } }];
    for (const r of [{ estudio: { escenas: fichas } }, { escenas: fichas }, { estudio: fichas }, { estudio: { escenas: [...fichas, { titulo: "Cierre" }] } }])
        assert.equal(normalizarReceta(r, guion()).estudio.escenas.length, 3);
});

test("pide lo que falta con palabras claras", () => {
    assert.match(normalizarReceta({}, guion()).error, /falta la receta/);
    assert.match(normalizarReceta({ escenas: [{ kit: "chat" }] }, guion()).error, /1 fichas y el guion tiene 3/);
    assert.match(normalizarReceta({ escenas: [{ kit: "chat" }, { titulo: "Nada" }, { kit: "mapa" }] }, guion()).error, /ficha 2 no muestra nada/);
    assert.match(normalizarReceta({ escenas: [{ kit: "holograma" }] }, guion(1)).error, /no existe; usa uno de: telefono/);
});

test("la variedad sugiere sin obligar a usar el KIT", () => {
    const recientes = [{ modo: "kit", componentes: ["chat"] }, { modo: "kit", componentes: ["telefono"], protagonista: "leo" }];
    const sel = elegirComponentes(recientes, reglaVariedad({}), () => 0);
    const d = directivaReceta(sel, recientes);
    assert.match(d, /No uses \(acaban de salir\): .*telefono/);
    assert.match(d, /protagonizó leo/);
    assert.match(d, /Los dos últimos videos fueron de componentes del KIT/);
    assert.deepEqual(revisarReceta({ escenas: [{ personajes: ["vale"] }] }, sel), []);
    assert.equal(revisarReceta({ escenas: [{ kit: "telefono" }, { kit: "mapa" }, { kit: "mapa" }] }, sel).length, 2);
    assert.equal(directivaReceta(null), "");
});

test("el motor de fábrica es la receta y las piezas viejas siguen con el suyo", () => {
    assert.equal(motorAnimador({}), "estudio");
    assert.equal(motorAnimador({ motor_animador: "hyperframes" }), "hyperframes");
    assert.equal(motorDePieza({ hyperframes: "<html>" }, {}), "hyperframes");
    assert.equal(motorDePieza({ escenas_codigo: {} }, {}), "python");
    assert.equal(motorDePieza({ estudio: {}, hyperframes: "<html>" }, {}), "estudio");
    assert.equal(motorDePieza({}, {}), "estudio");
});

test("la receta viaja con la pieza y no estorba a los demás agentes", () => {
    const g = { ...guion(), hyperframes: "<html>viejo" };
    aplicarAnimacion(g, leerAnimacion(EJEMPLO, g, "estudio"), "estudio");
    assert.equal(g.hyperframes, undefined);
    assert.equal(g.estudio.escenas.length, 3);
    assert.ok(!sinCodigo(g).includes("*Llamadas*") && !vistaGuion(g).includes("*Llamadas*"));
    assert.equal(sinEntrega({ guion: g }, "animacion"), false);
    assert.equal(sinEntrega({ guion: guion() }, "animacion"), true);
    const c = conservarCodigo({ escenas: [{ voz: "Otra voz" }] }, g);
    assert.equal(c.escenas.length, 4); assert.equal(c.escenas[0].voz, "Otra voz"); assert.deepEqual(c.estudio, g.estudio);
    assert.deepEqual(propuestaParaGithub({ id: "x", guion: g }).guion.estudio, g.estudio);
});

test("lo que ya comprobó el código no se le devuelve a Lia (casos reales de la primera pieza)", () => {
    const r = pedidosValidosReceta(["Reemplazar el componente 'repartidor' en la segunda escena por uno válido del catálogo (como 'mapa' o 'terminal').",
        "Eliminar la superposición en la cuarta escena separando el personaje del componente kit en distintas escenas o ajustando la disposición.",
        "La escena 2 habla de datos perdidos y muestra un mapa de entregas: cambia lo que se ve.", "Muestra a Vale tranquila en la última escena."]);
    assert.equal(r.descartadas.length, 2);
    assert.deepEqual(r.validas.map(x => x.slice(0, 10)), ["La escena ", "Muestra a "]);
});

test("dejar los datos del ejemplo se corrige antes de entregar", () => {
    const mapa = JSON.parse(CATALOGO.mapa[1]);
    const est = { escenas: [{ kit: { componente: "mapa", datos: { ...mapa } } }, { kit: { componente: "terminal", datos: { comando: "ordenar facturas", logs: ["Leyendo"] } } }] };
    assert.deepEqual(copiaDelEjemplo(est), ["mapa"]);
    assert.match(revisarReceta(est, null).join(), /datos del ejemplo/);
    assert.deepEqual(copiaDelEjemplo({ escenas: [{ kit: "mapa" }, { personajes: ["leo"] }] }), []);
});
