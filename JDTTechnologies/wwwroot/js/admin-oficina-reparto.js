/* ============================================
   JDT TECHNOLOGICS — Reparto de modelos entre agentes (⚙ → Modelos → Sugerir modelos por agente)
   Archivo: wwwroot/js/admin-oficina-reparto.js (módulo ES sin dependencias; se prueba en cloudflare/reparto.test.mjs)

   1. Perfil del agente: qué necesita para su trabajo, leído de su labor, su rol, su «cuándo» y sus instrucciones.
   2. Ficha del modelo: qué sabe hacer, por su familia, tamaño, contexto y lo que informa el proveedor hoy.
   3. Reparto de TODO el equipo a la vez: cada modelo tiene un solo dueño y gana la combinación que mejor le queda al
      equipo completo (no agente por agente, que es como todos terminaban con el mismo).
   Las fichas salen de reglas sobre lo público de cada modelo, no de un examen: son una guía, y tú decides si se aplican.
   ============================================ */

export const HABILIDADES = {
    razona: "razonar", espanol: "escribir en español", codigo: "código", largo: "leer textos largos", rapido: "responder rápido", vision: "ver imágenes"
};

/** Punto de partida de cada labor; encima se suma lo que diga la ficha del agente. */
const BASE = {
    jefe: { razona: 3, espanol: 2, rapido: 1 },
    investigador: { largo: 3, razona: 2, espanol: 1 },
    guionista: { espanol: 4, razona: 2 },
    disenador: { espanol: 2, rapido: 2, razona: 1 },
    prospector: { espanol: 3, rapido: 2 },
    revisor: { razona: 3, espanol: 1, vision: 1, largo: 1 },
    qa: { razona: 3, codigo: 3, largo: 1 },
    seo: { espanol: 2, razona: 2, codigo: 1, largo: 1 },
    posicionamiento: { razona: 1, rapido: 2, espanol: 1 },
    animador: { razona: 3, espanol: 1, codigo: 1, largo: 1 },
    desarrollador: { codigo: 4, razona: 2, largo: 2 },
    general: { espanol: 2, razona: 1, rapido: 1 }
};
/** Palabras de la ficha del agente que piden cada habilidad. */
const SENALES = {
    razona: /analiz|decid|planea|prioriz|eval[uú]a|calific|criteri|estrateg|coordin|divid|compar|diagn[oó]stic|revis/gi,
    espanol: /redact|guion|gui[oó]n|caption|copy|textos?\b|mensaje|locuci|ortograf|titular|t[ií]tulo|escrib|tono/gi,
    codigo: /c[oó]digo|script|program|python|javascript|html|css|\bapi\b|github|repositorio|\bbugs?\b|pruebas? automat/gi,
    largo: /investig|fuentes|art[ií]culos|documentos|repositorio|archivos? complet|noticias|tendencia|informe/gi,
    rapido: /r[aá]pid|corto|breve|una l[ií]nea|whatsapp|banner|alerta|avis/gi,
    vision: /im[aá]gen|captura|\bfoto|se ve\b|visual|cuadros del video/gi
};
const tope1 = (n) => Math.max(0, Math.min(1, n));

/** { necesita: {habilidad: 0..1 (suma 1)}, principales: [...], carga: 1..4 } */
export function perfilDe(agente, labor, equipo = [], laborDe = () => "general") {
    const base = BASE[labor] || BASE.general, texto = [agente?.rol, agente?.rol, agente?.cuando, agente?.prompt].filter(Boolean).join(" \n ");
    const total = Object.values(base).reduce((a, b) => a + b, 0), necesita = {};
    const golpes = Object.fromEntries(Object.entries(SENALES).map(([h, rx]) => [h, Math.min(5, (texto.match(rx) || []).length)]));
    const suma = Object.values(golpes).reduce((a, b) => a + b, 0);
    const pesoTexto = suma ? (labor === "general" ? .7 : agente?.labor ? .25 : .4) * Math.min(1, suma / 4) : 0;
    for (const h of Object.keys(HABILIDADES)) necesita[h] = (1 - pesoTexto) * (base[h] || 0) / total + (suma ? pesoTexto * golpes[h] / suma : 0);
    const principales = Object.entries(necesita).filter(([, v]) => v >= .12).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([h]) => h);
    return { necesita, principales, carga: cargaDe(agente, labor, equipo, laborDe) };
}

/** Cuánto trabaja al día (1 poco … 4 mucho). Un jefe de área que revisa entregas de cada pieza trabaja más que uno que solo coordina. */
export function cargaDe(agente, labor, equipo = [], laborDe = () => "general") {
    if (labor === "jefe") {
        if (agente?.esJefe) return 3;
        const produce = equipo.some(x => x.id !== agente?.id && x.area && x.area === agente?.area && ["guionista", "disenador", "animador"].includes(laborDe(x)));
        return produce ? 3 : 1;
    }
    return { guionista: 4, animador: 4, desarrollador: 4, disenador: 3, revisor: 3, qa: 3, investigador: 2, seo: 2 }[labor] || 1;
}
const PEDIDOS_DIA = { 1: 6, 2: 15, 3: 30, 4: 45 };

const proveedor = (id) => String(id).split(":")[0];
const corto = (id) => String(id).slice(String(id).indexOf(":") + 1);
/** Cuota que gasta cada modelo: OpenRouter («:free») y Cloudflare comparten una sola entre todos sus modelos. */
export function bolsaDe(id) {
    const p = proveedor(id);
    return p === "openrouter" || p === "cloudflare" ? p : id;
}
export const NOMBRE_BOLSA = { openrouter: "OpenRouter", cloudflare: "Cloudflare" };

/** Miles de millones de parámetros del nombre: «120b» → 120; «26b-a4b» → total 26, activos 4 (los activos marcan la velocidad). */
function tamano(n) {
    const t = n.match(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)b(?![a-z])/), a = n.match(/-a(\d+(?:\.\d+)?)b(?![a-z])/);
    return { total: t ? +t[1] : 0, activos: a ? +a[1] : t ? +t[1] : 0 };
}
const FAMILIA = [   // [pista, español, código, razona si no se sabe el tamaño]
    [/gemini.*lite/, .9, .65, .62], [/gemini/, 1, .9, .9], [/gemma/, .85, .5, .55], [/mistral|ministral/, .9, .6, .6],
    [/llama|muse/, .8, .5, .6], [/qwen/, .75, .85, .65], [/gpt-oss/, .75, .85, .8], [/glm/, .65, .85, .75], [/deepseek/, .7, .9, .85],
    [/nemotron/, .6, .7, .7], [/ernie/, .4, .5, .5], [/intellect/, .55, .75, .7]
];
/** Qué sabe hacer un modelo, de 0 a 1 por habilidad. `info`: lo que informa el proveedor (contexto, vision, topeTokens). */
export function fichaModelo(m, info = {}) {
    const n = corto(m.id).toLowerCase(), t = tamano(n), fam = FAMILIA.find(([rx]) => rx.test(n));
    const contexto = info.contexto || m.contexto || (/gemini/.test(n) ? 1e6 : 0);
    const chico = t.total && t.total < 10;
    let razona = t.total ? (t.total >= 100 ? .95 : t.total >= 60 ? .75 : t.total >= 25 ? .62 : t.total >= 10 ? .45 : .15) : fam ? fam[3] : .5;
    if (/reason|think|\br1\b|gpt-oss|qwen3/.test(n)) razona += .08;
    const act = t.activos;
    let rapido = act ? (act <= 5 ? .95 : act <= 20 ? .85 : act <= 35 ? .7 : act <= 75 ? .5 : .35) : /flash|lite|lightning|fast|scout|mini/.test(n) ? .9 : .5;
    rapido += proveedor(m.id) === "groq" ? .2 : proveedor(m.id) === "openrouter" ? -.2 : 0;
    let largo = contexto >= 200000 ? 1 : contexto >= 100000 ? .7 : contexto >= 30000 ? .45 : contexto ? .2 : .4;
    if (info.topeTokens && info.topeTokens < 15000) largo = Math.min(largo, .15);   // el proveedor ya dijo que no acepta pedidos largos
    return {
        razona: tope1(razona), espanol: tope1((fam ? fam[1] : .5) * (chico ? .6 : 1)), codigo: tope1((/coder|devstral|codestral/.test(n) ? 1 : fam ? fam[2] : .45) * (chico ? .5 : 1)),
        largo, rapido: tope1(rapido), vision: info.vision ?? (/gemini|\bvl\b|-vl|vision|scout|omni/.test(n) ? 1 : 0)
    };
}

/** Por qué un modelo no se le da a nadie de fijo («» si sirve). */
export function motivoNoApto(m, info = {}) {
    const n = corto(m.id).toLowerCase(), t = tamano(n);
    if (info.existe === false) return "el proveedor ya no lo ofrece gratis";
    if (/toolcall|embed|guard|whisper|tts|rerank|moderation/.test(n)) return "es para otra tarea, no para escribir ni razonar";
    if (/^openrouter\/(free|auto)/.test(n)) return "es un sorteo entre modelos: queda de respaldo";
    if (t.total && t.total < 7) return "es muy pequeño para estas tareas";
    return "";
}

/** Qué tanto encaja (0..1) y si alcanza su cuota para lo que trabaja el agente. */
export function encaje(perfil, ficha) {
    return Object.entries(perfil.necesita).reduce((s, [h, peso]) => s + peso * ficha[h], 0);
}
function capacidad(m) {
    const lim = m.limiteDia > 0 ? m.limiteDia : 8;
    return proveedor(m.id) === "openrouter" ? Math.min(lim, 15) : proveedor(m.id) === "cloudflare" ? Math.min(lim, 25) : lim;   // cuota compartida: no cuenta entera
}

/** Asignación óptima (método húngaro): valores[i][j] = qué tan bueno es darle la columna j a la fila i. Devuelve la columna de cada fila (o -1). */
export function asignar(valores) {
    const n = valores.length, reales = valores[0]?.length || 0, m = Math.max(n, reales);
    if (!n || !reales) return valores.map(() => -1);
    const costo = (i, j) => (j < reales ? -valores[i][j] : 0);   // columnas de relleno = quedarse sin modelo
    const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0), p = Array(m + 1).fill(0), camino = Array(m + 1).fill(0);
    for (let i = 1; i <= n; i++) {
        p[0] = i; let j0 = 0;
        const min = Array(m + 1).fill(Infinity), visto = Array(m + 1).fill(false);
        do {
            visto[j0] = true;
            const i0 = p[j0]; let delta = Infinity, j1 = 0;
            for (let j = 1; j <= m; j++) if (!visto[j]) {
                const c = costo(i0 - 1, j - 1) - u[i0] - v[j];
                if (c < min[j]) { min[j] = c; camino[j] = j0; }
                if (min[j] < delta) { delta = min[j]; j1 = j; }
            }
            for (let j = 0; j <= m; j++) if (visto[j]) { u[p[j]] += delta; v[j] -= delta; } else min[j] -= delta;
            j0 = j1;
        } while (p[j0]);
        do { const j1 = camino[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const out = Array(n).fill(-1);
    for (let j = 1; j <= reales; j++) if (p[j]) out[p[j] - 1] = j - 1;
    return out;
}

/**
 * Reparte el catálogo entre todo el equipo. Cada modelo queda con UN dueño: primero el principal de cada agente y, con los que
 * sobran, un respaldo propio (de otra cuota) empezando por quienes más trabajan.
 * estado: { conClave: [proveedores], info: {id: {existe, contexto, vision, topeTokens}}, aciertos: {agenteId: {modeloId: 0..1}} }
 */
export function repartir(catalogo, agentes, { laborDe, esGratis = () => true, estado = {} } = {}) {
    const info = estado.info || {}, conClave = estado.conClave || [], fuera = [];
    const vistos = new Set(), sirven = [];
    for (const m of catalogo || []) {
        if (!m?.id || vistos.has(m.id)) continue;
        vistos.add(m.id);
        const sinUso = !esGratis(m.id) ? "es de pago: no se reparte solo" : conClave.length && !conClave.includes(proveedor(m.id)) ? "falta la clave del proveedor" : motivoNoApto(m, info[m.id]);
        // «~marca/modelo-latest» apunta al mismo modelo que su versión con número: no cuenta como otro.
        const alias = corto(m.id).match(/^~?([\w-]+)\/([a-z]+)-latest/i);
        const doble = alias && (catalogo || []).some(x => x.id !== m.id && corto(x.id).toLowerCase().startsWith(`${alias[1]}/${alias[2]}-`.toLowerCase()) && !/latest/.test(x.id));
        if (sinUso || doble) fuera.push({ m, motivo: sinUso || "es el mismo modelo que otro del catálogo" });
        else sirven.push({ m, ficha: fichaModelo(m, info[m.id]), cap: capacidad(m), fragil: /ca[ií]do|inestable|tope \d+/i.test(m.nombre || "") });
    }
    const filas = (agentes || []).filter(a => a?.id && a.activo !== false).map(a => ({ a, labor: laborDe(a) }))
        .map(x => ({ ...x, perfil: perfilDe(x.a, x.labor, agentes, laborDe), modelos: [] }));
    const valor = (f, x) => {
        const cubre = Math.min(1, x.cap / PEDIDOS_DIA[f.perfil.carga]), ac = estado.aciertos?.[f.a.id]?.[x.m.id];
        const noCabe = info[x.m.id]?.topeTokens && info[x.m.id].topeTokens < 15000 && f.perfil.necesita.largo >= .15 ? .3 : 0;   // Juan manda archivos enteros
        const nota = .66 * encaje(f.perfil, x.ficha) + .34 * cubre + (ac != null ? (ac - .5) * .25 : 0) - (x.fragil ? .2 : 0) - noCabe;
        return Math.max(.01, nota) * (1 + .2 * f.perfil.carga);      // si un modelo le sirve a dos, se lo queda quien más trabaja
    };
    let libres = [...sirven];
    const ronda = (quienes, extra) => {
        if (!quienes.length || !libres.length) return;
        const cols = asignar(quienes.map(f => libres.map(x => valor(f, x) + extra(f, x))));
        const dados = new Set();
        quienes.forEach((f, i) => { const x = libres[cols[i]]; if (x) { f.modelos.push(x.m.id); dados.add(x); } });
        libres = libres.filter(x => !dados.has(x));
    };
    // Si hay más agentes que modelos, primero escogen los que más trabajan.
    const porCarga = [...filas].sort((a, b) => b.perfil.carga - a.perfil.carga);
    ronda(porCarga.slice(0, libres.length), () => 0);
    const RESERVA = Math.min(3, Math.floor(libres.length / 3));      // algunos sin dueño: sirven para cualquiera que se quede sin cupo
    ronda(porCarga.filter(f => f.modelos.length).slice(0, Math.max(0, libres.length - RESERVA)), (f, x) => (bolsaDe(f.modelos[0]) === bolsaDe(x.m.id) ? -.35 : 0));
    const total = (x) => encaje({ necesita: { razona: .4, espanol: .4, rapido: .2 } }, x.ficha) + Math.min(1, x.cap / 40) * .5;
    const bolsas = {};
    for (const f of filas) if (f.modelos[0]) (bolsas[bolsaDe(f.modelos[0])] ||= []).push(f.a.nombre);
    return {
        agentes: filas.map(({ a, labor, perfil, modelos }) => {
            const x = sirven.find(s => s.m.id === modelos[0]);
            return { a, labor, perfil, modelos, encaje: x ? Math.round(encaje(perfil, x.ficha) * 100) : 0, corta: !!x && x.cap < PEDIDOS_DIA[perfil.carga] };
        }),
        reserva: libres.sort((a, b) => total(b) - total(a)).map(x => x.m.id),
        fuera,
        compartidas: Object.entries(bolsas).filter(([b, l]) => NOMBRE_BOLSA[b] && l.length > 1).map(([b, quienes]) => ({ bolsa: b, quienes }))
    };
}

/** Lo que se guarda en Oficina/config.reparto y usa el enrutador (cuotas.js → ordenarConReparto): quién es dueño de cada modelo. */
export function repartoDe(agentes, reserva = []) {
    const duenos = [], vistos = new Set();
    const vuelta = (n) => { for (const a of agentes || []) { const id = a?.activo !== false && a?.modelos?.[n]; if (id && !vistos.has(id)) { vistos.add(id); duenos.push({ modelo: id, agente: a.id }); } } };
    for (let n = 0; n < 8; n++) vuelta(n);      // el principal de cada uno manda sobre el respaldo de otro
    return { activo: true, duenos, reserva: (reserva || []).filter(id => !vistos.has(id)), fecha: new Date().toISOString() };
}
