/**
 * JDT TECHNOLOGICS — Qué puede tocar el área de IT en la página (solo SEO) y cómo se revisa.
 *
 * Lo usan tres guardas con las mismas reglas:
 *   1) el worker, antes de crear la rama oficina/seo-<id> (desarrollo.js);
 *   2) GitHub Actions (.github/workflows/oficina-seo.yml), que corre este archivo tal como está en main;
 *   3) el worker otra vez, justo antes del merge a main, sobre la lista real de archivos cambiados.
 *
 * Nada aquí toca la red ni el disco: son funciones puras.
 */

export const REPO_WEB = "Douglis2005-dev/JDTTechnologies";

// Archivos de SEO que ya existen (con lo que hace cada uno para el agente).
export const ARCHIVOS_WEB = {
    "JDTTechnologies/Views/Shared/_Layout.cshtml": "Plantilla pública: <head> con title, meta description, canonical, Open Graph, Twitter y datos estructurados (JSON-LD); menú y pie de página.",
    "JDTTechnologies/Views/Home/Index.cshtml": "Página de inicio: textos, encabezados (h1/h2), secciones de servicios, preguntas frecuentes y textos alternativos de imágenes.",
    "JDTTechnologies/wwwroot/robots.txt": "Reglas para buscadores y dirección del sitemap.",
    "JDTTechnologies/wwwroot/sitemap.xml": "Mapa del sitio: todas las URL públicas con su fecha de modificación.",
    "JDTTechnologies/wwwroot/desarrollo-de-software-a-medida/index.html": "Página de aterrizaje del servicio Software a medida.",
    "JDTTechnologies/wwwroot/desarrollo-web/index.html": "Página de aterrizaje del servicio Desarrollo web.",
    "JDTTechnologies/wwwroot/desarrollo-de-apps-moviles/index.html": "Página de aterrizaje del servicio Apps móviles.",
    "JDTTechnologies/wwwroot/automatizacion-de-procesos/index.html": "Página de aterrizaje del servicio Automatización de procesos."
};

// Además puede CREAR páginas de aterrizaje nuevas: wwwroot/<slug>/index.html (fuera de las carpetas del sitio).
const CARPETAS_RESERVADAS = new Set(["css", "js", "lib", "images", "img", "admin", "api", "fonts", "publicado"]);
const RE_ATERRIZAJE = /^JDTTechnologies\/wwwroot\/([a-z0-9]+(?:-[a-z0-9]+){0,7})\/index\.html$/;

export function esAterrizajeNueva(ruta) {
    const m = RE_ATERRIZAJE.exec(String(ruta || ""));
    return !!m && !CARPETAS_RESERVADAS.has(m[1]);
}

export function archivoSeoPermitido(ruta) {
    return Object.hasOwn(ARCHIVOS_WEB, ruta) || esAterrizajeNueva(ruta);
}

// Lo que una línea agregada (o quitada) NO puede tener: eso ya no es SEO.
const PROHIBIDO = [
    // JSON-LD o los scripts propios del sitio (/js/… o /lib/…, que IT no puede crear ni cambiar); nada en línea ni de otros dominios.
    [/<script(?![^>]*type\s*=\s*["']application\/ld\+json["'])(?![^>]*\ssrc\s*=\s*["'](?:~)?\/(?:js|lib)\/[\w./-]+\.js["'][^>]*>\s*<\/script>)/i, "scripts (solo JSON-LD o los scripts propios del sitio en /js/)"],
    [/<\/?(iframe|form|object|embed|input|textarea|select|base)\b/i, "formularios, iframes o campos"],
    [/\son[a-z]+\s*=/i, "atributos de eventos (onclick, onload…)"],
    [/javascript\s*:/i, "enlaces javascript:"],
    [/http-equiv\s*=\s*["']?refresh/i, "redirecciones con meta refresh"],
    [/(?:^|[^\w@"'])@(?!@)(?:[A-Za-z({])/, "código Razor (@…); en las vistas escribe @@ para un @ literal"]
];
// Quitar estas cosas rompería la página o el formulario: tampoco es SEO.
const NO_QUITAR = [
    [/<script\b(?![^>]*application\/ld\+json)/i, "un script de la página"],
    [/<link\b[^>]*rel\s*=\s*["']stylesheet/i, "una hoja de estilos"],
    [/@RenderBody|@RenderSection|RenderSectionAsync/, "la estructura de la plantilla"],
    [/<form\b|<\/form>|<input\b|<button\b/i, "el formulario o sus botones"],
    [/\bid\s*=\s*["'][^"']+["']/i, "un id que usan los scripts o el formulario"]
];
export const MAX_LINEAS_SEO = 600;

/** Problemas de contenido de un cambio en un archivo (líneas que agrega y que quita). */
export function revisarLineasSeo(ruta, agregadas = [], quitadas = []) {
    const problemas = [];
    if (!archivoSeoPermitido(ruta)) return [`${ruta}: fuera de lo que puede tocar el área de IT (solo SEO).`];
    const esTexto = /\.(txt|xml)$/.test(ruta);
    for (const l of agregadas) {
        if (esTexto) continue;
        for (const [re, que] of PROHIBIDO) {
            if (re === PROHIBIDO[PROHIBIDO.length - 1][0] && !ruta.endsWith(".cshtml")) continue;   // el @ solo importa en las vistas Razor
            if (re.test(l)) { problemas.push(`${ruta}: no se pueden agregar ${que}: «${l.trim().slice(0, 90)}»`); break; }
        }
    }
    for (const l of quitadas) {
        if (esTexto) continue;
        for (const [re, que] of NO_QUITAR) {
            // Un id puede moverse de línea: solo es problema si ese id desaparece del todo.
            if (re.test(l) && !(que.startsWith("un id") && agregadas.some(a => a.includes(l.match(re)[0])))) {
                problemas.push(`${ruta}: no se puede quitar ${que}: «${l.trim().slice(0, 90)}»`); break;
            }
        }
    }
    if (agregadas.length + quitadas.length > MAX_LINEAS_SEO) problemas.push(`${ruta}: el cambio es demasiado grande (${agregadas.length + quitadas.length} líneas; máx. ${MAX_LINEAS_SEO}).`);
    return problemas;
}

/** Líneas agregadas y quitadas entre dos versiones (multiconjunto: suficiente para las guardas). */
export function diferencias(antes = "", despues = "") {
    // Index.cshtml empieza con BOM (U+FEFF). El worker lee los archivos sin él (fetch lo quita), así que el commit lo perdía y
    // la primera línea «@{» parecía «agregada» y se rechazaba como código Razor: era el error que Sara veía siempre.
    antes = String(antes).replace(/^\uFEFF/, "");
    despues = String(despues).replace(/^\uFEFF/, "");
    const cuenta = new Map();
    for (const l of String(antes).split("\n")) cuenta.set(l, (cuenta.get(l) || 0) + 1);
    const agregadas = [];
    for (const l of String(despues).split("\n")) {
        const n = cuenta.get(l) || 0;
        if (n > 0) cuenta.set(l, n - 1); else agregadas.push(l);
    }
    const quitadas = [];
    for (const [l, n] of cuenta) for (let i = 0; i < n; i++) quitadas.push(l);
    return { agregadas: agregadas.filter(l => l.trim()), quitadas: quitadas.filter(l => l.trim()) };
}

/** Lo que pide Google en cada página pública. Errores bloquean; avisos solo se informan. */
export function auditarHtml(html, ruta) {
    const errores = [], avisos = [];
    const texto = (re) => (html.match(re)?.[1] || "").replace(/\s+/g, " ").trim();
    const titulo = texto(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!titulo) errores.push(`${ruta}: no tiene <title>.`);
    else if (titulo.length < 15 || titulo.length > 70) avisos.push(`${ruta}: el <title> tiene ${titulo.length} caracteres (ideal 30-65).`);
    const desc = texto(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) || texto(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i);
    if (!desc) errores.push(`${ruta}: no tiene meta description.`);
    else if (desc.length < 50 || desc.length > 170) avisos.push(`${ruta}: la meta description tiene ${desc.length} caracteres (ideal 120-160).`);
    const h1 = (html.match(/<h1\b/gi) || []).length;
    if (h1 === 0) errores.push(`${ruta}: no tiene <h1>.`);
    else if (h1 > 1) avisos.push(`${ruta}: tiene ${h1} <h1>; lo ideal es uno.`);
    if (!/<link[^>]+rel=["']canonical["']/i.test(html)) avisos.push(`${ruta}: no tiene <link rel="canonical">.`);
    if (!/<html[^>]+lang=/i.test(html)) avisos.push(`${ruta}: a <html> le falta lang="es".`);
    if (!/<meta[^>]+name=["']viewport["']/i.test(html)) errores.push(`${ruta}: no tiene meta viewport (móvil).`);
    if (/<meta[^>]+name=["']robots["'][^>]*noindex/i.test(html)) errores.push(`${ruta}: está marcada noindex; Google no la mostraría.`);
    const sinAlt = (html.match(/<img\b(?![^>]*\balt=)[^>]*>/gi) || []).length;
    if (sinAlt) avisos.push(`${ruta}: ${sinAlt} imagen(es) sin texto alternativo (alt).`);
    for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
        try {
            const j = JSON.parse(m[1]);
            const items = Array.isArray(j) ? j : (j["@graph"] || [j]);
            if (!j["@context"] && !items.every(x => x["@context"])) avisos.push(`${ruta}: un bloque JSON-LD no tiene "@context" (Google lo ignora; en las vistas .cshtml se escribe "@@context").`);
            if (items.some(x => !x["@type"])) avisos.push(`${ruta}: un bloque JSON-LD no tiene "@type" (en las vistas .cshtml se escribe "@@type").`);
        } catch { errores.push(`${ruta}: un bloque JSON-LD no es JSON válido.`); }
    }
    return { errores, avisos, titulo, descripcion: desc };
}

/** El sitemap debe ser XML con URL absolutas del sitio. */
export function auditarSitemap(xml, dominio = "https://jdt.technologicsjdt.workers.dev") {
    const errores = [];
    if (!/^\s*<\?xml/.test(xml) || !/<urlset[\s>]/.test(xml) || !/<\/urlset>\s*$/.test(xml)) errores.push("sitemap.xml: no es un <urlset> válido.");
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
    if (!locs.length) errores.push("sitemap.xml: no tiene ninguna <loc>.");
    for (const l of locs) if (!l.startsWith(dominio + "/")) errores.push(`sitemap.xml: ${l} no es del sitio.`);
    if ((xml.match(/<url>/g) || []).length !== (xml.match(/<\/url>/g) || []).length) errores.push("sitemap.xml: etiquetas <url> desbalanceadas.");
    return { errores, locs };
}
