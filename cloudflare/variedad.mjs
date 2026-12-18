/* Variedad visual de los videos: cada video parte de un CONCEPTO distinto al de los últimos y debe cumplir
 * reglas estructurales (tipos de escena, fondos, cámara, apertura, secuencia). Todo lo numérico se ajusta
 * desde la página (Oficina/config.produccion.variedad). Funciones puras: el worker las usa y se prueban sin red. */

export const VARIEDAD_BASE = { activa: true, evitarUltimos: 8, maxPorTipo: 2, minTipos: 4, minLooks: 2, minCamaras: 2,
    obligatorios: 5, minObligatorios: 3, evitarComponentes: 3, claroCada: 3 };

export const CONCEPTOS = [
    { id: "interfaz-en-uso", nombre: "Interfaz en uso", prefab: ["telefono", "web", "panel"], tipos: ["notificaciones", "terminal", "libre"],
      directiva: "Que se vea ALGO USÁNDOSE en pantalla: un teléfono, una web o un panel con cosas que aparecen, se marcan y suben. El producto es el protagonista, no el texto." },
    { id: "antes-despues", nombre: "Antes y después", prefab: ["comparar"], tipos: ["dividida", "contador", "libre"],
      directiva: "Todo el video es un contraste: lo que duele hoy contra cómo queda. Pantallas divididas, un número o dato que cambia y escenas libres con el 'antes' desordenado y el 'después' limpio." },
    { id: "conversacion", nombre: "Conversación", prefab: ["chat"], tipos: ["notificaciones", "palabras", "libre"],
      directiva: "Cuenta la idea como un diálogo: mensajes de un cliente, respuestas, avisos que llegan. Voz de persona real, no de folleto." },
    { id: "paso-a-paso", nombre: "Paso a paso", prefab: ["pasos", "flujo"], tipos: ["terminal", "contador", "libre"],
      directiva: "Un recorrido ordenado de principio a fin: pasos numerados, flechas, líneas que conectan. Cada escena es una estación del camino." },
    { id: "caos-a-orden", nombre: "Del caos al orden", prefab: ["caos"], tipos: ["marquesina", "dividida", "libre"],
      directiva: "Empieza con el desorden (papeles, notificaciones, cosas que se pisan) y termina con todo en su lugar. El movimiento cuenta la historia." },
    { id: "tipografia-cinetica", nombre: "Tipografía cinética", prefab: [], tipos: ["palabras", "marquesina", "contador", "terminal"],
      directiva: "Las palabras son el espectáculo: frases que golpean al ritmo de la voz, marquesinas gigantes en sentidos opuestos, un número enorme. Sin prefabricadas." },
    { id: "mapa-de-conexiones", nombre: "Mapa de conexiones", prefab: ["conexion"], tipos: ["libre", "notificaciones", "dividida"],
      directiva: "Iconos que se conectan y orbitan alrededor de una idea central: sistemas que hablan entre sí. Líneas con pulso y cosas que viajan de un punto a otro." },
    { id: "tiempo-ganado", nombre: "Tiempo ganado", prefab: ["reloj"], tipos: ["contador", "terminal", "libre"],
      directiva: "Gira alrededor del tiempo: horas que se van, minutos que se recuperan, un contador que cambia. Ritmo rápido y cortes secos." },
    { id: "documento-a-datos", nombre: "Del papel a los datos", prefab: ["documento", "lista"], tipos: ["terminal", "libre", "contador"],
      directiva: "Un papel, una hoja o una lista se convierte en datos ordenados que se mueven solos. Lo manual se vuelve automático ante los ojos del espectador." }
];

const num = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : d; };

export function reglaVariedad(config) {
    const c = config?.produccion?.variedad || {};
    return {
        activa: c.activa !== false,
        evitarUltimos: num(c.evitarUltimos, VARIEDAD_BASE.evitarUltimos, 1, 20),
        maxPorTipo: num(c.maxPorTipo, VARIEDAD_BASE.maxPorTipo, 1, 4),
        minTipos: num(c.minTipos, VARIEDAD_BASE.minTipos, 2, 6),
        minLooks: num(c.minLooks, VARIEDAD_BASE.minLooks, 1, 3),
        minCamaras: num(c.minCamaras, VARIEDAD_BASE.minCamaras, 0, 4),
        obligatorios: num(c.obligatorios, VARIEDAD_BASE.obligatorios, 2, 8),
        minObligatorios: num(c.minObligatorios, VARIEDAD_BASE.minObligatorios, 1, 8),
        evitarComponentes: num(c.evitarComponentes, VARIEDAD_BASE.evitarComponentes, 0, 10),
        claroCada: num(c.claroCada, VARIEDAD_BASE.claroCada, 0, 10)
    };
}

/** Elige el concepto que lleva más tiempo sin usarse (o nunca usado); nunca uno de los últimos `evitarUltimos`. */
export function elegirConcepto(recientes, regla, azar = Math.random) {
    const usados = (recientes || []).map(r => r.concepto).filter(Boolean);
    const evitar = Math.min(regla.evitarUltimos, CONCEPTOS.length - 1);
    const vetados = new Set(usados.slice(-evitar));
    const libres = CONCEPTOS.filter(c => !vetados.has(c.id));
    const antiguedad = (c) => { const i = usados.lastIndexOf(c.id); return i < 0 ? Infinity : usados.length - i; };
    const maxAnt = Math.max(...libres.map(antiguedad));
    const candidatos = libres.filter(c => antiguedad(c) === maxAnt);
    return candidatos[Math.floor(azar() * candidatos.length)] || libres[0] || CONCEPTOS[0];
}

export const conceptoPorId = (id) => CONCEPTOS.find(c => c.id === id) || null;

export function directivaConcepto(c, regla) {
    if (!c) return "";
    return `CONCEPTO VISUAL OBLIGATORIO DE ESTE VIDEO: «${c.nombre}». ${c.directiva}
Úsalo como columna vertebral: al menos 2 escenas de estos tipos: ${[...c.prefab, ...c.tipos].join(", ")}${c.prefab.length ? ` (la prefabricada recomendada es una de: ${c.prefab.join(", ")})` : ""}.
VARIEDAD (se revisa automáticamente): máx. ${regla.maxPorTipo} escenas del mismo tipo; al menos ${regla.minTipos} tipos de escena distintos; al menos ${regla.minLooks} fondos distintos ("look"); "camara" en al menos ${regla.minCamaras} escenas; no abras con el mismo tipo de escena que los videos anteriores ni repitas su secuencia.`;
}

/* ---------- Componentes del KIT (motor HyperFrames) ----------
 * El worker reparte por video unos componentes OBLIGATORIOS (los que llevan más tiempo sin salir) y PROHÍBE los de los
 * últimos videos, para que Lía no arme siempre el mismo Reel con telefono + notificacion + anillo. */
export const KIT_COMPONENTES = {
    base: ["telefono", "notificacion", "buscador", "notas", "anillo", "carrusel", "contador", "profundidad", "sacudir", "destello", "chispas"],
    "tanda 1": ["planos", "despiece", "rejilla", "teclado", "bezier", "seleccion", "globo", "mapa", "edificios", "segmentos", "eta", "pines", "descarga"],
    "tanda 2": ["rayos", "diana", "tunel", "caen", "repartidor", "boton", "vortice", "eco", "pildora", "tareas", "progreso", "terminal", "orbitas", "bombilla"],
    "tanda 3": ["revelado", "heroe", "hielos", "arcos", "frase", "menu3d", "chat", "gigante", "radial", "galaxia", "celular"],
    "tanda 4": ["cubo", "kanban", "confirmado", "flujo", "documentos", "pantallas"]
};
/* Piezas de apoyo: se pueden usar siempre y no cuentan para la rotación. */
export const KIT_LIBRES = ["fondo", "titular", "subtitulo", "etiqueta", "claro", "icono", "rnd", "ajustar", "ajustarTodo", "entrada", "transicion",
    "toca", "estado", "exito", "mano", "C", "CURSOR", "posicion", "escena", "nuevo", "ENTRADAS", "aro"];
export const TRANSICIONES = ["iris", "barrido", "persiana", "boton"];
const ROTAN = Object.values(KIT_COMPONENTES).flat();
const tandaDe = (c) => Object.keys(KIT_COMPONENTES).find(k => KIT_COMPONENTES[k].includes(c)) || "";

/** Componentes del KIT que usa un HTML (sin los de apoyo), sin repetir y en orden de aparición. */
export function componentesUsados(html) {
    const vistos = [];
    for (const m of String(html || "").matchAll(/\bKIT\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
        if (!KIT_LIBRES.includes(m[1]) && !vistos.includes(m[1])) vistos.push(m[1]);
    }
    return vistos;
}
export function transicionesUsadas(html) {
    return [...String(html || "").matchAll(/KIT\s*\.\s*transicion\s*\([^;]*?["'`](iris|barrido|persiana|boton)["'`]/g)].map(m => m[1]);
}

/** Reparte los componentes de este video: obligatorios (los más antiguos sin usarse, sin dos de la misma tanda seguidos)
 *  y prohibidos (los de los últimos `evitarComponentes` videos). claro: true si ya toca una escena clara isométrica. */
export function elegirComponentes(recientes, regla, azar = Math.random) {
    const conComp = (recientes || []).filter(r => Array.isArray(r.componentes));
    const k = regla.evitarComponentes;
    const prohibidos = [...new Set((k > 0 ? conComp.slice(-k) : []).flatMap(r => r.componentes))].filter(c => ROTAN.includes(c));
    const usados = conComp.flatMap(r => r.componentes);
    const edad = (c) => { const i = usados.lastIndexOf(c); return i < 0 ? Infinity : usados.length - i; };
    // Barajar con `azar` y luego ordenar por antigüedad (desempate aleatorio pero estable dentro de la llamada).
    const libres = ROTAN.filter(c => !prohibidos.includes(c)).map(c => ({ c, e: edad(c), r: azar() }))
        .sort((a, b) => (b.e === a.e ? a.r - b.r : b.e - a.e));
    const obligatorios = [], porTanda = {};
    const tope = Math.ceil(regla.obligatorios / 2);                 // no más de la mitad de una sola tanda
    for (const { c } of libres) {
        if (obligatorios.length >= regla.obligatorios) break;
        const t = tandaDe(c);
        if ((porTanda[t] || 0) >= tope) continue;
        obligatorios.push(c); porTanda[t] = (porTanda[t] || 0) + 1;
    }
    for (const { c } of libres) { if (obligatorios.length >= regla.obligatorios) break; if (!obligatorios.includes(c)) obligatorios.push(c); }
    const ultimos = conComp.slice(-Math.max(0, regla.claroCada - 1));
    const claro = regla.claroCada > 0 && conComp.length >= regla.claroCada - 1 && !ultimos.some(r => r.claro);
    const prevTrans = [...(conComp.at(-1)?.transiciones || [])].sort().join(",");
    return { obligatorios, prohibidos, claro, transicionesPrevias: prevTrans ? prevTrans.split(",") : [] };
}

export function directivaComponentes(sel, regla) {
    if (!sel) return "";
    const tr = sel.transicionesPrevias?.length ? ` Transiciones: no repitas la combinación del video anterior (${sel.transicionesPrevias.join(", ")}); prueba ${TRANSICIONES.filter(t => !sel.transicionesPrevias.includes(t)).join(" o ") || "otro orden"}.` : "";
    return `
COMPONENTES DE ESTE VIDEO (se revisa automáticamente; elegidos entre los que llevan más tiempo sin salir):
- OBLIGATORIOS (usa al menos ${Math.min(regla.minObligatorios, sel.obligatorios.length)}, cada uno donde encaje con la voz): ${sel.obligatorios.map(c => "KIT." + c).join(", ")}
- PROHIBIDOS (salieron en los últimos videos): ${sel.prohibidos.length ? sel.prohibidos.map(c => "KIT." + c).join(", ") : "ninguno"}
${sel.claro ? "- Este video lleva AL MENOS UNA escena clara isométrica (KIT.claro + KIT.subtitulo y uno de: cubo, kanban, confirmado, flujo, documentos, pantallas).\n" : ""}Siempre puedes usar: ${KIT_LIBRES.filter(c => !["C", "CURSOR", "posicion", "escena", "nuevo", "rnd", "ajustar", "ajustarTodo", "ENTRADAS", "aro"].includes(c)).map(c => "KIT." + c).join(", ")}.${tr}`;
}

/** Problemas de componentes en el HTML del animador (vacío si cumple). */
export function revisarComponentes(html, sel, regla) {
    if (!sel) return [];
    const usados = componentesUsados(html), errores = [];
    const cumple = sel.obligatorios.filter(c => usados.includes(c));
    const min = Math.min(regla.minObligatorios, sel.obligatorios.length);
    if (cumple.length < min) errores.push(`Usaste ${cumple.length} de los componentes obligatorios; usa al menos ${min} de: ${sel.obligatorios.filter(c => !usados.includes(c)).map(c => "KIT." + c).join(", ")}.`);
    const malos = usados.filter(c => sel.prohibidos.includes(c));
    if (malos.length) errores.push(`Usaste componentes prohibidos para este video: ${malos.map(c => "KIT." + c).join(", ")}. Cámbialos por obligatorios o por elementos tuyos.`);
    if (sel.claro && !/\bKIT\s*\.\s*claro\s*\(/.test(String(html))) errores.push("Falta la escena clara isométrica: abre una escena con KIT.claro(tl, n, t) y usa KIT.subtitulo con uno de cubo, kanban, confirmado, flujo, documentos o pantallas.");
    const tr = transicionesUsadas(html);
    if (tr.length && sel.transicionesPrevias?.length && [...new Set(tr)].sort().join(",") === [...new Set(sel.transicionesPrevias)].sort().join(","))
        errores.push(`Las transiciones (${[...new Set(tr)].join(", ")}) son las mismas del video anterior: cambia al menos una.`);
    return errores;
}

/** Huella de componentes que se suma a la del guion (misma pieza) cuando el animador termina. */
export function huellaComponentes(html) {
    return { componentes: componentesUsados(html), transiciones: transicionesUsadas(html), claro: /\bKIT\s*\.\s*claro\s*\(/.test(String(html || "")) };
}

export function huella(guion, conceptoId, pieza = "") {
    const tipos = (guion?.escenas || []).map(e => e?.tipo).filter(Boolean);
    return { pieza, concepto: conceptoId || "", tipos, en: new Date().toISOString() };
}

/** Devuelve la lista de problemas (vacía si el guion es lo bastante variado). */
export function revisarVariedad(guion, regla, concepto, recientes = []) {
    const errores = [];
    const escenas = guion?.escenas || [];
    const tipos = escenas.map(e => e?.tipo);
    const sinCierre = escenas.filter(e => e?.tipo !== "cierre");
    const cuenta = {};
    for (const t of sinCierre.map(e => e.tipo)) cuenta[t] = (cuenta[t] || 0) + 1;
    for (const [t, n] of Object.entries(cuenta)) {
        if (n > regla.maxPorTipo) errores.push(`Hay ${n} escenas de tipo «${t}»; el máximo es ${regla.maxPorTipo}. Cambia ${n - regla.maxPorTipo} por otros tipos.`);
    }
    const distintos = new Set(sinCierre.map(e => e.tipo)).size;
    const minTipos = Math.min(regla.minTipos, sinCierre.length);
    if (distintos < minTipos) errores.push(`Solo usa ${distintos} tipos de escena distintos; necesita al menos ${minTipos}.`);
    const looks = new Set(escenas.map(e => e?.look || "oscuro")).size;
    if (looks < regla.minLooks) errores.push(`Todas las escenas comparten fondo; usa al menos ${regla.minLooks} looks distintos (oscuro, amarillo, azul).`);
    const camaras = escenas.filter(e => e?.camara).length;
    if (camaras < regla.minCamaras) errores.push(`Solo ${camaras} escena(s) con "camara"; pon movimiento de cámara en al menos ${regla.minCamaras}.`);
    if (concepto) {
        const propios = new Set([...concepto.prefab, ...concepto.tipos]);
        const n = sinCierre.filter(e => propios.has(e.tipo)).length;
        if (n < 2) errores.push(`No sigue el concepto «${concepto.nombre}»: usa al menos 2 escenas de ${[...propios].join(", ")}.`);
    }
    const previos = (recientes || []).slice(-regla.evitarUltimos);
    const apertura = tipos[0];
    const aperturas = previos.slice(-3).map(r => r.tipos?.[0]).filter(Boolean);
    if (apertura && aperturas.includes(apertura)) errores.push(`Abre con «${apertura}» igual que uno de los últimos 3 videos; abre con otro tipo de escena.`);
    const firma = tipos.join(">");
    if (firma && previos.some(r => (r.tipos || []).join(">") === firma)) errores.push("La secuencia de tipos de escena es idéntica a la de un video reciente; cámbiala.");
    return errores;
}
