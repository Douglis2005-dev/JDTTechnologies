/* Variedad visual de los videos: cada video parte de un CONCEPTO distinto al de los últimos y debe cumplir
 * reglas estructurales (tipos de escena, fondos, cámara, apertura, secuencia). Todo lo numérico se ajusta
 * desde la página (Oficina/config.produccion.variedad). Funciones puras: el worker las usa y se prueban sin red. */

export const VARIEDAD_BASE = { activa: true, evitarUltimos: 8, maxPorTipo: 2, minTipos: 4, minLooks: 2, minCamaras: 2 };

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
        minCamaras: num(c.minCamaras, VARIEDAD_BASE.minCamaras, 0, 4)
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
