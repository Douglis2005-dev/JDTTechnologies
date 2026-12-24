/* ============================================
   JDT TECHNOLOGICS — Oficina de agentes: escena en pixel art
   Archivo: wwwroot/js/admin-oficina-escena.js

   Mundo de 320x180 "píxeles" dibujado en Canvas 2D y escalado sin suavizado.
   Zonas: cocina (izquierda), sala de reuniones (arriba al centro), escritorios
   (centro) y sala de descanso (derecha). Cada área tiene su SALA DE VIDRIO con alfombra de su
   color, puerta al frente y letrero; adentro, el escritorio de cada agente. Cada agente tiene su escritorio
   y sus propios lugares de descanso, así nadie se encima. Caminan con A* por una
   cuadrícula que evita muebles.
   ============================================ */

export const W = 320, H = 180;

const C = {
    noche: "#070a1c", pared: "#0D1230", pared2: "#111842", zocalo: "#1b2552",
    piso: "#151c45", piso2: "#18205030", tabla: "#1a2250",
    baldosa: "#1f2a5c", baldosa2: "#1a2452",
    alfombra: "#2b2f6b", alfombra2: "#343a7d",
    madera: "#3b4680", madera2: "#2A3360", madera3: "#232b55",
    metal: "#475569", metal2: "#334155", oscuro: "#0A0E27",
    oro: "#FACC15", oro2: "#EAB308", blanco: "#FFFFFF", gris: "#94A3B8", gris2: "#cbd5e1",
    verde: "#34d399", verde2: "#10b981", maceta: "#9a6a3a",
    rojo: "#ff6b6b", azul: "#60a5fa", sofa: "#1d4ed8", sofa2: "#1e3a8a",
    pelo: ["#1f1410", "#4a2a17", "#111827", "#7c4a1e"],
    piel: ["#f6d4b8", "#f1c7a5", "#d9a074", "#c68c5f", "#8d5a3b", "#5e3a26"],
    pantalon: ["#1e293b", "#27324f", "#3f2f22"]
};

/* ---------- Distribución ---------- */
const FILAS = [86, 128];                         // "y" de la superficie de cada fila de escritorios
const FILAS3 = [84, 114, 144];                   // si hay muchos agentes, tres filas más juntas
const TRABAJO = { x0: 58, x1: 258, y0: 75, y1: 177 };   // piso de madera entre la cocina y la sala de descanso
const SEPARACION = 8;                            // pasillo entre una sala y la siguiente
const MESA_REUNION = { x: 132, y: 52, w: 56, h: 9 };
const SILLAS_REUNION = [
    { x: 138, y: 68 }, { x: 150, y: 68 }, { x: 162, y: 68 }, { x: 174, y: 68 },
    { x: 182, y: 68 }, { x: 126, y: 64, de: "frente" }, { x: 194, y: 64, de: "frente" }, { x: 160, y: 46, de: "frente" }
];
const DESCANSO = [
    { x: 22, y: 128, sentado: true },   // banco cocina
    { x: 278, y: 158, sentado: true },  // sofá
    { x: 40, y: 128, sentado: true },   // banco cocina
    { x: 294, y: 158, sentado: true },  // sofá
    { x: 16, y: 62 },                   // cafetera
    { x: 270, y: 122, sentado: true },  // sillón
    { x: 310, y: 158, sentado: true },  // sofá
    { x: 12, y: 102 },                  // dispensador de agua
    { x: 282, y: 60 },                  // biblioteca
    { x: 236, y: 64 },                  // servidor
    { x: 46, y: 62 },                   // nevera
    { x: 302, y: 84 }                   // planta
];

const silla = (m) => ({ x: m.x, y: m.y + 15 });

/**
 * Reparte el piso de trabajo en cubículos: cada área recibe columnas de escritorios según cuántos
 * agentes tiene, en el orden de las áreas. Devuelve las mesas de cada agente y la región de cada sala.
 */
function distribuir(agentes, areas) {
    const grupos = [];
    const porArea = new Map();
    for (const a of agentes) {
        const id = a._area || "";
        if (!porArea.has(id)) porArea.set(id, []);
        porArea.get(id).push(a);
    }
    for (const ar of areas || []) if (porArea.has(ar.id)) grupos.push({ area: ar, agentes: porArea.get(ar.id) });
    for (const [id, ags] of porArea) if (!grupos.some(gr => gr.area.id === id)) grupos.push({ area: { id, nombre: "", color: "" }, agentes: ags });
    const ancho = TRABAJO.x1 - TRABAJO.x0;
    let filas = FILAS;
    const columnas = (n) => Math.max(1, Math.ceil(n / filas.length));
    if (grupos.reduce((s, gr) => s + columnas(gr.agentes.length), 0) > 6) filas = FILAS3;
    const totalCols = grupos.reduce((s, gr) => s + columnas(gr.agentes.length), 0) || 1;
    const cw = Math.min(42, (ancho - SEPARACION * Math.max(0, grupos.length - 1)) / totalCols);
    const usado = totalCols * cw + SEPARACION * Math.max(0, grupos.length - 1);
    let x = TRABAJO.x0 + (ancho - usado) / 2;
    const mesas = new Map(), regiones = [];
    grupos.forEach((gr) => {
        const c = columnas(gr.agentes.length);
        const x0 = x, x1 = x + c * cw;
        gr.agentes.forEach((a, j) => {
            const col = j % c, fila = Math.floor(j / c) % filas.length;
            mesas.set(a.id, { x: Math.round(x0 + cw * (col + 0.5)), y: filas[fila], c: gr.area.color || "#94A3B8" });
        });
        regiones.push({ area: gr.area, x0: Math.floor(x0) - 2, x1: Math.ceil(x1) + 2, n: gr.agentes.length });
        x = x1 + SEPARACION;
    });
    return { mesas, regiones, filas };
}

/* ---------- Obstáculos y A* ---------- */
const CELDA = 4, GW = W / CELDA, GH = H / CELDA;
const OBSTACULOS = [
    [0, 0, 320, 50],                 // pared y mostrador
    [MESA_REUNION.x - 2, MESA_REUNION.y - 2, MESA_REUNION.w + 4, MESA_REUNION.h + 4],
    [4, 90, 14, 8],                  // dispensador
    [20, 112, 24, 10],               // mesa cocina
    [266, 152, 50, 6],               // respaldo sofá
    [282, 128, 22, 8],               // mesita
    [296, 72, 14, 8]                 // planta grande
];
const libre = new Uint8Array(GW * GH).fill(1);
/** La cuadrícula por la que caminan: muebles fijos + escritorios y paredes de las salas actuales. */
function construirGrid(extra = []) {
    libre.fill(1);
    const bloques = [...OBSTACULOS, ...extra];
    for (const [x, y, w, h] of bloques)
        for (let gy = Math.floor(y / CELDA); gy < Math.ceil((y + h) / CELDA); gy++)
            for (let gx = Math.floor(x / CELDA); gx < Math.ceil((x + w) / CELDA); gx++)
                if (gx >= 0 && gy >= 0 && gx < GW && gy < GH) libre[gy * GW + gx] = 0;
    for (let gx = 0; gx < GW; gx++) libre[(GH - 1) * GW + gx] = 0;
}
construirGrid();

const PUERTA = 18;          // ancho de la puerta de cada sala
const FRENTE = 166;         // "y" de la pared de vidrio del frente de las salas (abajo queda el pasillo)

/** Lo que bloquea el paso: los escritorios y las paredes de las salas (se entra por la puerta del frente). */
function bloquesDe(d) {
    const b = [...d.mesas.values()].map(m => [m.x - 15, m.y - 8, 30, 17]);
    {
        for (const r of d.regiones) {
            const y0 = TRABAJO.y0, mx = (r.x0 + r.x1) / 2;
            b.push([r.x0 - 1, y0, 2, FRENTE - y0 + 2], [r.x1 - 1, y0, 2, FRENTE - y0 + 2], [r.x0, y0, r.x1 - r.x0, 2]);
            b.push([r.x0, FRENTE, mx - PUERTA / 2 - r.x0, 2], [mx + PUERTA / 2, FRENTE, r.x1 - mx - PUERTA / 2, 2]);
        }
    }
    return b;
}

function celda(p) { return { gx: Math.max(0, Math.min(GW - 1, Math.floor(p.x / CELDA))), gy: Math.max(0, Math.min(GH - 1, Math.floor(p.y / CELDA))) }; }

function rutaA(desde, hasta) {
    const a = celda(desde), b = celda(hasta);
    const idx = (c) => c.gy * GW + c.gx;
    const transitable = (i) => libre[i] || i === idx(a) || i === idx(b);
    const abiertos = [idx(a)], g = new Map([[idx(a), 0]]), padre = new Map();
    const h = (i) => Math.abs((i % GW) - b.gx) + Math.abs(Math.floor(i / GW) - b.gy);
    const f = new Map([[idx(a), h(idx(a))]]);
    let vueltas = 0;
    while (abiertos.length && vueltas++ < 4000) {
        let k = 0;
        for (let j = 1; j < abiertos.length; j++) if (f.get(abiertos[j]) < f.get(abiertos[k])) k = j;
        const cur = abiertos.splice(k, 1)[0];
        if (cur === idx(b)) {
            const camino = [];
            for (let c = cur; c !== undefined; c = padre.get(c)) camino.unshift(c);
            const pts = camino.map(c => ({ x: (c % GW) * CELDA + CELDA / 2, y: Math.floor(c / GW) * CELDA + CELDA / 2 }));
            // Quita puntos intermedios en línea recta
            const limpio = pts.filter((p, i) => i === 0 || i === pts.length - 1 ||
                !((pts[i - 1].x === p.x && pts[i + 1].x === p.x) || (pts[i - 1].y === p.y && pts[i + 1].y === p.y)));
            limpio.push({ x: hasta.x, y: hasta.y });
            return limpio.slice(1);
        }
        const cx = cur % GW, cy = Math.floor(cur / GW);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= GW || ny >= GH) continue;
            const n = ny * GW + nx;
            if (!transitable(n)) continue;
            const ng = g.get(cur) + 1;
            if (ng < (g.get(n) ?? Infinity)) {
                padre.set(n, cur); g.set(n, ng); f.set(n, ng + h(n));
                if (!abiertos.includes(n)) abiertos.push(n);
            }
        }
    }
    return [{ x: hasta.x, y: hasta.y }];
}

/* ---------- Utilidades ---------- */
export function hash(s) {
    let h = 0;
    for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h;
}
/* Opciones de vestuario que se pueden elegir en el editor de agentes (Firestore: Agentes/{id}).
   Todo es opcional: lo que no esté definido sale del nombre del agente, como antes. */
export const VESTUARIO = {
    piel: ["Muy claro", "Claro", "Trigueño", "Medio", "Moreno", "Oscuro"],
    peinado: { corto: "Corto", largo: "Largo", mono: "Moño", crespo: "Crespo", rapado: "Rapado", calvo: "Calvo" },
    prenda: { camisa: "Camisa", camiseta: "Camiseta", buzo: "Buzo con capota", saco: "Saco (blazer)", chaqueta: "Chaqueta abierta" },
    accesorios: { lentes: "Lentes", audifonos: "Audífonos", gorra: "Gorra", corbata: "Corbata", barba: "Barba" }
};
const PEINADOS = ["corto", "largo", "mono", "rapado"];

function apariencia(a) {
    const h = hash(a.id || a.nombre);
    // Piel: los agentes viejos guardan 0..2 sobre la paleta de 3; se mapean a la de 6.
    const piel = a.piel == null ? [1, 3, 4][h % 3] : (a.pielV2 ? a.piel : [1, 3, 4][a.piel] ?? a.piel);
    const acc = Array.isArray(a.accesorios) ? a.accesorios
        : [((h >> 7) % 5) === 0 && "lentes", a.esJefe && "corbata"].filter(Boolean);
    return {
        piel: C.piel[Math.max(0, Math.min(C.piel.length - 1, piel))],
        pelo: a.pelo || C.pelo[h % C.pelo.length],
        peinado: a.peinado || PEINADOS[(h >> 3) % 4],
        pantalon: a.pantalon || C.pantalon[(h >> 5) % C.pantalon.length],
        zapatos: a.zapatos || C.oscuro,
        prenda: a.prenda || "camisa",
        camisa: a.color || C.oro,
        color2: a.color2 || "#1e293b",
        acc: new Set(acc)
    };
}

/* Dibuja una persona con contorno. vista: "frente" | "espalda"; postura: "pie" | "sentado" */
export function dibujarPersona(g, x, y, a, { vista = "frente", postura = "pie", paso = 0, parpadeo = false, tecleando = false } = {}) {
    const ap = apariencia(a);
    const partes = [];
    const R = (px, py, w, h, c) => partes.push([x + px, y + py, w, h, c]);
    const sentado = postura === "sentado";
    const dy = sentado ? 3 : 0;
    // Piernas y zapatos
    if (!sentado) {
        R(-3, -5, 3, 4 - paso, ap.pantalon); R(1, -5, 3, 4 + paso - 1, ap.pantalon);
        R(-3, -1 - paso, 3, 1, ap.zapatos); R(1, -2 + paso, 3, 1, ap.zapatos);
    } else if (vista === "frente") {
        R(-3, -4, 7, 2, ap.pantalon); R(-3, -2, 2, 1, ap.zapatos); R(2, -2, 2, 1, ap.zapatos);
    }
    // Torso y brazos según la prenda
    const ty = -12 + dy, frente = vista === "frente";
    const abierta = ap.prenda === "saco" || ap.prenda === "chaqueta";
    const exterior = abierta ? ap.color2 : ap.camisa;
    R(-4, ty, 9, 7, exterior);
    R(-5, ty + 1, 1, 5, exterior); R(5, ty + 1, 1, 5, exterior);
    if (ap.prenda === "buzo") {
        R(-4, ty - 1, 9, 2, ap.camisa);                              // capota sobre los hombros
        if (frente) { R(-2, ty + 4, 5, 2, "rgba(0,0,0,.22)"); R(-1, ty + 1, 1, 2, C.blanco); R(1, ty + 1, 1, 2, C.blanco); }
    }
    if (frente) {
        if (ap.prenda === "camisa") R(-1, ty, 3, 1, C.blanco);                       // cuello
        if (ap.prenda === "camiseta") R(-1, ty, 3, 1, ap.piel);                      // cuello redondo
        if (ap.prenda === "saco") { R(-1, ty, 3, 6, ap.camisa); R(-1, ty, 3, 1, C.blanco); R(-2, ty, 1, 3, ap.color2); R(2, ty, 1, 3, ap.color2); }
        if (ap.prenda === "chaqueta") { R(-1, ty, 3, 7, ap.camisa); R(0, ty + 1, 1, 6, "rgba(255,255,255,.35)"); }
        if (ap.acc.has("corbata")) R(0, ty + 1, 1, 4, a.esJefe ? C.oro : ap.color2 === ap.camisa ? C.oscuro : ap.color2);
        R(-5, ty + 6, 1, 1, ap.piel); R(5, ty + 6, 1, 1, ap.piel);   // manos
    } else if (tecleando) {
        R(-5, ty, 1, 2, ap.piel); R(5, ty, 1, 2, ap.piel);
    }
    // Cabeza
    const hy = -19 + dy;
    R(-3, hy, 7, 7, ap.piel);
    if (frente) {
        if (!parpadeo) { R(-2, hy + 3, 1, 2, C.oscuro); R(2, hy + 3, 1, 2, C.oscuro); }
        else { R(-2, hy + 4, 1, 1, C.oscuro); R(2, hy + 4, 1, 1, C.oscuro); }
        R(0, hy + 6, 1, 1, "#b0705a");
        if (ap.acc.has("barba")) { R(-3, hy + 5, 7, 2, ap.pelo); R(-1, hy + 5, 3, 1, ap.piel); R(0, hy + 6, 1, 1, "#b0705a"); }
        if (ap.acc.has("lentes")) { R(-3, hy + 3, 3, 1, C.metal); R(1, hy + 3, 3, 1, C.metal); }
    }
    // Pelo
    const pelo = ap.pelo, pz = ap.peinado;
    if (vista === "espalda" && pz !== "calvo" && pz !== "rapado") R(-3, hy, 7, 6, pelo);
    if (pz === "corto") { R(-3, hy - 1, 7, 3, pelo); R(-4, hy, 1, 3, pelo); R(4, hy, 1, 2, pelo); }
    if (pz === "largo") { R(-3, hy - 1, 7, 3, pelo); R(-4, hy, 1, 7, pelo); R(4, hy, 1, 7, pelo); if (!frente) R(-3, hy + 6, 7, 2, pelo); }
    if (pz === "mono") { R(-3, hy - 1, 7, 3, pelo); R(-1, hy - 3, 3, 2, pelo); R(-4, hy, 1, 3, pelo); R(4, hy, 1, 3, pelo); }
    if (pz === "crespo") { R(-4, hy - 2, 9, 4, pelo); R(-5, hy - 1, 1, 4, pelo); R(5, hy - 1, 1, 4, pelo); R(-3, hy - 3, 7, 1, pelo); }
    if (pz === "rapado") { R(-3, hy - 1, 7, 1, pelo); if (!frente) R(-3, hy, 7, 3, pelo); }
    if (ap.acc.has("gorra")) { R(-4, hy - 2, 9, 3, ap.color2 === "#1e293b" ? ap.camisa : ap.color2); R(frente ? 3 : -6, hy, 4, 1, ap.color2 === "#1e293b" ? ap.camisa : ap.color2); }
    if (ap.acc.has("audifonos")) { R(-4, hy - 2, 9, 1, C.oscuro); R(-5, hy + 2, 2, 3, C.oscuro); R(4, hy + 2, 2, 3, C.oscuro); R(-5, hy + 3, 1, 1, ap.camisa); R(5, hy + 3, 1, 1, ap.camisa); }

    // Contorno y luego relleno
    g.fillStyle = "rgba(4,6,20,.85)";
    for (const [px, py, w, h] of partes) g.fillRect(px - 1, py - 1, w + 2, h + 2);
    for (const [px, py, w, h, c] of partes) { g.fillStyle = c; g.fillRect(px, py, w, h); }
    // Brillo sutil del pelo
    if (pz !== "calvo" && !ap.acc.has("gorra")) { g.fillStyle = "rgba(255,255,255,.12)"; g.fillRect(x - 2, y + hy - (pz === "mono" ? 3 : pz === "crespo" ? 3 : 1), 3, 1); }
}

/* Retrato para tarjetas y chat (canvas pequeño, cuadrado). Con cuerpo: true, de cuerpo entero (editor de vestuario). */
export function dibujarRetrato(canvas, a, { cuerpo = false } = {}) {
    const g = canvas.getContext("2d");
    const s = Math.max(1, Math.floor(canvas.width / (cuerpo ? 28 : 16)));
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#1b2552"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "rgba(250,204,21,.10)"; g.fillRect(0, canvas.height * .55, canvas.width, canvas.height);
    g.setTransform(s, 0, 0, s, 0, 0);
    g.imageSmoothingEnabled = false;
    if (cuerpo) dibujarPersona(g, 14, 25, a, { vista: "frente" });
    else dibujarPersona(g, 8, 26, a, { vista: "frente" });
}

/* ============================================
   ESCENA
   ============================================ */
export function crearEscena(canvas, { onClick } = {}) {
    const personas = new Map();
    let seleccionado = null, hover = null, reunion = false, t = 0, raf = 0, escala = 3;
    let plano = { regiones: [], mesas: new Map() }, firma = "";

    /** agentes: cada uno con `_area`; areas: [{ id, nombre, color }] en el orden en que se dibujan. */
    function sincronizar(agentes, areas = []) {
        const ids = new Set(agentes.map(a => a.id));
        for (const id of personas.keys()) if (!ids.has(id)) personas.delete(id);
        const d = distribuir(agentes, areas);
        const nueva = JSON.stringify([[...d.mesas], d.regiones.map(r => [r.x0, r.x1])]);
        if (nueva !== firma) { firma = nueva; construirGrid(bloquesDe(d)); }
        plano = d;
        rehacerFondo();   // pudo cambiar una sala o su color
        agentes.forEach((a, i) => {
            const mesa = d.mesas.get(a.id);
            const lugares = [DESCANSO[i % DESCANSO.length], DESCANSO[(i + 6) % DESCANSO.length]];
            let p = personas.get(a.id);
            if (!p) {
                const inicio = silla(mesa);
                p = { id: a.id, x: inicio.x, y: inicio.y, ruta: [], fase: Math.random() * 100, espera: 120 + Math.random() * 400, vista: "espalda" };
                personas.set(a.id, p);
            }
            const cambio = !p.a || p.a.estado !== a.estado || p.i !== i || p.mesa?.x !== mesa.x || p.mesa?.y !== mesa.y;
            if (p.a && p.a.burbuja !== a.burbuja && a.burbuja) p.burbujaHasta = t + 60 * 6;
            Object.assign(p, { a, i, mesa, lugares, silla: silla(mesa), reunionSilla: SILLAS_REUNION[i % SILLAS_REUNION.length] });
            if (cambio) ir(p, destino(p));
        });
    }

    function destino(p) {
        const est = p.a.estado || "libre";
        if (reunion) return { ...p.reunionSilla, sentado: !p.reunionSilla.de, mira: p.reunionSilla.de ? "frente" : "espalda" };
        if (est !== "libre") return { ...p.silla, sentado: true, mira: "espalda" };
        // Libre: alterna entre su escritorio y sus dos lugares de descanso
        const opciones = [{ ...p.silla, sentado: true, mira: "espalda" }, ...p.lugares.map(l => ({ ...l, mira: "frente" }))];
        return opciones[Math.floor(Math.random() * opciones.length)];
    }

    function ir(p, d) {
        p.destino = d;
        p.ruta = Math.hypot(p.x - d.x, p.y - d.y) < 1 ? [] : rutaA(p, d);
        p.espera = 360 + Math.random() * 600;
    }

    function mover(p) {
        if (!p.ruta.length) {
            p.andando = false;
            if ((p.a.estado || "libre") === "libre" && !reunion && --p.espera <= 0) ir(p, destino(p));
            return;
        }
        p.andando = true;
        const q = p.ruta[0];
        const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy), v = 0.6;
        if (d <= v) { p.x = q.x; p.y = q.y; p.ruta.shift(); }
        else { p.x += dx / d * v; p.y += dy / d * v; }
        p.vista = dy < -0.2 && Math.abs(dy) > Math.abs(dx) ? "espalda" : "frente";
    }

    /* ---------- Dibujo del escenario ---------- */
    // El fondo (paredes, pisos, muebles fijos y alfombras de las salas: casi la mitad de los trazos) se dibuja una vez en
    // un lienzo aparte y cada cuadro lo copia. Se rehace si cambian el tamaño, las salas, la hora, las luces de los edificios o las fuentes.
    const lienzo = canvas.getContext("2d"), fondo = document.createElement("canvas"), gFondo = fondo.getContext("2d");
    let g = lienzo, claveFondo = "";
    const rehacerFondo = () => { claveFondo = ""; };
    document.fonts?.addEventListener?.("loadingdone", rehacerFondo);

    function pintarFondo() {
        const d = new Date(), clave = [canvas.width, canvas.height, d.getHours(), d.getMinutes(), cielo().luces ? Math.floor(t / 90) % 4 : 0].join();
        if (clave !== claveFondo) {
            claveFondo = clave;
            if (fondo.width !== canvas.width || fondo.height !== canvas.height) { fondo.width = canvas.width; fondo.height = canvas.height; }
            g = gFondo;
            g.setTransform(escala, 0, 0, escala, 0, 0);
            escenario();
            piso();
            g = lienzo;
        }
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(fondo, 0, 0);
        g.setTransform(escala, 0, 0, escala, 0, 0);
    }

    const R = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), w, h); };

    function cielo() {
        const h = new Date().getHours() + new Date().getMinutes() / 60;
        if (h >= 6 && h < 17) return { cielo: "#2b4a9b", cielo2: "#3b63c4", luces: false };
        if (h >= 17 && h < 19) return { cielo: "#5b3a7a", cielo2: "#c2668a", luces: true };
        return { cielo: "#0b1236", cielo2: "#16205a", luces: true };
    }

    /** Lo que no se mueve. Lo que sí se mueve va en detallesVivos(). */
    function escenario() {
        const s = cielo();
        // Pared
        R(0, 0, W, 50, C.pared);
        for (let x = 0; x < W; x += 16) R(x, 0, 1, 42, C.pared2);
        R(0, 42, W, 4, C.zocalo); R(0, 46, W, 1, "#26326a");

        // Ventanas
        for (const wx of [62, 196]) {
            R(wx - 1, 5, 40, 26, C.zocalo);
            const grad = g.createLinearGradient(0, 6, 0, 30);
            grad.addColorStop(0, s.cielo); grad.addColorStop(1, s.cielo2);
            g.fillStyle = grad; g.fillRect(wx, 6, 38, 24);
            for (let i = 0; i < 7; i++) {
                const bh = 6 + ((i * 7 + wx) % 12);
                R(wx + 1 + i * 5.3, 30 - bh, 5, bh, "#0D1230");
                if (s.luces) for (let k = 0; k < bh - 3; k += 3) if (((i + k + wx) * 7 + Math.floor(t / 90)) % 4 === 0) R(wx + 2 + i * 5.3, 30 - bh + 2 + k, 1, 1, C.oro);
            }
            R(wx + 18, 6, 1, 24, C.zocalo); R(wx, 17, 38, 1, C.zocalo);
            R(wx - 2, 30, 42, 2, C.metal2);
        }

        // Pizarra de la sala de reuniones con notas
        R(126, 8, 68, 30, C.metal2); R(127, 9, 66, 28, "#e8edf5");
        const notas = [C.oro, "#fda4af", "#93c5fd", C.verde, C.oro2, "#c4b5fd"];
        notas.forEach((c, i) => R(131 + (i % 3) * 11, 12 + Math.floor(i / 3) * 10, 8, 7, c));
        R(166, 13, 22, 1, C.gris); R(166, 17, 18, 1, C.gris); R(166, 21, 20, 1, C.gris);
        g.fillStyle = C.oro; g.font = "bold 6px 'Space Grotesk', sans-serif"; g.textAlign = "left";
        g.fillText("JDT", 166, 35);

        // Reloj de pared con la hora real
        const ahora = new Date();
        R(108, 10, 11, 11, C.zocalo); R(109, 11, 9, 9, C.blanco);
        linea(113.5, 15.5, (ahora.getHours() % 12 + ahora.getMinutes() / 60) / 12, 2.6, C.oscuro);
        linea(113.5, 15.5, ahora.getMinutes() / 60, 3.6, C.oscuro);

        // Cuadro / póster
        R(108, 26, 12, 12, C.oro2); R(109, 27, 10, 10, C.oscuro); R(111, 33, 2, 3, C.oro); R(114, 30, 2, 6, C.oro); R(117, 31, 1, 5, C.oro);

        // Cocina (izquierda): baldosas, mostrador, cafetera, nevera, dispensador, mesa
        for (let y = 50; y < H; y += 6) for (let x = 0; x < 56; x += 6) R(x, y, 6, 6, ((x + y) / 6) % 2 ? C.baldosa : C.baldosa2);
        R(0, 36, 56, 14, C.madera3); R(0, 36, 56, 2, C.gris); R(0, 48, 56, 2, C.oscuro);
        R(8, 26, 12, 10, C.metal2); R(10, 28, 8, 4, C.oscuro); R(12, 33, 4, 3, C.oro);           // cafetera
        R(24, 32, 6, 4, C.blanco); R(31, 32, 6, 4, C.oro);                                        // tazas
        R(40, 12, 14, 36, C.gris2); R(40, 28, 14, 1, C.metal); R(51, 18, 1, 6, C.metal); R(51, 32, 1, 8, C.metal); // nevera
        R(5, 84, 12, 14, C.metal2); R(6, 78, 10, 8, "#93c5fd"); R(7, 79, 3, 6, "rgba(255,255,255,.4)");        // dispensador
        R(20, 112, 24, 8, C.madera); R(20, 112, 24, 2, "#4b579a"); R(22, 120, 2, 4, C.madera3); R(40, 120, 2, 4, C.madera3);
        R(27, 109, 4, 3, C.blanco); R(35, 110, 5, 2, C.oro2);                                    // tazas en la mesa

        // Piso de madera (zona de trabajo)
        for (let y = 50; y < H; y += 5) {
            R(56, y, 204, 5, (y / 5) % 2 ? C.piso : C.tabla);
            for (let x = 56 + ((y / 5) % 3) * 14; x < 260; x += 42) R(x, y, 1, 5, "#121942");
        }
        // Tapete de la sala de reuniones
        R(118, 48, 84, 26, "#20285a"); R(120, 50, 80, 22, "#262f68");

        // Sala de descanso (derecha): alfombra, biblioteca, servidor, planta, sofá, sillón, mesita
        R(260, 50, 60, 130, C.piso);
        R(262, 96, 56, 80, C.alfombra); R(264, 98, 52, 76, C.alfombra2);
        for (let y = 102; y < 172; y += 8) R(268, y, 44, 1, C.alfombra);
        R(266, 14, 34, 34, C.madera3); for (let i = 0; i < 3; i++) R(267, 22 + i * 9, 32, 1, C.madera);
        const lomos = [C.oro, C.azul, "#f472b6", C.verde, C.blanco, "#a78bfa", C.oro2];
        for (let i = 0; i < 3; i++) for (let k = 0; k < 7; k++) R(268 + k * 4, 15 + i * 9, 3, 7, lomos[(k + i * 2) % lomos.length]);
        R(228, 12, 18, 36, C.oscuro); R(229, 13, 16, 34, C.metal2);
        for (let i = 0; i < 6; i++) R(231, 15 + i * 5, 12, 3, C.oscuro);
        R(298, 72, 12, 8, C.maceta); R(298, 72, 12, 2, "#b27b45");
        R(284, 128, 18, 6, C.madera); R(284, 128, 18, 1, "#4b579a"); R(289, 125, 4, 3, C.blanco); R(295, 126, 3, 2, C.oro);
        R(262, 114, 14, 12, C.sofa2); R(263, 112, 12, 4, C.sofa);                                  // sillón

        // Planta y lámpara en la zona de trabajo
        R(60, 160, 8, 8, C.maceta); R(58, 150, 12, 11, C.verde2); R(61, 146, 6, 6, C.verde);
        R(248, 150, 2, 22, C.metal); R(244, 146, 10, 5, C.oro2);
    }

    /** Los detalles de la oficina que se animan, encima del fondo guardado. */
    function detallesVivos() {
        R(166, 27, 4 + (Math.floor(t / 40) % 14), 2, C.oro2);  // barra de progreso de la pizarra
        if (Math.floor(t / 24) % 2) { R(13, 22, 1, 3, C.gris2); R(15, 20, 1, 3, C.gris2); } else { R(14, 21, 1, 3, C.gris2); R(16, 23, 1, 2, C.gris2); }   // vapor del café
        for (let i = 0; i < 6; i++) { R(240, 16 + i * 5, 1, 1, ((t / 7 + i * 3) % 5) < 3 ? C.verde : C.oscuro); R(237, 16 + i * 5, 1, 1, ((t / 11 + i) % 6) < 2 ? C.oro : C.oscuro); }   // luces del servidor
        const vaiven = Math.sin(t / 50) > 0 ? 1 : 0;             // planta
        R(294 + vaiven, 58, 8, 10, C.verde2); R(300, 54 - vaiven, 9, 12, C.verde); R(297, 62, 14, 8, C.verde2); R(302 + vaiven, 50, 4, 6, C.verde);
    }

    const rgba = (hex, a) => {
        const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
        if (!m) return `rgba(148,163,184,${a})`;
        const n = parseInt(m[1], 16);
        return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
    };

    const oscurecer = (hex, f) => {
        const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
        if (!m) return "#2a3470";
        const n = parseInt(m[1], 16), k = (v) => Math.round(v * f + 21 * (1 - f));
        return `rgb(${k(n >> 16)},${k((n >> 8) & 255)},${k(n & 255)})`;
    };
    const letrero = (cx, y, texto, c, maxW) => {
        g.font = "bold 5px 'Inter', sans-serif"; g.textAlign = "center";
        const w = Math.min(maxW, Math.ceil(g.measureText(texto).width) + 8);
        R(cx - w / 2 - 1, y - 1, w + 2, 9, "#0A0E27"); R(cx - w / 2, y, w, 7, oscurecer(c, .55)); R(cx - w / 2, y, w, 1, c);
        g.fillStyle = "#FFFFFF"; g.fillText(texto, cx, y + 5.5, w - 4);
    };

    /** Capa del piso (antes de muebles y personas): alfombra y paredes de vidrio de fondo y laterales. */
    function piso() {
        for (const r of plano.regiones) {
            const c = r.area.color || "#94A3B8", y0 = TRABAJO.y0;
            // Alfombra de la sala con su color
            g.fillStyle = rgba(c, .10); g.fillRect(r.x0, y0, r.x1 - r.x0, FRENTE - y0);
            for (let y = y0 + 6; y < FRENTE; y += 8) { g.fillStyle = rgba(c, .05); g.fillRect(r.x0 + 1, y, r.x1 - r.x0 - 2, 1); }
            // Pared de vidrio del fondo y laterales (con marcos)
            const vidrio = "rgba(186,230,253,.22)", marco = "#3a4690";
            R(r.x0, y0, r.x1 - r.x0, 2, vidrio); R(r.x0, y0, r.x1 - r.x0, 1, "rgba(255,255,255,.18)");
            for (const x of [r.x0 - 1, r.x1 - 1]) {
                R(x, y0, 2, FRENTE - y0, vidrio); R(x, y0, 1, FRENTE - y0, "rgba(255,255,255,.14)");
                for (let y = y0; y < FRENTE; y += 22) R(x, y, 2, 2, marco);
            }
            R(r.x0 - 1, y0, 2, 2, marco); R(r.x1 - 1, y0, 2, 2, marco);
            // Franja del color del área arriba (como un cabezal)
            R(r.x0 + 1, y0 + 2, r.x1 - r.x0 - 2, 1, rgba(c, .7));
        }
    }

    /** Vidrio del frente de cada sala (con puerta y letrero), ordenado por profundidad con el resto. */
    function objetosAreas() {
        const lista = [];
        {
            for (const r of plano.regiones) {
                const c = r.area.color || "#94A3B8", mx = Math.round((r.x0 + r.x1) / 2);
                lista.push({ y: FRENTE + 1, d: () => {   // vidrio del frente con la puerta y el letrero
                    const vidrio = "rgba(186,230,253,.20)", marco = "#3a4690";
                    const tramos = [[r.x0, mx - PUERTA / 2], [mx + PUERTA / 2, r.x1]];
                    for (const [a, b] of tramos) {
                        R(a, FRENTE - 9, b - a, 11, vidrio); R(a, FRENTE - 9, b - a, 1, "rgba(255,255,255,.25)");
                        R(a, FRENTE + 1, b - a, 1, marco);
                        for (let x = a + 3; x < b - 2; x += 9) R(x, FRENTE - 7, 1, 6, "rgba(255,255,255,.10)");
                    }
                    R(mx - PUERTA / 2 - 1, FRENTE - 12, 2, 14, marco); R(mx + PUERTA / 2 - 1, FRENTE - 12, 2, 14, marco);
                    R(r.x0 - 1, FRENTE - 10, 2, 12, marco); R(r.x1 - 1, FRENTE - 10, 2, 12, marco);
                    // Letrero sobre el vidrio de la izquierda de la puerta (abajo de los nombres de los agentes)
                    const ancho = mx - PUERTA / 2 - r.x0 - 2;
                    if (r.area.nombre) letrero(Math.round(r.x0 + 1 + ancho / 2), FRENTE - 7, r.area.nombre.toUpperCase(), c, Math.max(18, ancho));
                } });
            }
        }
        return lista;
    }

    function sofa() {
        R(266, 152, 50, 6, C.sofa); R(266, 158, 50, 8, C.sofa2); R(264, 154, 4, 12, C.sofa2); R(314, 154, 4, 12, C.sofa2);
        R(268, 159, 14, 2, "#2563eb"); R(284, 159, 14, 2, "#2563eb"); R(300, 159, 14, 2, "#2563eb");
    }

    function linea(x, y, frac, largo, c) {
        const ang = frac * Math.PI * 2 - Math.PI / 2;
        g.strokeStyle = c; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y);
        g.lineTo(x + Math.cos(ang) * largo, y + Math.sin(ang) * largo); g.stroke();
    }

    function mesaReunion() {
        const m = MESA_REUNION;
        R(m.x, m.y, m.w, m.h, C.madera); R(m.x, m.y, m.w, 2, "#4b579a"); R(m.x + 2, m.y + m.h, 2, 4, C.madera3); R(m.x + m.w - 4, m.y + m.h, 2, 4, C.madera3);
        R(m.x + 10, m.y + 3, 6, 3, C.blanco); R(m.x + 30, m.y + 3, 8, 3, C.gris2); R(m.x + 44, m.y + 2, 3, 3, C.oro);
        if (reunion) R(m.x + 22, m.y + 2, 6, 4, C.oro);  // laptop encendido en reunión
    }

    function escritorioDibujo(p) {
        const { x, y } = p.mesa;
        const est = p.a.estado || "libre";
        const h = hash(p.id);
        // Monitor
        R(x - 8, y - 12, 16, 11, C.oscuro); R(x - 7, y - 11, 14, 9, C.metal2);
        const pantalla = est === "trabajando" ? "#1e3a8a" : est === "error" ? "#7f1d1d" : est === "esperando" ? "#1e40af" : "#111842";
        R(x - 6, y - 10, 12, 7, pantalla);
        if (est === "trabajando") for (let i = 0; i < 3; i++) R(x - 5, y - 9 + i * 2, 2 + ((t / 5 + i * 4 + h) % 9), 1, i === 1 ? C.oro : C.gris2);
        if (est === "esperando") R(x - 1, y - 9 + (Math.floor(t / 20) % 2), 2, 4, C.blanco);
        if (est === "error") { R(x - 2, y - 8, 4, 1, C.rojo); R(x - 2, y - 6, 4, 1, C.rojo); }
        if (est === "libre") R(x - 5 + ((t / 30 + h) % 10), y - 8, 2, 2, "#26326a"); // salvapantallas
        R(x - 1, y - 2, 2, 2, C.metal2);
        // Mesa
        R(x - 15, y, 30, 8, C.madera); R(x - 15, y, 30, 2, "#4b579a"); R(x - 15, y + 8, 30, 3, C.madera3);
        R(x - 14, y + 11, 2, 4, C.madera3); R(x + 12, y + 11, 2, 4, C.madera3);
        R(x - 5, y + 3, 10, 2, C.metal2); R(x + 7, y + 3, 3, 3, C.gris2);                         // teclado y mouse
        R(x - 12, y + 2, 3, 4, p.a.color || C.oro); R(x - 12, y + 2, 3, 1, "rgba(255,255,255,.4)"); // taza con su color
        if (h % 3 === 0) { R(x + 10, y - 5, 3, 5, C.maceta); R(x + 9, y - 9, 5, 5, C.verde); }      // planta pequeña
        else if (h % 3 === 1) { R(x + 11, y - 8, 1, 8, C.metal); R(x + 9, y - 9, 5, 2, C.oro2); }  // lámpara
        else { R(x + 9, y - 4, 4, 4, C.blanco); R(x + 9, y - 2, 4, 1, C.gris); }                   // libreta
    }

    function sillaDibujo(s, ocupada) {
        R(s.x - 4, s.y - 4, 9, 4, "#1e2647"); R(s.x - 4, s.y, 9, 2, "#151b38");
        if (!ocupada) R(s.x - 4, s.y - 10, 9, 6, "#1e2647");
        R(s.x - 1, s.y + 2, 2, 3, C.metal2); R(s.x - 3, s.y + 4, 7, 1, C.metal2);
    }

    function persona(p) {
        const a = p.a;
        const sentado = !p.andando && p.destino?.sentado && Math.hypot(p.x - p.destino.x, p.y - p.destino.y) < 1;
        const vista = p.andando ? p.vista : (p.destino?.mira || "frente");
        const paso = p.andando ? (Math.floor((t + p.fase) / 7) % 2) : 0;
        const parpadeo = Math.floor((t + p.fase * 3) / 4) % 70 === 0;
        const tecleando = sentado && a.estado === "trabajando" && Math.floor(t / 4) % 2 === 0;
        g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(Math.round(p.x) - 4, Math.round(p.y), 9, 2);
        dibujarPersona(g, Math.round(p.x), Math.round(p.y), a, { vista, postura: sentado ? "sentado" : "pie", paso, parpadeo, tecleando });
        p.cabeza = { x: Math.round(p.x), y: Math.round(p.y) - (sentado ? 16 : 19) };
    }

    function encima(p) {
        const a = p.a, x = p.cabeza?.x ?? p.x, y = p.cabeza?.y ?? p.y - 19;
        const est = a.estado || "libre";
        const sel = p.id === seleccionado, sobre = p.id === hover;
        // Icono de estado sobre la cabeza
        const brinco = Math.floor(t / 18) % 2;
        if (est === "trabajando") puntos(x, y - 6);
        else if (est === "esperando") icono(x, y - 7 - brinco, "!", C.azul);
        else if (est === "error") icono(x, y - 7 - brinco, "×", C.rojo);
        else if (!p.andando && p.destino?.sentado && p.destino.mira === "frente" && (t / 60 + p.fase) % 8 < 3) zz(x + 4, y - 4);
        // Burbuja: al pasar el mouse, al seleccionarlo o unos segundos después de un cambio
        if (a.burbuja && (sel || sobre || (p.burbujaHasta || 0) > t || est === "esperando")) burbuja(x, y - (est === "libre" ? 3 : 12), a.burbuja);
        // Etiqueta con el nombre
        g.font = "5px 'Inter', sans-serif"; g.textAlign = "center";
        const w = Math.ceil(g.measureText(a.nombre).width) + 6;
        const ty = Math.round(p.y) + 3 + (p.bajarEtiqueta || 0);
        g.fillStyle = sel ? C.oro : "rgba(7,10,28,.72)";
        g.fillRect(Math.round(p.x - w / 2), ty, w, 7);
        g.fillStyle = sel ? C.oscuro : C.blanco;
        g.fillText(a.nombre + (a.esJefe ? " ★" : ""), Math.round(p.x), ty + 5.2);
        if (sel || sobre) { g.strokeStyle = sel ? C.oro : "rgba(250,204,21,.5)"; g.lineWidth = 1; g.strokeRect(Math.round(p.x) - 7.5, y - 2.5, 16, (p.y - y) + 3); }
    }

    function puntos(x, y) {
        R(x - 7, y - 4, 15, 7, C.blanco); R(x - 1, y + 3, 2, 1, C.blanco);
        for (let i = 0; i < 3; i++) R(x - 4 + i * 4, y - 1 - ((Math.floor(t / 8) % 3) === i ? 1 : 0), 2, 2, C.oscuro);
    }
    function icono(x, y, s, c) {
        R(x - 4, y - 5, 9, 9, c); R(x - 1, y + 4, 2, 1, c);
        g.fillStyle = C.oscuro; g.font = "bold 7px 'Inter', sans-serif"; g.textAlign = "center"; g.fillText(s, x + 0.5, y + 2.5);
    }
    function zz(x, y) {
        g.fillStyle = C.gris2; g.font = "bold 5px 'Inter', sans-serif"; g.textAlign = "left";
        g.fillText("z", x, y - (t / 20 % 4)); g.fillText("z", x + 3, y - 4 - (t / 20 % 4));
    }
    function burbuja(x, y, texto) {
        const s = texto.length > 34 ? texto.slice(0, 33) + "…" : texto;
        g.font = "5px 'Inter', sans-serif";
        const w = Math.min(130, Math.ceil(g.measureText(s).width) + 8);
        const bx = Math.max(2, Math.min(W - w - 2, Math.round(x - w / 2)));
        R(bx - 1, y - 11, w + 2, 10, C.oscuro); R(bx, y - 10, w, 8, C.blanco);
        R(x - 1, y - 2, 3, 1, C.blanco); R(x, y - 1, 1, 1, C.blanco);
        g.fillStyle = C.oscuro; g.textAlign = "left"; g.fillText(s, bx + 4, y - 4.3);
    }

    function luz() {
        // Penumbra general y luz de los monitores encendidos
        const noche = cielo().luces;
        g.fillStyle = noche ? "rgba(3,5,18,.28)" : "rgba(3,5,18,.10)";
        g.fillRect(0, 0, W, H);
        g.globalCompositeOperation = "lighter";
        for (const p of personas.values()) {
            const est = p.a.estado || "libre";
            if (est === "libre") continue;
            const c = est === "trabajando" ? "250,204,21" : est === "error" ? "255,107,107" : "96,165,250";
            const r = g.createRadialGradient(p.mesa.x, p.mesa.y - 4, 1, p.mesa.x, p.mesa.y - 4, 26);
            r.addColorStop(0, `rgba(${c},${.22 + Math.sin(t / 20) * .04})`); r.addColorStop(1, `rgba(${c},0)`);
            g.fillStyle = r; g.fillRect(p.mesa.x - 26, p.mesa.y - 30, 52, 56);
        }
        if (reunion) {
            const r = g.createRadialGradient(160, 56, 2, 160, 56, 50);
            r.addColorStop(0, "rgba(250,204,21,.18)"); r.addColorStop(1, "rgba(250,204,21,0)");
            g.fillStyle = r; g.fillRect(110, 10, 100, 90);
        }
        g.globalCompositeOperation = "source-over";
        // Viñeta
        const v = g.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, 200);
        v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,.35)");
        g.fillStyle = v; g.fillRect(0, 0, W, H);
    }

    let oculta = false;
    /** Las etiquetas de nombre que se pisarían (gente parada junta) bajan un renglón hasta que no se tocan. */
    function separarEtiquetas(lista) {
        g.font = "5px 'Inter', sans-serif";
        const puestas = [];
        for (const p of [...lista].sort((a, b) => a.y - b.y || a.x - b.x)) {
            const w = Math.ceil(g.measureText(p.a.nombre + (p.a.esJefe ? " ★" : "")).width) + 6;
            const x0 = p.x - w / 2, x1 = p.x + w / 2;
            let ty = Math.round(p.y) + 3, baja = 0;
            while (baja < 24 && puestas.some(q => x0 < q.x1 + 1 && x1 > q.x0 - 1 && ty + baja < q.y1 + 1 && ty + baja + 7 > q.y0 - 1)) baja += 8;
            p.bajarEtiqueta = baja;
            puestas.push({ x0, x1, y0: ty + baja, y1: ty + baja + 7 });
        }
    }

    function cuadro() {
        // Si la oficina no se ve (otra pestaña del admin u otra ventana), no se dibuja: antes seguía a ~60 cuadros por segundo
        // y en el celular gastaba batería. Se mira de nuevo cada medio segundo.
        if (document.hidden || !canvas.isConnected || canvas.offsetParent === null) { oculta = true; raf = setTimeout(() => { raf = requestAnimationFrame(cuadro); }, 500); return; }
        if (oculta) { oculta = false; ajustar(); }   // al volver a verse, el tamaño puede haber cambiado
        t++;
        g.setTransform(escala, 0, 0, escala, 0, 0);
        g.imageSmoothingEnabled = false;
        pintarFondo();
        detallesVivos();
        const lista = [...personas.values()];
        lista.forEach(mover);
        const usadas = new Set(lista.filter(p => !p.andando && p.destino?.sentado).map(p => `${p.destino.x},${p.destino.y}`));
        const objetos = [
            { y: MESA_REUNION.y + 6, d: mesaReunion },
            { y: 158, d: sofa },
            ...objetosAreas(),
            ...SILLAS_REUNION.filter(s => !s.de).map(s => ({ y: s.y - 1, d: () => sillaDibujo(s, usadas.has(`${s.x},${s.y}`)) })),
            ...lista.map(p => ({ y: p.mesa.y + 6, d: () => escritorioDibujo(p) })),
            ...lista.map(p => ({ y: p.silla.y - 1, d: () => sillaDibujo(p.silla, usadas.has(`${p.silla.x},${p.silla.y}`)) })),
            ...lista.map(p => ({ y: p.y + (p.destino?.sentado && !p.andando ? 0.5 : 0), d: () => persona(p) }))
        ].sort((a, b) => a.y - b.y);
        objetos.forEach(o => o.d());
        luz();
        separarEtiquetas(lista);
        lista.sort((a, b) => (a.id === seleccionado) - (b.id === seleccionado)).forEach(encima);
        raf = requestAnimationFrame(cuadro);
    }

    function ajustar() {
        const ancho = canvas.clientWidth || 960;
        escala = Math.max(2, Math.round((ancho * (window.devicePixelRatio || 1)) / W));
        canvas.width = W * escala; canvas.height = H * escala;
    }

    function enPunto(ev) {
        const r = canvas.getBoundingClientRect();
        const x = (ev.clientX - r.left) / r.width * W, y = (ev.clientY - r.top) / r.height * H;
        let mejor = null, dist = 12;
        for (const p of personas.values()) {
            const d = Math.hypot(p.x - x, p.y - 9 - y);
            if (d < dist) { dist = d; mejor = p; }
        }
        return mejor;
    }

    canvas.addEventListener("click", (ev) => { const p = enPunto(ev); if (p) onClick?.(p.id); });
    canvas.addEventListener("mousemove", (ev) => { const p = enPunto(ev); hover = p?.id || null; canvas.style.cursor = p ? "pointer" : "default"; });
    canvas.addEventListener("mouseleave", () => { hover = null; });
    window.addEventListener("resize", ajustar);
    ajustar();
    raf = requestAnimationFrame(cuadro);

    return {
        sincronizar, ajustar,
        seleccionar: (id) => { seleccionado = id; },
        reunion: (on) => { reunion = on; personas.forEach(p => ir(p, destino(p))); },
        detener: () => { cancelAnimationFrame(raf); clearTimeout(raf); window.removeEventListener("resize", ajustar); document.fonts?.removeEventListener?.("loadingdone", rehacerFondo); }
    };
}
