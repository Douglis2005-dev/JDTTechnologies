/**
 * Reglas fijas de la pieza que NO dependen de lo que opine un modelo: largo de la voz, marcas de terceros y cierre.
 *
 * Antes el brief copiaba el nombre del producto de la noticia y pedía otro cierre; los jefes y el revisor lo exigían y
 * GitHub lo rechazaba. También contaban a ojo los caracteres y devolvían voces que estaban bien. Aquí se mide con
 * código, se les da el dato medido y se descartan los pedidos que contradicen la medida o las reglas.
 */
export const VOZ_MIN = 220, VOZ_MAX = 340;   // mismo rango que oficina_render.revisar_propuesta
export const CIERRE = "Hablemos de tu proyecto";

/** Mismas marcas que sincronia.MARCAS (jdt-contenido), que es quien rechaza la voz. */
export const MARCAS = ["github", "google", "microsoft", "openai", "chatgpt", "gemini", "claude", "anthropic", "meta", "facebook",
    "instagram", "tiktok", "apple", "iphone", "amazon", "aws", "nvidia", "hugging", "youtube", "linkedin", "x.com",
    "twitter", "tesla", "samsung", "netflix", "spotify", "shopify", "notion", "slack", "zoom", "canva", "figma"];

export const REGLAS_FIJAS = `REGLAS FIJAS (mandan sobre el tema, el brief, las notas y las lecciones):
- El cierre y el CTA son SIEMPRE «${CIERRE}». No pidas ni escribas otro.
- No nombres productos ni marcas de terceros (Claude, ChatGPT, Gemini, Google, Microsoft...), aunque la noticia trate de ellos: di «la inteligencia artificial», «un asistente» o «una herramienta». Solo se permiten Excel, correo y WhatsApp.`;

const escenasDe = (guion) => { const e = (guion?.guion || guion)?.escenas; return Array.isArray(e) ? e : []; };
const vozDe = (guion) => escenasDe(guion).map(e => String(e?.voz ?? "")).join(" ");

/** Largo de la locución igual que el validador de Python: todas las voces unidas con espacio. */
export const largoVoz = (guion) => vozDe(guion).replace(/\s+/g, " ").length;
export const vozEnRango = (guion) => { const n = largoVoz(guion); return n >= VOZ_MIN && n <= VOZ_MAX; };

/** Pedido exacto para la guionista cuando la voz se sale del rango (con el conteo por escena). */
export function pedidoVoz(guion) {
    const largo = largoVoz(guion), sobra = largo > VOZ_MAX;
    const por = escenasDe(guion).map((e, i) => `${i + 1}: ${String(e?.voz ?? "").length}`).join(", ");
    return `voz: la locución completa tiene ${largo} caracteres; debe tener entre ${VOZ_MIN} y ${VOZ_MAX}. `
        + `${sobra ? "Quita" : "Agrega"} unos ${sobra ? largo - 300 : 260 - largo} caracteres para quedar cerca de ${sobra ? 300 : 260} (caracteres por escena: ${por}). Cambia solo los textos de "voz".`;
}

/** Marcas prohibidas que dice la voz (mismo criterio que oficina_render.revisar_propuesta). */
export function marcasEnVoz(guion) {
    const voz = vozDe(guion).toLowerCase();
    const palabras = new Set(voz.split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}_]/gu, "")));
    return MARCAS.filter(m => palabras.has(m.replace(/[^\p{L}\p{N}_]/gu, "")) || (m.includes(".") && voz.includes(m)));
}

// Solo nombres inequívocos: «meta», «zoom» o «apple» son también palabras o indicaciones normales («haz zoom», «la meta del negocio»).
const IA = String.raw`(?:(?:Anthropic|OpenAI|Google)\s+)?(?:Claude|ChatGPT|GPT|Gemini|Copilot)(?:[\s-]+(?:Opus|Sonnet|Haiku|Fable|Mythos|Pro|Flash|Lite|Ultra|Code|Plus|Turbo|v?\d+(?:\.\d+)*[a-z]?)(?![\p{L}\p{N}]))*`;
const RE_IA = new RegExp(String.raw`(?<![\p{L}\p{N}#@/._-])${IA}(?![\p{L}\p{N}])`, "giu");
const RE_CASAS = /(?<![\p{L}\p{N}#@/._-])(?:Anthropic|OpenAI)(?![\p{L}\p{N}])/giu;

/** Quita de un texto los nombres de productos de IA (con su versión) y deja una forma genérica. */
export function sinMarcas(texto) {
    if (typeof texto !== "string") return texto;
    return texto.replace(RE_IA, "la inteligencia artificial").replace(RE_CASAS, "una empresa de inteligencia artificial")
        .replace(/\b(la inteligencia artificial)(?:\s*(?:,|y|o)\s*la inteligencia artificial)+/g, "$1")
        .replace(/^(\W*)la inteligencia/u, "$1La inteligencia");
}

const normal = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const CITA = /[«“"'‘]([^«»“”"'‘’]{3,60})[»”"'’]/g;
const RE_CTA = /\bcta\b|llamad[oa] a la accion|\bboton\b|texto (?:del )?cierre|cierre final/;
const RE_VOZ = /\bvoz\b|\bvoces\b|locucion/;
/** ¿El texto pide un cierre distinto al fijo? («Cambia el CTA a "Descubre cómo →"»). Pedir el cierre fijo es válido. */
export function pideOtroCierre(texto) {
    const n = normal(texto);
    if (!RE_CTA.test(n) || n.includes(normal(CIERRE))) return false;
    if (/descubre como/.test(n)) return true;
    // Una frase citada junto a «coincida con», «cambiar a», «debe decir»... es el texto que exige.
    return /coincid|cambi|correg|debe (?:ser|decir)|usar|exact/.test(n) && [...String(texto).matchAll(CITA)].some(m => normal(m[1]) !== "cta" && /\s/.test(m[1].trim()));
}
/** ¿Pide nombrar una marca? Pedir que se QUITE es válido y se respeta. */
export function pideMarca(texto) {
    const s = String(texto || ""), n = normal(s);
    if (sinMarcas(s) === s) return false;
    if (/\b(?:quit|elimin|reemplaz|evit|borr|retir|sustitu)\w*|\bsin (?:nombrar|mencionar)|\bno (?:nombr|mencion)\w*/.test(n)) return false;
    return /\b(?:mencion|inclu|nombr|referenc|cit|agreg|anad)\w*/.test(n);
}
/** ¿Habla del largo de la locución? («Ampliar la voz a 220 caracteres»). */
export function hablaDelLargoDeVoz(texto) {
    const n = normal(texto);
    if (!RE_VOZ.test(n)) return false;
    return /caracteres|\b220\b|\b340\b/.test(n) || /(?:longitud|largo|duracion) (?:total )?(?:de|en) (?:la |las )?(?:voz|voces|locucion)/.test(n)
        || /\b(?:ampli|aument|extend|acort|reduc|alarg)\w* (?:la |las )?(?:longitud |duracion )?(?:total )?(?:de )?(?:la |las )?(?:voz|voces|locucion)/.test(n);
}

/**
 * Deja solo los pedidos que se pueden cumplir. `que`: "guion" | "banner".
 *  - largo de voz: si la medida está en rango el pedido es falso y se descarta; si no, se cambia por el pedido exacto (una vez).
 *  - otro cierre o nombrar una marca: se descarta.
 *  - si solo cita la marca de paso, se deja el pedido con la forma genérica.
 */
export function filtrarPedidos(lista, guion, que = "guion") {
    const validas = [], descartadas = [];
    let voz = false;
    for (const x of Array.isArray(lista) ? lista : []) {
        const s = String(x ?? "").trim();
        if (!s) continue;
        if (que === "guion" && hablaDelLargoDeVoz(s)) {
            if (vozEnRango(guion)) descartadas.push(`«${s.slice(0, 120)}» (la voz mide ${largoVoz(guion)}, está en rango)`);
            else if (!voz) { voz = true; validas.push(pedidoVoz(guion)); }
            continue;
        }
        if (pideOtroCierre(s)) { descartadas.push(`«${s.slice(0, 120)}» (el cierre es fijo)`); continue; }
        if (pideMarca(s)) { descartadas.push(`«${s.slice(0, 120)}» (no se nombran marcas)`); continue; }
        validas.push(/\b(?:quit|elimin|reemplaz|evit)/.test(normal(s)) ? s : sinMarcas(s));
    }
    return { validas, descartadas };
}

/** Lo que midió el sistema, para que nadie lo cuente a ojo. */
export function datosMedidos(guion) {
    if (!escenasDe(guion).length) return "";
    const n = largoVoz(guion), marcas = marcasEnVoz(guion);
    return `DATOS MEDIDOS POR EL SISTEMA (son exactos: no los vuelvas a contar ni los contradigas):
- La voz completa mide ${n} caracteres: ${vozEnRango(guion) ? `CUMPLE el rango de ${VOZ_MIN} a ${VOZ_MAX}. No pidas alargarla ni acortarla` : `NO cumple el rango de ${VOZ_MIN} a ${VOZ_MAX}`}.
- Marcas de terceros en la voz: ${marcas.length ? marcas.join(", ") + " (hay que quitarlas)" : "ninguna, cumple"}.`;
}

/** Limpia el plan del jefe: sin nombres de productos en los temas ni en los briefs, y con el cierre correcto. */
export function planCoherente(plan) {
    const p = { ...(plan || {}) };
    for (const k of ["tema", "banner_tema"]) if (p[k] && typeof p[k] === "object") p[k] = { ...p[k], titulo: sinMarcas(p[k].titulo) };
    for (const k of ["brief_guion", "brief_banner"]) if (typeof p[k] === "string") {
        // Se quita solo la frase que pide otro cierre; el resto del brief queda igual.
        p[k] = sinMarcas(p[k].split(/(?<=[.;\n])\s+/).filter(f => !pideOtroCierre(f)).join(" ").trim());
    }
    return p;
}
