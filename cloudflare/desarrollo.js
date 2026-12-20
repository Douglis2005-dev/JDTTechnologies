/**
 * JDT TECHNOLOGICS — Agente desarrollador de la Oficina (soporte a los scripts de jdt-contenido).
 *
 * Cuándo trabaja:
 *   - rechazo:    el dueño rechaza una propuesta; el jefe analiza el motivo y le pasa solo la parte de los scripts.
 *   - error:      la vista previa se cae por un fallo de los scripts después de los reintentos.
 *   - tendencias: una vez por semana revisa si a los estilos les falta una plantilla de moda.
 *   - chat:       el dueño le pide algo en el chat del desarrollador (queda como tarea del equipo).
 *
 * Flujo (una etapa por turno de cron, solo cuando la producción de contenido está quieta):
 *   analizar  -> decide si hace falta tocar código y qué archivos (máx. 3) de la lista permitida.
 *   proponer  -> lee esos archivos de main y devuelve cambios {archivo, buscar, reemplazar}; el worker
 *                comprueba que cada "buscar" aparezca exactamente una vez antes de mandarlo a GitHub.
 *   GitHub    -> oficina-cambio-probar: rama oficina/cambio-<id> desde Claude-testing (con main traído),
 *                aplica los cambios y corre las pruebas. Si fallan, el desarrollador corrige (máx. 3 vueltas).
 *   Dueño     -> aprueba: oficina-cambio-aplicar lo pasa a Claude-testing, main y SandBox (nunca a
 *                ChatGPT-testing). Rechaza: se borra la rama y el motivo queda como lección.
 *
 * Firestore: los cambios viven en Propuestas/{id} con clase "cambio" y estados "cambio_*" (así usan las
 * mismas reglas de lectura que la bandeja). Oficina/desarrollo guarda el turno en curso.
 */
import { normalizarInforme, tieneGraves } from "./informe.mjs";
import { chatConCadena, unirSistema } from "./oficina.js";
import { registrarLeccion, memoria, lineaDeError, anotar, cadenaOrdenada, puestoDe } from "./desempeno.js";
import { firestore } from "./firestore.js";
import { leerJSON, cadena, limiteDe, despacharPropuesta, instruccionesArea, reintentarPrevias, liderDe, reglaJefes } from "./produccion.js";
import { avisar } from "./avisos.js";
import { esErrorDeCuota } from "./cuotas.js";
import { repoPorId, rutaPermitida, REPO_VALIDO, RAMA_VALIDA } from "./repos.mjs";
import { REPO_WEB, ARCHIVOS_WEB, archivoSeoPermitido, esAterrizajeNueva, revisarLineasSeo, diferencias } from "./seo-reglas.mjs";

const REPO = "Douglis2005-dev/jdt-contenido";
const RAW = `https://raw.githubusercontent.com/${REPO}/main/`;
const TECHO_VUELTAS_DEV = 40;   // por defecto el desarrollador corrige hasta que QA y GitHub aprueben; el techo solo evita un bucle infinito
/** Vueltas de corrección permitidas (Oficina/config.desarrollo.maxVueltas, se cambia desde la página). Sin configurar o 0 = sin límite: sigue hasta que QA y las pruebas aprueben; el techo solo evita un bucle infinito. */
export function reglaVueltasDev(config) {
    const v = config?.desarrollo?.maxVueltas;
    if (v === undefined || v === null || v === "") return TECHO_VUELTAS_DEV;
    const n = Math.floor(Number(v));
    return n === 0 ? 40 : Number.isFinite(n) && n >= 1 && n <= 40 ? n : TECHO_VUELTAS_DEV;
}
const maxVueltasDe = async (fs) => reglaVueltasDev(await fs.get("Oficina/config").catch(() => null));          // propuestas de código que fallan (validación local o pruebas) antes de rendirse
const MIN_PASO = 10;            // una etapa colgada más de esto se retoma
const MAX_TOMAS_DEV = 3;
const MAX_LLAMADAS_TURNO = 5;   // intentos de modelo por etapa: el turno lee 12 scripts y el worker tiene ~50 peticiones por ejecución        // veces que una etapa se puede tomar sin terminar (el worker se cortó) antes de darla por fallida
const LIMITE_ETAPA_MS = 8 * 60000;
const MAX_CODIGO = 180000;      // caracteres de código que se le pasan al modelo (unos 50k tokens)
const MIN_COLGADO_GITHUB = 45;

// Lo único que el desarrollador puede tocar. Nada de flujos de GitHub, secretos ni datos.
export const ARCHIVOS = {
    "render_video.py": "Motor del Reel: tipos de escena, look, transiciones, cámara, fx y la validación del guion (validar, revisar_repeticion).",
    "render_banner_html.py": "Banner principal: una plantilla HTML/CSS por estilo (FUNCIONES, COLOR_ICONO) y su validación.",
    "render_banner.py": "Banner de respaldo dibujado con Pillow (se usa si falla el HTML).",
    "estilos.py": "Catálogo de estilos de moda para video y banner, la rotación y las notas de tendencia.",
    "iconos.py": "Iconos dibujados en código (ICONOS, NOMBRES).",
    "caption.py": "Reglas y validación de los captions de Instagram.",
    "sincronia.py": "Sincronía voz-texto y marcas de terceros prohibidas.",
    "oficina_render.py": "Validación (revisar_propuesta) y render de las propuestas de la oficina; aquí se pide la voz a ElevenLabs.",
    "voz_local.py": "Voz en off LOCAL cuando no hay ElevenLabs: Chatterbox (clona la voz del dueño con recursos/voz/referencia.wav) y Piper de respaldo; frecuencia de muestreo, velocidad, pausas y normalización del MP3.",
    "calidad.py": "Controles de calidad del video final.",
    "mezcla.py": "Mezcla de tipos de contenido (útil / detrás de cámaras / venta).",
    "musica.py": "Música de fondo del Reel."
};
// Si el cambio toca alguno de estos, GitHub además renderiza una MUESTRA (voz, Reel y banner) con el código nuevo.
export const ARCHIVOS_MUESTRA = new Set(["render_video.py", "render_banner_html.py", "render_banner.py", "estilos.py", "iconos.py", "sincronia.py", "oficina_render.py", "voz_local.py", "musica.py"]);
const CAMPOS_MUESTRA = ["id", "slug", "tipo", "tema", "guion", "caption", "banner", "banner_tema", "caption_banner", "nota"];
const RUTA_MEDIO = /^(videos|banners)\/[\w.-]+$/;
const permitido = (a) => Object.hasOwn(ARCHIVOS, a) || /^tests\/test_[a-z0-9_]+\.py$/.test(a);

const SIS_SEO = `Eres el especialista SEO del área de IT de JDT TECHNOLOGICS (software a medida, web, apps móviles y automatizaciones en Bogotá). Tu único trabajo es que la página https://jdt.technologicsjdt.workers.dev aparezca lo más arriba posible en Google para lo que buscan los clientes de JDT.
Reglas:
- Solo puedes tocar estos archivos: ${Object.keys(ARCHIVOS_WEB).join(", ")}; y crear páginas de aterrizaje nuevas JDTTechnologies/wwwroot/<slug>/index.html (copiando la estructura de una existente y agregándola al sitemap).
- Solo cambios de SEO: title, meta description, encabezados, textos, enlaces internos, texto alternativo, canonical, Open Graph, datos estructurados JSON-LD, sitemap y robots. Nada de diseño, scripts, formularios, el admin ni la oficina: si te piden eso, no es tu área.
- No agregues scripts (salvo JSON-LD), formularios, iframes ni atributos on…; en las vistas .cshtml escribe @@ para un @ literal (por ejemplo "@@context" en JSON-LD).
- No inventes cifras, clientes, premios ni reseñas. No prometas posiciones en Google.
- Todo cambio se prueba en una rama (GitHub arma la página y la audita) y el dueño lo aprueba antes de llegar a main: explica en el resumen qué mejora y por qué, en español sencillo.
- Títulos de 30 a 65 caracteres y meta descriptions de 120 a 160; un solo h1 por página; ningún title ni description repetido entre páginas. Lo que cambies en title/description cámbialo igual en og:… y twitter:…
- Cómo editar: cada "buscar" es un trozo CORTO (2 a 6 líneas) copiado letra por letra del archivo que ves abajo, que aparezca una sola vez. No resumas ni reescribas el "buscar"; si necesitas cambiar varias zonas, haz varios cambios pequeños.
Respondes SOLO JSON.`;

const SIS_DEV = `Eres el desarrollador de la oficina de JDT TECHNOLOGICS y das soporte a los scripts de Python del repositorio jdt-contenido, que generan los Reels (render_video.py) y los banners (render_banner_html.py) de Instagram.
Reglas:
- Solo puedes tocar estos archivos: ${Object.keys(ARCHIVOS).join(", ")}, y pruebas nuevas o existentes en tests/test_*.py.
- Cambios mínimos y seguros: no reescribas archivos enteros, no cambies firmas que otros scripts usan, no agregues dependencias nuevas, no hagas llamadas de red ni leas variables de entorno.
- Si agregas una plantilla o un tipo nuevo, regístralo donde el script lo busca (diccionarios, listas de validación) y agrega una prueba en tests/.
- Todo cambio se prueba en una rama y el dueño lo aprueba antes de llegar a main: explica en el resumen qué cambia y por qué, en español sencillo.
- Haz SOLO lo que pide el pedido. Nada de «mejoras» extra, nuevos valores por defecto ni reglas que nadie pidió. Si el pedido es explorar o comparar opciones, no lo conviertas en restricciones del código.
- Nunca hagas que un script se detenga (raise, SystemExit, assert) por un dato que hoy funciona. Si un valor puede venir fuera de rango, ajústalo al límite más cercano y sigue.
- Las pruebas existentes protegen lo que ya funciona: no las borres, no las debilites y no cambies lo que esperan para que tu cambio pase. Si una prueba falla, lo más probable es que el error sea tu cambio.
- Antes de responder, pregúntate: ¿un video o banner que hoy sale bien seguiría saliendo igual o mejor? Si la respuesta es no, el cambio está mal.
- Si el dueño pide cambiar un valor (p. ej. noise_scale 0.4), la prueba que esperaba el valor viejo se actualiza al nuevo: eso es lo pedido, no debilitar la prueba.
- Las pruebas que escribas comprueban el COMPORTAMIENTO (qué devuelve una función con una entrada real, p. ej. normalizar("IA") o configuracion(...)), nunca la forma interna (el texto de una regex, el orden de una lista, nombres privados): esas pruebas fallan aunque el cambio esté bien.
- Cómo editar: cada "buscar" es un trozo CORTO (2 a 6 líneas) copiado letra por letra del archivo que ves abajo, que aparezca una sola vez. No resumas ni reescribas el "buscar"; si necesitas cambiar varias zonas, haz varios cambios pequeños.
Respondes SOLO JSON.`;

/* ---------- Dos destinos con el mismo flujo: los scripts (área de Contenido / Andrés) y la página (área de IT / SEO) ---------- */
const RAW_WEB = (ref) => `https://raw.githubusercontent.com/${REPO_WEB}/${ref}/`;
const esDev = (a) => a.id === "desarrollador" || /desarroll/i.test(a.rol || "");
const esSeo = (a) => a.id !== "posicionamiento" && (a.id === "seo" || /\bseo\b/i.test(a.rol || ""));
const DESTINOS = {
    contenido: { id: "contenido", nombre: "jdt-contenido", archivos: ARCHIVOS, permitido, nuevo: (a) => /^tests\/test_[a-z0-9_]+\.py$/.test(a), sis: SIS_DEV, leccion: "codigo", agente: esDev,
        sinAgente: "No hay un agente desarrollador activo (crea uno con el rol «Desarrollador de software»).",
        crear: "Para crear un archivo de prueba nuevo usa \"buscar\": \"\" y pon el archivo completo en \"reemplazar\" (solo en tests/test_*.py). Respeta la indentación exacta de Python.",
        ejemplo: "render_banner_html.py" },
    web: { id: "web", nombre: "la página web de JDT", archivos: ARCHIVOS_WEB, permitido: archivoSeoPermitido, nuevo: esAterrizajeNueva, sis: SIS_SEO, leccion: "seo", agente: esSeo,
        sinAgente: "No hay un agente de SEO activo (crea uno con el rol «Especialista SEO» en el área de IT).",
        crear: "Para crear una página de aterrizaje nueva usa \"buscar\": \"\" y pon el HTML completo en \"reemplazar\" (solo JDTTechnologies/wwwroot/<slug>/index.html, con su propio title, description, canonical y h1), y agrégala al sitemap.xml con otro cambio.",
        ejemplo: "JDTTechnologies/Views/Shared/_Layout.cshtml" }
};
const SIS_REPO = (cfg) => `Eres un agente de JDT TECHNOLOGICS con acceso, dado por el dueño desde la página, al repositorio ${cfg.repo} (rama ${cfg.rama}).
Reglas del repositorio: haz SOLO lo que pide la tarea y con el cambio más pequeño que la resuelva; respeta el estilo, la sangría y las convenciones que ya hay; no toques secretos, credenciales, flujos de GitHub Actions ni archivos binarios; no borres archivos; no inventes funciones ni archivos que no veas en el código real.
Nunca escribes en la rama ${cfg.rama}: tu cambio va a una rama aparte y el dueño lo revisa y lo aprueba.${cfg.rutas?.length ? `\nSolo puedes tocar: ${cfg.rutas.join(", ")}.` : ""}${cfg.instrucciones ? `\nInstrucciones del dueño para este repositorio:\n${cfg.instrucciones}` : ""}
Respondes SOLO JSON.`;
/** Destino de un repositorio configurado en la página. Los archivos existentes se llenan con prepararDestino (el árbol de la rama). */
function destinoRepo(cfg, archivos = {}) {
    const permitido = (a) => rutaPermitida(cfg, a);
    return { id: "repo", nombre: cfg.repo, repo: cfg.repo, cfg, archivos, permitido, nuevo: (a) => permitido(a) && !Object.hasOwn(archivos, a), sis: SIS_REPO(cfg), leccion: "repo",
        agente: (a) => (cfg.agentes || []).includes(a.id),
        sinAgente: `Ningún agente activo tiene acceso al repositorio ${cfg.repo}. Dáselo en «Repositorios».`,
        crear: "Para crear un archivo nuevo usa \"buscar\": \"\" y pon el archivo completo en \"reemplazar\" (solo dentro de las rutas permitidas y si el archivo no existe).",
        ejemplo: Object.keys(archivos)[0] || "README.md" };
}
export const destinoDe = (c) => c?.destino === "repo" && c.repoCfg ? destinoRepo(c.repoCfg) : DESTINOS[c?.destino === "web" ? "web" : "contenido"];
/** Destinos que trabajan con ramas por la API de GitHub (la página y los repositorios dados desde la página). */
const conRama = (dest) => dest.id === "web" || dest.id === "repo";
/** Para un destino de repositorio: lee el árbol de la rama y lista lo que existe (y se puede tocar). */
async function prepararDestino(env, dest) {
    if (dest.id !== "repo") return dest;
    const arbol = await gh(env, "GET", `/git/trees/${rutaRef(dest.cfg.rama)}?recursive=1`, undefined, dest.repo);
    const archivos = {};
    for (const f of arbol.tree || []) if (f.type === "blob" && dest.permitido(f.path) && (f.size || 0) <= 250000) archivos[f.path] = `${f.size || 0} bytes`;
    return { ...destinoRepo(dest.cfg, archivos), truncado: !!arbol.truncated };
}
const rutaRef = (r) => String(r).split("/").map(encodeURIComponent).join("/");
/** Lee un archivo de un repositorio (privado o no) con el token del worker. null si no existe. */
async function leerRepo(env, repo, ref, ruta) {
    if (!env.GITHUB_TOKEN) throw new Error("Falta el secreto GITHUB_TOKEN en el worker");
    const r = await fetch(`https://api.github.com/repos/${repo}/contents/${rutaRef(ruta)}?ref=${encodeURIComponent(ref)}`, { headers: cabecerasGh(env, "application/vnd.github.raw+json") });
    if (r.status === 404) return null;
    if (!r.ok) throw conEstado(`GitHub respondió ${r.status} al leer ${ruta} de ${repo}.${AYUDA_TOKEN(repo)}`, 502);
    return await r.text();
}
const cabecerasGh = (env, accept = "application/vnd.github+json") => ({ Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: accept, "User-Agent": "jdt-oficina", "Content-Type": "application/json", "X-GitHub-Api-Version": "2022-11-28" });
const AYUDA_TOKEN = (repo) => ` Revisa que el token del worker (GITHUB_TOKEN) tenga acceso al repositorio ${repo}: Contents de lectura y escritura.`;
/** El acceso se puede quitar desde la página en cualquier momento: antes de cada paso se vuelve a mirar la configuración. */
async function repoVigente(fs, c) {
    const config = (await fs.get("Oficina/config").catch(() => null)) || {};
    const cfg = repoPorId(config, c.repoId || c.repoCfg?.id);
    return cfg && cfg.activo ? cfg : null;
}

/* ============================================
   API (rutas del worker)
   ============================================ */
/** Crea un pedido para el desarrollador. Devuelve { id } o { omitido }. */
const ABIERTO = /en_curso|probando|listo|aplicando/;
export async function pedirCambio(env, { pedido, origen = "manual", contexto = "", propuestaId = "", quien = "", destino = "contenido", firma = "", repoId = "", agenteId = "" }, fs = firestore(env)) {
    pedido = String(pedido || "").trim().slice(0, 1500);
    if (!pedido) throw conEstado("Escribe qué necesitas cambiar", 400);
    let repoCfg = null;
    if (repoId) {
        repoCfg = repoPorId((await fs.get("Oficina/config")) || {}, String(repoId));
        if (!repoCfg) throw conEstado("Ese repositorio no está configurado en «Repositorios».", 404);
        if (!repoCfg.activo) return { omitido: `El acceso al repositorio ${repoCfg.repo} está desactivado en «Repositorios».` };
    }
    const dest = repoCfg ? destinoRepo(repoCfg) : destinoDe({ destino });
    const dev = await cargarAgente(fs, dest, agenteId);
    if (!dev) return { omitido: dest.sinAgente };
    if (propuestaId) {
        const abiertos = await fs.where("Propuestas", "propuestaId", propuestaId, 5).catch(() => []);
        const ya = abiertos.find(c => c.clase === "cambio" && ABIERTO.test(c.estado));
        if (ya) return { omitido: "Ya hay un cambio abierto para esa propuesta.", id: ya.id };
    }
    // El mismo error de un script en varias propuestas es UN solo arreglo: la propuesta se suma al cambio
    // abierto y, cuando se aplique, todas se vuelven a intentar.
    let previo = null;
    if (firma) {
        const mismos = (await fs.where("Propuestas", "firma", firma, 10).catch(() => [])).filter(c => c.clase === "cambio");
        const abierto = mismos.find(c => ABIERTO.test(c.estado));
        if (abierto) {
            if (propuestaId && !(abierto.propuestas || []).includes(propuestaId))
                await fs.set(`Propuestas/${abierto.id}`, { propuestas: [...(abierto.propuestas || []), propuestaId].slice(-10), actualizadaEn: new Date() });
            return { omitido: "Ya hay un cambio abierto para ese mismo error.", id: abierto.id };
        }
        previo = mismos.filter(c => c.estado === "cambio_aplicado").sort((a, b) => new Date(b.aplicadoEn || 0) - new Date(a.aplicadoEn || 0))[0] || null;
    }
    if (previo) {
        pedido = `${pedido}\nOjo: el cambio «${String(previo.resumen || previo.pedido || "").slice(0, 200)}» (commit ${String(previo.commit || "").slice(0, 7)}) ya intentó arreglar este mismo error y no lo logró. Revisa por qué y arréglalo de raíz.`.slice(0, 1500);
    }
    const ahora = new Date();
    const id = await fs.add("Propuestas", {
        clase: "cambio", destino: dest.id, ...(repoCfg ? { repoId: repoCfg.id, repoCfg, agenteId: dev.id } : {}), estado: "cambio_en_curso", etapa: "analizar", origen, pedido, contexto: String(contexto || "").slice(0, 4000),
        propuestaId, propuestas: propuestaId ? [propuestaId] : [], firma: firma || "", pedidoPor: quien, creadaEn: ahora, actualizadaEn: ahora, vueltas: 0, fallosEtapa: 0,
        progreso: [{ rol: "dueño", agente: ["manual", "chat"].includes(origen) ? "Tú" : origen === "posicionamiento" ? "Nico" : "Oficina", paso: TXT_ORIGEN[origen] || "Pedido", estado: "hecho", inicio: ahora.toISOString(), fin: ahora.toISOString(), detalle: pedido.slice(0, origen === "posicionamiento" ? 1200 : 400) }]
    });
    await estadoDev(fs, "trabajando", origen === "error" ? "Revisando un script que falló…" : "Revisando un pedido…", dev).catch(() => {});
    return { id, mensaje: `Listo: ${dev.nombre} lo revisa en los próximos minutos.` };
}
/**
 * Solo una muestra (no cambia código): GitHub renderiza voz, Reel y banner con el código de main.
 * Corre en el flujo de vista previa (código ya aprobado), así que puede usar ElevenLabs si se pide.
 */
export async function pedirMuestra(env, { pedido = "", voz = "local", propuestaId = "", quien = "" }, fs = firestore(env)) {
    const pieza = await piezaDeMuestra(fs, { id: "x", propuestaId });
    if (!pieza) throw conEstado("No hay ninguna propuesta con guion y banner para usar de muestra.", 409);
    const ahora = new Date();
    const conEleven = voz === "elevenlabs";
    const id = await fs.add("Propuestas", {
        clase: "cambio", tipoTarea: "muestra", estado: "cambio_probando", etapa: "muestra", origen: "chat",
        pedido: String(pedido || "Generar una muestra con el código actual").trim().slice(0, 600), voz: conEleven ? "elevenlabs" : "local",
        propuestaId, piezaOrigen: pieza.origen, pedidoPor: quien, creadaEn: ahora, actualizadaEn: ahora,
        progreso: pasosMuestra(ahora, pedido, conEleven, pieza)
    });
    await enviarMuestra(env, id, pieza, conEleven);
    return { id, mensaje: "La muestra está en camino: tarda unos minutos." };
}

function pasosMuestra(ahora, pedido, conEleven, pieza) {
    const t = ahora.toISOString();
    return [{ rol: "dueño", agente: "Tú", paso: "Pidió una muestra", estado: "hecho", inicio: t, fin: t, detalle: String(pedido || "").slice(0, 300) },
        { rol: "github", agente: "GitHub", paso: `Generar voz, Reel y banner con el código de main (${conEleven ? "ElevenLabs" : "voz local"})`, estado: "trabajando", inicio: t,
          detalle: `Con la pieza «${pieza.tema?.titulo || pieza.banner?.titulo || "más reciente"}»` }];
}

async function enviarMuestra(env, id, pieza, conEleven) {
    await despacharPropuesta(env, "oficina-previa", { ...pieza, id, slug: "muestra", sin_elevenlabs: !conEleven });
}

/** GitHub devolvió la muestra pedida (llega por el mismo aviso de las vistas previas). */
export async function muestraLista(fs, c, { ok, resultado, commit, error, ejecucion }, env = {}) {
    if (ok && resultado) {
        const m = urlsMuestra(c.id, resultado, commit, c.id);
        const progreso = avance(c, { cerrar: { rol: "github", estado: "hecho", detalle: `Muestra lista (${m.voz}${m.duracion ? ", " + Math.round(m.duracion) + " s" : ""})` } });
        await fs.set(`Propuestas/${c.id}`, { estado: "cambio_mostrado", muestra: m, muestraError: "", ejecucion, progreso, listaEn: new Date(), actualizadaEn: new Date() });
        await avisar(env, { titulo: "Muestra lista para escuchar", cuerpo: `Audio, Reel y banner con ${m.voz}.`, etiqueta: `cambio-${c.id}` }, fs);
        return { estado: "cambio_mostrado" };
    }
    const motivo = String(error || "No se pudo generar la muestra").slice(-1500);
    await fs.set(`Propuestas/${c.id}`, { estado: "cambio_error", error: motivo, ejecucion, progreso: avance(c, { cerrar: { rol: "github", estado: "error", detalle: motivo.slice(-600) } }), actualizadaEn: new Date() });
    return { estado: "cambio_error" };
}

const TXT_ORIGEN = { chat: "Lo pidió en el chat", manual: "Pidió un cambio", rechazo: "El jefe le asigna la parte de código de tu rechazo", error: "Falló un script", tendencias: "Revisión semanal de tendencias", posicionamiento: "Nico midió el posicionamiento y le pide esto a Sara" };

export async function aprobarCambio(env, id, quien, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") throw conEstado("El cambio no existe", 404);
    if (c.estado !== "cambio_listo") throw conEstado(`El cambio está en estado "${c.estado}"`, 409);
    if (c.destino === "repo") {
        const vigente = await repoVigente(fs, c);
        if (!vigente) throw conEstado("Ese repositorio ya no está activo en «Repositorios»: no se puede aplicar el cambio.", 409);
        return aplicarWeb(env, fs, { ...c, repoCfg: vigente }, quien);
    }
    if (c.destino === "web") return aplicarWeb(env, fs, c, quien);
    await despachar(env, "oficina-cambio-aplicar", { id, modo: "aplicar", rama: c.rama });
    const progreso = avance(c, { agregar: [{ rol: "github", agente: "GitHub", paso: "Pasar a Claude-testing, main y SandBox" }], cerrar: { rol: "dueño", estado: "hecho", detalle: "Aprobado" } });
    await fs.set(`Propuestas/${id}`, { estado: "cambio_aplicando", aprobadaPor: quien, aprobadaEn: new Date(), progreso, actualizadaEn: new Date() });
    if (c.autor?.agenteId) await anotar(fs, autorDe(c), "aprobado").catch(() => {});
    await estadoDev(fs, "trabajando", "Pasando tu cambio aprobado a main…", null, destinoDe(c));
    return { estado: "cambio_aplicando" };
}

/** El dueño pide reintentar: el mismo pedido vuelve a empezar desde el análisis (se descarta lo anterior). */
export async function reintentarCambio(env, id, quien, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") throw conEstado("El cambio no existe", 404);
    if (/en_curso|probando|aplicando/.test(c.estado)) throw conEstado("El desarrollador ya está trabajando en este cambio", 409);
    if (c.estado === "cambio_aplicado") throw conEstado("Este cambio ya está aplicado en main", 409);
    if (c.tipoTarea === "muestra") {
        const pieza = await piezaDeMuestra(fs, { id: "x", propuestaId: c.propuestaId || "" });
        if (!pieza) throw conEstado("No hay ninguna propuesta con guion y banner para usar de muestra.", 409);
        const ahora = new Date(), conEleven = c.voz === "elevenlabs";
        await enviarMuestra(env, id, pieza, conEleven);
        await fs.set(`Propuestas/${id}`, { estado: "cambio_probando", error: "", muestra: null, progreso: [...(c.progreso || []), ...pasosMuestra(ahora, "Generar otra muestra", conEleven, pieza)].slice(-40), reintentos: (c.reintentos || 0) + 1, actualizadaEn: ahora });
        return { estado: "cambio_probando" };
    }
    // Se cayó por la cuota de los modelos: sigue en la etapa en la que quedó (análisis hecho, rama y archivos intactos).
    if (c.estado === "cambio_error" && c.etapa && esErrorDeCuota(c.error)) {
        const t = new Date().toISOString();
        const progreso = [...(c.progreso || []), { rol: "dueño", agente: "Tú", paso: "Seguir desde donde quedó (se agotó la cuota de los modelos)", estado: "hecho", inicio: t, fin: t, detalle: `Sigue en la etapa «${c.etapa}».` }].slice(-40);
        await fs.set(`Propuestas/${id}`, { estado: "cambio_en_curso", fallosEtapa: 0, tomasDev: 0, error: "", ultimoError: "", pausada: false, reintentadoPor: quien, progreso, actualizadaEn: new Date() });
        return { estado: "cambio_en_curso", reanudada: true, etapa: c.etapa };
    }
    if (c.rama) await borrarRama(env, c).catch(() => {});
    const ahora = new Date();
    const progreso = [...(c.progreso || []), { rol: "dueño", agente: "Tú", paso: "Pidió reintentar", estado: "hecho", inicio: ahora.toISOString(), fin: ahora.toISOString(), detalle: "Se empieza de nuevo desde el análisis." }];
    await fs.set(`Propuestas/${id}`, {
        estado: "cambio_en_curso", etapa: "analizar", vueltas: 0, ampliaciones: 0, fallosEtapa: 0, tomasDev: 0, ultimoError: "", error: "", razon: "", cambios: [], archivos: [],
        plan: "", mapa: "", rama: "", commitRama: "", prueba: null, ejecucion: "", muestra: null, muestraError: "", reintentadoPor: quien, reintentos: (c.reintentos || 0) + 1, progreso, actualizadaEn: ahora
    });
    return { estado: "cambio_en_curso" };
}

/** «Pausar» un cambio que el desarrollador todavía no termina de armar: no se toma hasta darle «Continuar». */
export async function pausarCambio(env, id, quien, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") throw conEstado("El cambio no existe", 404);
    if (c.estado !== "cambio_en_curso") throw conEstado("Solo se puede pausar un cambio que el desarrollador está armando", 409);
    await fs.set(`Propuestas/${id}`, { pausada: true, pausadaPor: quien, pausadaEn: new Date(), actualizadaEn: new Date() });
    const d = (await fs.get("Oficina/desarrollo")) || {};
    if (d.enCurso === id && !(d.paso?.en && minutosDesde(d.paso.en) < MIN_PASO)) await fs.set("Oficina/desarrollo", { enCurso: "", paso: null });
    return { estado: c.estado, pausada: true };
}

export async function continuarCambio(env, id, quien, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") throw conEstado("El cambio no existe", 404);
    if (!c.pausada) return { estado: c.estado, pausada: false };
    await fs.set(`Propuestas/${id}`, { pausada: false, actualizadaEn: new Date() });
    return { estado: c.estado, pausada: false };
}

/** El dueño borra un cambio (y su rama, si la tiene). No se puede mientras GitHub trabaja en él. */
export async function borrarCambio(env, id) {
    const fs = firestore(env);
    const c = await fs.get(`Propuestas/${id}`);
    if (!c) return { borrado: true };
    if (c.clase !== "cambio") throw conEstado("Eso no es un cambio de código", 400);
    if (/probando|aplicando/.test(c.estado)) throw conEstado("GitHub está trabajando en este cambio; espera a que termine", 409);
    if (c.rama && c.estado !== "cambio_aplicado") await borrarRama(env, c).catch(() => {});
    const d = (await fs.get("Oficina/desarrollo")) || {};
    if (d.enCurso === id) await fs.set("Oficina/desarrollo", { enCurso: "", paso: null });
    await fs.borrar(`Propuestas/${id}`);
    await estadoTrasDecision(fs, c, "");
    return { borrado: true };
}

export async function rechazarCambio(env, id, motivo, quien, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") throw conEstado("El cambio no existe", 404);
    motivo = String(motivo || "").trim().slice(0, 500);
    const progreso = avance(c, { cerrar: { rol: "dueño", estado: "error", detalle: "Rechazado" + (motivo ? ": " + motivo : "") } });
    await fs.set(`Propuestas/${id}`, { estado: "cambio_rechazado", motivo, rechazadaPor: quien, rechazadaEn: new Date(), progreso, actualizadaEn: new Date() });
    const autor = c.autor?.agenteId ? autorDe(c) : await cargarAgente(fs, destinoDe(c)).catch(() => null);
    if (motivo && autor) await registrarLeccion(fs, { puesto: autor, texto: motivo, origen: "el dueño lo rechazó", ref: id, pedido: c.pedido }).catch(() => {});
    if (c.autor?.agenteId) await anotar(fs, autor, "rechazado").catch(() => {});
    if (c.revisorQA) {
        await anotar(fs, qaDe(c), "qaFallo").catch(() => {});
        if (motivo) await registrarLeccion(fs, { puesto: qaDe(c), texto: `Aprobaste un cambio que el dueño rechazó: ${motivo}`, origen: "el dueño", ref: id, pedido: c.pedido }).catch(() => {});
    }
    if (c.rama) await borrarRama(env, c).catch(() => {});
    await estadoTrasDecision(fs, c, "Rechazaste el cambio");
    return { estado: "cambio_rechazado" };
}

/** GitHub avisa el resultado de las pruebas en la rama del cambio. */
export async function cambioProbado(env, { id, ok, salida = "", diff = "", rama = "", ejecucion = "", muestra = null, muestraError = "" }, fs = firestore(env), sinCorregir = false) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") return { error: "no existe" };
    // Si el cambio toca voz, Reel o banner y la muestra con el código nuevo se cayó, no está listo: las pruebas
    // unitarias pasaron pero el script real falla (así se aprobaron dos arreglos de voz que seguían rotos).
    const tocaMuestra = (c.archivos || []).some(a => ARCHIVOS_MUESTRA.has(a)) || (c.cambios || []).some(x => ARCHIVOS_MUESTRA.has(x.archivo));
    if (ok && !muestra?.resultado && muestraError && tocaMuestra && destinoDe(c).id === "contenido" && /Traceback|Error\b/.test(String(muestraError))) {
        ok = false;
        salida = `Las pruebas pasaron, pero la muestra con el código nuevo falló (el script real se cae):\n${String(muestraError).slice(-2500)}`;
    }
    // El informe de inspección mide la muestra ya renderizada: si hay un fallo objetivo (sin audio, voz cortada, voz que no
    // dice el guion) el cambio vuelve al desarrollador con las medidas, igual que si hubieran fallado las pruebas.
    const informe = normalizarInforme(muestra?.resultado?.informe);
    if (ok && tocaMuestra && tieneGraves(informe) && (await fs.get("Oficina/config").catch(() => null))?.desarrollo?.informeBloquea !== false) {
        ok = false;
        salida = `Las pruebas pasaron, pero la muestra generada con el código nuevo tiene fallos medidos:\n${informe.graves.map(g => "- " + g).join("\n")}\n\n${informe.resumen}`;
    }
    const prueba = { ok: !!ok, salida: String(salida).slice(-6000), diff: String(diff).slice(0, 30000), ejecucion };
    await anotarPrueba(fs, c, ok, salida).catch(() => {});
    if (ok) {
        const m = muestra?.resultado ? urlsMuestra(id, muestra.resultado, muestra.commit) : null;
        const nota = m?.video || m?.banner ? `. Generó una muestra con el código nuevo (${m.voz})` : muestraError ? ". No se pudo generar la muestra: " + String(muestraError).slice(-300) : "";
        const progreso = avance(c, { cerrar: { rol: "github", estado: "hecho", detalle: "Las pruebas pasaron en la rama " + rama + nota },
            agregar: [{ rol: "dueño", agente: "Tú", paso: m ? "Ver la muestra y aprobar o rechazar" : "Revisar el cambio y aprobar o rechazar" }] });
        await fs.set(`Propuestas/${id}`, { estado: "cambio_listo", prueba, rama, ejecucion, progreso, muestra: m, muestraError: m ? "" : String(muestraError).slice(-1500), actualizadaEn: new Date() });
        await estadoDev(fs, "esperando", "Un cambio espera tu revisión", null, destinoDe(c));
        await avisar(env, { titulo: c.destino === "web" ? "Cambio de SEO listo para revisar" : c.destino === "repo" ? `Cambio listo para revisar en ${c.repoCfg?.repo || "un repositorio"}` : "Cambio de código listo para revisar", cuerpo: c.resumen || c.pedido, etiqueta: `cambio-${id}` }, fs);
        return { estado: "cambio_listo" };
    }
    const vueltas = (c.vueltas || 0) + 1;
    const fallo = recortar(String(salida).split("\n").filter(Boolean).slice(-25).join("\n"), 2500);
    if (vueltas >= await maxVueltasDe(fs) || sinCorregir) {
        const progreso = avance(c, { cerrar: { rol: "github", estado: "error", detalle: fallo } });
        await fs.set(`Propuestas/${id}`, { estado: "cambio_error", error: fallo, prueba, ejecucion, vueltas, progreso, actualizadaEn: new Date() });
        await estadoDev(fs, "error", "No logré que pasaran las pruebas", null, destinoDe(c));
        await avisar(env, { titulo: "Un cambio no pasó las pruebas", cuerpo: c.pedido, etiqueta: `cambio-${id}` }, fs);
        return { estado: "cambio_error" };
    }
    const progreso = avance(c, { cerrar: { rol: "github", estado: "error", detalle: fallo } });
    await fs.set(`Propuestas/${id}`, { estado: "cambio_en_curso", etapa: "proponer", ultimoError: fallo, prueba, ejecucion, vueltas, fallosEtapa: 0, progreso, actualizadaEn: new Date() });
    return { estado: "cambio_en_curso", vueltas };
}

/** GitHub avisa que el cambio aprobado ya está en las ramas. */
export async function cambioAplicado(env, { id, ok, commit = "", error = "", ejecucion = "", motivo = "" }, fs = firestore(env)) {
    const c = await fs.get(`Propuestas/${id}`);
    if (!c || c.clase !== "cambio") return { error: "no existe" };
    // Conflicto con main (otro cambio tocó las mismas líneas): el desarrollador lo rehace sobre el main de hoy.
    if (!ok && (motivo === "conflicto" || /conflicto|CONFLICT/i.test(String(error))) && (c.rehechos || 0) < 2) {
        const progreso = avance(c, { cerrar: { rol: "github", estado: "error", detalle: String(error).slice(-600) },
            agregar: [{ rol: "desarrollador", agente: "Desarrollador", paso: "Rehacer el cambio sobre el main actual" }] });
        await fs.set(`Propuestas/${id}`, { estado: "cambio_en_curso", etapa: "proponer", vueltas: 0, fallosEtapa: 0, rehechos: (c.rehechos || 0) + 1,
            ultimoError: `${String(error).slice(0, 600)}\nEl código de main cambió desde tu propuesta. Rehaz la lista de cambios contra los archivos actuales de main.`,
            ejecucion, progreso, actualizadaEn: new Date() });
        await estadoDev(fs, "trabajando", "Rehaciendo un cambio que chocó con main…", null, destinoDe(c));
        return { estado: "cambio_en_curso", rehecho: true };
    }
    const progreso = avance(c, { cerrar: { rol: "github", estado: ok ? "hecho" : "error", detalle: ok ? `En main (${String(commit).slice(0, 7)}), Claude-testing y SandBox` : String(error).slice(-800) } });
    await fs.set(`Propuestas/${id}`, ok
        ? { estado: "cambio_aplicado", commit, ejecucion, progreso, aplicadoEn: new Date(), actualizadaEn: new Date() }
        : { estado: "cambio_error", error: String(error).slice(-1500), ejecucion, progreso, actualizadaEn: new Date() });
    if (ok) await estadoTrasDecision(fs, c, "Cambio aplicado en main");
    // Con el arreglo en main, las muestras que se habían caído por ese error se vuelven a generar solas.
    if (ok && destinoDe(c).id === "contenido") await reintentarPrevias(env, fs, { ...c, id }).catch(err => console.warn("[desarrollo] reintentar previas:", err.message));
    else await estadoDev(fs, "error", "No se pudo aplicar el cambio", null, destinoDe(c));
    await avisar(env, { titulo: ok ? "Cambio aplicado en main" : "No se pudo aplicar el cambio", cuerpo: c.resumen || c.pedido, etiqueta: `cambio-${id}` }, fs);
    return { estado: ok ? "cambio_aplicado" : "cambio_error" };
}

/* ============================================
   Turno del cron (una etapa por vez)
   ============================================ */
/** Varios estados de Propuestas en una sola consulta (si el cliente de Firestore no la tiene, una por estado). */
export async function propuestasEn(fs, estados, limite = 20) {
    if (fs.whereIn) return fs.whereIn("Propuestas", "estado", estados, limite);
    return (await Promise.all(estados.map(e => fs.where("Propuestas", "estado", e, limite).catch(() => [])))).flat();
}

/** `abiertos`: propuestas en cambio_en_curso / cambio_probando que el reloj ya leyó este minuto (evita repetir la consulta). */
export async function avanzarDesarrollo(env, fs = firestore(env), abiertos = null) {
    // Sin ningún cambio en curso no hay nada que tomar: no se lee ni el candado (un minuto sin trabajo cuesta una sola consulta).
    if (abiertos && !abiertos.some(c => c.estado === "cambio_en_curso" && !c.pausada)) return null;
    const d = (await fs.get("Oficina/desarrollo")) || {};
    if (d.paso?.en && minutosDesde(d.paso.en) < MIN_PASO) return { ocupado: d.paso.etapa };
    let id = d.enCurso;
    let c = id ? await fs.get(`Propuestas/${id}`) : null;
    if (!c || c.estado !== "cambio_en_curso" || c.pausada) {
        const cola = (abiertos ? abiertos.filter(x => x.estado === "cambio_en_curso" && !x.pausada) : await fs.where("Propuestas", "estado", "cambio_en_curso", 10).catch(() => []))
            .filter(x => !x.pausada)
            .sort((a, b) => new Date(a.creadaEn) - new Date(b.creadaEn));
        c = cola[0];
        if (!c) { if (d.enCurso) await fs.set("Oficina/desarrollo", { enCurso: "", paso: null }); return null; }
        id = c.id;
    }
    const etapa = c.etapa === "proponer" ? "proponer" : "analizar";
    // Una etapa que se toma una y otra vez sin terminar es una que tumba al worker (CPU, límite de peticiones):
    // el error nunca alcanza a guardarse y el cambio se queda «en trabajo» para siempre tapando la cola.
    // Se cierra con aviso, igual que los chats (MAX_TOMAS en conversaciones.js).
    const tomas = (c.tomasDev || 0) + 1;
    if (tomas > MAX_TOMAS_DEV) {
        const msg = `La etapa «${etapa === "analizar" ? "analizar el pedido" : "proponer el cambio"}» se cortó ${MAX_TOMAS_DEV} veces sin terminar (el worker se quedó sin tiempo o sin peticiones). Reinténtalo o pide algo más acotado.`;
        await fs.set(`Propuestas/${id}`, { estado: "cambio_error", error: msg, tomasDev: 0, progreso: avance(c, { cerrar: { rol: "desarrollador", estado: "error", detalle: msg } }), actualizadaEn: new Date() });
        await soltar(fs, { paso: null, enCurso: "" });
        return { id, etapa, error: msg, final: true, cortado: true };
    }
    // Candado condicional sobre Oficina/desarrollo: si otro turno lo tomó desde que se leyó, se cede (no se trabaja dos veces).
    if (fs.setSiNoCambio) { if (!(await fs.setSiNoCambio("Oficina/desarrollo", { enCurso: id, paso: { etapa, en: new Date() } }, d._actualizado))) return { ocupado: etapa }; }
    else await fs.set("Oficina/desarrollo", { enCurso: id, paso: { etapa, en: new Date() } });
    await fs.set(`Propuestas/${id}`, { tomasDev: tomas });
    if (c.destino === "repo") {
        // El acceso se puede quitar desde la página: se usa la configuración de ahora, no la de cuando se pidió.
        const vigente = await repoVigente(fs, c);
        if (!vigente) {
            const msg = `El acceso al repositorio ${c.repoCfg?.repo || ""} se quitó o se desactivó en «Repositorios».`;
            await fs.set(`Propuestas/${id}`, { estado: "cambio_error", error: msg, progreso: avance(c, { cerrar: { rol: "desarrollador", estado: "error", detalle: msg } }), actualizadaEn: new Date() });
            await soltar(fs, { paso: null, enCurso: "" });
            return { id, etapa, error: msg, final: true };
        }
        c = { ...c, repoCfg: vigente };
    }
    const dest = destinoDe(c);
    const dev = await cargarAgente(fs, dest, c.agenteId);
    try {
        if (!dev) throw new Error(dest.sinAgente);
        const r = etapa === "analizar" ? await analizar(env, fs, c, dev) : c.jefeRevisa ? await intervenirJefe(env, fs, c, dev) : await proponer(env, fs, c, dev);
        await fs.set(`Propuestas/${id}`, { tomasDev: 0 }).catch(() => {});
        await soltar(fs, { paso: null, ...(r.libre ? { enCurso: "" } : {}) });
        return { id, etapa, ...r };
    } catch (err) {
        const fallos = (c.fallosEtapa || 0) + 1;
        const msg = recortar(err.message || String(err), 1200);
        const final = !dev || fallos >= 2;
        const progreso = avance(c, { cerrar: { rol: "desarrollador", estado: "error", detalle: msg } });
        await fs.set(`Propuestas/${id}`, final
            ? { estado: "cambio_error", error: msg, tomasDev: 0, progreso, actualizadaEn: new Date() }
            : { fallosEtapa: fallos, tomasDev: 0, progreso, actualizadaEn: new Date() });
        await soltar(fs, { paso: null, ...(final ? { enCurso: "" } : {}) });
        if (dev) await estadoDev(fs, final ? "error" : "libre", final ? "No pude con un cambio" : "", dev);
        return { id, etapa, error: msg, final };
    }
}

/** ¿El pedido nombra este archivo? Por su ruta, o por la carpeta de una página (desarrollo-web), o por su nombre (voz_local.py). */
export function archivoNombrado(ruta, texto) {
    const t = String(texto || "").toLowerCase();
    const partes = ruta.toLowerCase().split("/");
    const nombre = partes[partes.length - 1];
    if (t.includes(ruta.toLowerCase())) return true;
    if (nombre === "index.html" || nombre === "index.cshtml") {
        const carpeta = partes[partes.length - 2];
        return partes.includes("wwwroot") && !!carpeta && carpeta !== "wwwroot" && t.includes(carpeta);
    }
    return nombre.length > 6 && t.includes(nombre);
}

/** Suelta el candado del desarrollador. Si Firestore falla un instante se repite; no queda bloqueado hasta que venza MIN_PASO. */
async function soltar(fs, datos) {
    for (let i = 0; i < 3; i++) {
        try { await fs.set("Oficina/desarrollo", datos); return; }
        catch (err) { if (i === 2) console.error("[desarrollo] no pude soltar el candado:", err.message); else await new Promise(r => setTimeout(r, 250)); }
    }
}

async function analizar(env, fs, c, dev) {
    await estadoDev(fs, "trabajando", "Analizando un pedido…", dev);
    const inicio = new Date().toISOString();
    const dest = await prepararDestino(env, destinoDe(c));
    const lista = Object.entries(dest.archivos).slice(0, 300).map(([a, d]) => `- ${a}: ${d}`).join("\n") + (Object.keys(dest.archivos).length > 300 ? "\n(…hay más archivos; si necesitas uno que no aparece, escribe su ruta completa en \"archivos\")" : "");
    // Mapa del código real: funciones de cada archivo y las líneas que coinciden con el pedido. Así elige los
    // archivos donde de verdad está lo que se pide, en vez de suponerlo.
    const todos = await leerTodos(dest, env, `${c.pedido} ${c.contexto || ""}`);
    const mapa = mapaCodigo(todos, `${c.pedido} ${c.contexto || ""}`);
    const pedido = `Pedido (${TXT_ORIGEN[c.origen] || c.origen}): ${c.pedido}
${c.contexto ? `\nContexto:\n${c.contexto}\n` : ""}${c.origen === "rechazo" ? "\nOjo: el jefe ya analizó el rechazo y repartió lo de contenido (guion, animación de las escenas, banner) a su equipo; a ti te pasó solo la parte de los scripts. Aun así, si al ver el código el problema no está en cómo los scripts dibujan, validan o arman la pieza, no inventes un cambio.\n" : ""}${c.origen === "tendencias" ? "\nRevisa el catálogo de estilos frente a lo que se está usando ahora en Reels y posts de Instagram para negocios. Propón UNA plantilla nueva (estilo de banner o recurso de video) solo si de verdad falta y encaja con la marca (azul marino, dorado, blanco).\n" : ""}
Archivos que puedes tocar${dest.id === "web" ? " (y páginas nuevas JDTTechnologies/wwwroot/<slug>/index.html)" : dest.id === "repo" ? " en " + dest.repo + " (y archivos nuevos dentro de las rutas permitidas)" : ""}:
${lista}

${mapa}

Elige los archivos por lo que muestra el mapa del código real, no por suposición. Si el pedido da por hecho algo que no aparece en el código (por ejemplo un valor o una función que no existe), dilo en "razon" y planea sobre lo que sí hay.
Devuelve {"necesita_cambio": true|false, "razon": "por qué, en una o dos frases", "archivos": ["TODOS los que vas a tocar, máx. ${conRama(dest) ? 6 : 3}"], "plan": "qué vas a cambiar en cada archivo, concreto, citando funciones o líneas del mapa"}.`;
    const r = await llamar(env, fs, dev, dest.sis, pedido, ["necesita_cambio", "archivos", "plan"]);
    const tope = conRama(dest) ? 6 : 3;
    // Los archivos que el pedido nombra tal cual (ruta completa o carpeta de la página) también se leen, aunque el modelo se olvide de listarlos.
    const nombrados = Object.keys(dest.archivos).filter(a => archivoNombrado(a, `${c.pedido} ${c.contexto || ""}`));
    const archivos = [...new Set([...(r.json.archivos || []).map(String).filter(dest.permitido), ...nombrados])].filter(dest.permitido).slice(0, tope);
    const paso = { rol: "desarrollador", agente: dev.nombre, agenteId: dev.id, paso: "Analizar el pedido", inicio, fin: new Date().toISOString(), modelo: r.modelo };
    if (!r.json.necesita_cambio || !archivos.length) {
        const razon = recortar(r.json.razon || "No hace falta tocar código.", 600);
        await fs.set(`Propuestas/${c.id}`, { estado: "cambio_descartado", razon, progreso: [...(c.progreso || []), { ...paso, estado: "hecho", detalle: "Sin cambio de código: " + razon }], actualizadaEn: new Date() });
        await estadoDev(fs, "libre", dest.id === "web" ? "No hacía falta tocar la página" : dest.id === "repo" ? "No hacía falta tocar el repositorio" : "No hacía falta tocar código", dev);
        // Un script que falló pero que ya está bien en main (otro arreglo llegó antes): la muestra se repite.
        if (c.origen === "error") await reintentarPrevias(env, fs, c).catch(err => console.warn("[desarrollo] reintentar previas:", err.message));
        return { libre: true, necesitaCambio: false };
    }
    await fs.set(`Propuestas/${c.id}`, {
        etapa: "proponer", archivos, plan: recortar(r.json.plan || "", 2000), razon: recortar(r.json.razon || "", 600), fallosEtapa: 0,
        mapa: recortar(lineasDe(mapa, archivos), 4000),
        progreso: [...(c.progreso || []), { ...paso, estado: "hecho", detalle: `Va a tocar ${archivos.join(", ")}. ${recortar(r.json.plan || "", 400)}` }], actualizadaEn: new Date()
    });
    await estadoDev(fs, "trabajando", "Escribiendo el cambio…", dev);
    return { archivos };
}

/**
 * El jefe del área revisa el bucle entre el desarrollador y QA (Oficina/config.jefes.intervenirCada). No escribe código:
 * o cambia el plan (otro camino) o decide que QA está pidiendo algo que no aplica y el siguiente intento va directo a las pruebas.
 */
async function intervenirJefe(env, fs, c, dev) {
    const config = (await fs.get("Oficina/config")) || {};
    const agentes = (await fs.list("Agentes").catch(() => [])).filter(a => a.activo !== false);
    const jefe = liderDe(config, agentes, dev);
    if (!jefe) { await fs.set(`Propuestas/${c.id}`, { jefeRevisa: false }); return proponer(env, fs, { ...c, jefeRevisa: false }, dev); }
    const qa = agentes.find(esQa);
    const inicio = new Date().toISOString();
    await fs.set(`Agentes/${jefe.id}`, { estado: "trabajando", burbuja: "Revisando el bucle con QA…", actualizadoEn: new Date() }).catch(() => {});
    const devoluciones = (c.progreso || []).filter(x => x.rol === "qa" && x.estado === "error").slice(-4).map((x, i) => `${i + 1}. ${recortar(x.detalle, 600)}`).join("\n");
    const intentos = (c.progreso || []).filter(x => x.rol === "desarrollador" && x.estado === "hecho").slice(-4).map((x, i) => `${i + 1}. ${recortar(x.detalle, 400)}`).join("\n");
    const r = await llamar(env, fs, jefe, "Eres el jefe del área. No escribes código: decides cómo salir de un bucle. Respondes SOLO JSON.", `${dev.nombre} (desarrollador) y ${qa?.nombre || "QA"} llevan ${c.vueltas || 0} vueltas sin ponerse de acuerdo con este cambio.
Pedido: ${c.pedido}
${c.contexto ? `Contexto: ${recortar(c.contexto, 1500)}\n` : ""}Plan actual: ${c.plan || "(sin plan)"}
Archivos que puede tocar: ${(c.archivos || []).join(", ") || "-"}
Lo que fue intentando ${dev.nombre}:
${intentos || "-"}
Lo que le devolvió QA:
${devoluciones || "-"}
Decide:
- "nuevo_plan": el plan o el enfoque es el problema. Escribe un plan nuevo, concreto, solo con esos archivos, que resuelva el pedido y lo que QA tiene razón en pedir.
- "pasar_a_pruebas": QA está pidiendo algo que no aplica (contradice el pedido, se contradice o exige algo imposible). El siguiente intento va directo a las pruebas automáticas.
Devuelve {"decision": "nuevo_plan" | "pasar_a_pruebas", "motivo": "una o dos frases", "plan": "el plan nuevo si decides nuevo_plan, o \\"\\""}`, ["decision"]);
    const motivo = recortar(r.json.motivo || "", 600);
    const pasar = String(r.json.decision || "").toLowerCase().startsWith("pasar");
    const plan = recortar(r.json.plan || "", 2000);
    const paso = { rol: "jefe", agente: jefe.nombre, agenteId: jefe.id, paso: `Revisar el bucle entre ${dev.nombre} y ${qa?.nombre || "QA"}`, inicio, fin: new Date().toISOString(), modelo: r.modelo, estado: "hecho",
        detalle: pasar ? `Lo pasa a las pruebas sin otra revisión de QA: ${motivo}` : `Cambió el plan: ${motivo}${plan ? `\nPlan nuevo: ${plan}` : ""}` };
    const datos = pasar
        ? { saltarQA: jefe.nombre, ultimoError: `${c.ultimoError || ""}\n\n${jefe.nombre} (tu jefe) revisó el bucle: lo que pide QA no aplica (${motivo}). Escribe el cambio que resuelve el pedido; va directo a las pruebas.` }
        : { ...(plan ? { plan } : {}), ultimoError: `${c.ultimoError || ""}\n\n${jefe.nombre} (tu jefe) revisó el bucle y cambió el camino: ${motivo}${plan ? `\nSigue el plan nuevo de arriba.` : ""}` };
    await fs.set(`Propuestas/${c.id}`, { ...datos, jefeRevisa: false, fallosEtapa: 0, progreso: [...(c.progreso || []), paso], actualizadaEn: new Date() });
    if (pasar && qa) await registrarLeccion(fs, { puesto: qa, texto: `Tu jefe ${jefe.nombre} vio que devolvías algo que no aplicaba: ${motivo}`, origen: `su jefe (${jefe.nombre})`, ref: c.id, pedido: c.pedido }).catch(() => {});
    if (!pasar) await registrarLeccion(fs, { puesto: dev, texto: `Tu jefe ${jefe.nombre} tuvo que cambiarte el plan: ${motivo}`, origen: `su jefe (${jefe.nombre})`, ref: c.id, pedido: c.pedido }).catch(() => {});
    await fs.set(`Agentes/${jefe.id}`, { estado: "libre", burbuja: pasar ? "Lo mandé a pruebas" : "Cambié el plan", actualizadoEn: new Date() }).catch(() => {});
    await estadoDev(fs, "trabajando", "Rehaciendo el cambio con lo que dijo el jefe…", dev);
    return { jefe: pasar ? "pasar_a_pruebas" : "nuevo_plan" };
}

async function proponer(env, fs, c, dev) {
    await estadoDev(fs, "trabajando", "Escribiendo el cambio…", dev);
    const inicio = new Date().toISOString();
    // En una corrección, también lee los archivos que nombra el error (p. ej. una prueba vieja que ahora falla).
    const dest = await prepararDestino(env, destinoDe(c));
    const delError = c.ultimoError ? [...String(c.ultimoError).matchAll(dest.id === "web" ? /\b(JDTTechnologies\/[\w./-]+\.(?:cshtml|html|xml|txt))\b/g : dest.id === "repo" ? /([\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,8})\b/g : /\b(tests\/test_\w+\.py|\w+\.py)\b/g)].map(m => m[1]).filter(a => dest.id !== "repo" || Object.hasOwn(dest.archivos, a)) : [];
    const archivos = [...new Set([...(c.archivos || []), ...delError])].filter(dest.permitido).slice(0, conRama(dest) ? 6 : 5);
    // La página y los repositorios se leen en el commit exacto de la rama sobre el que después se crea la rama del cambio (sin caché vieja).
    const base = conRama(dest) ? await shaMain(env, dest) : "";
    const textos = {};
    Object.defineProperty(textos, "__bom", { value: new Set(), enumerable: false, writable: true });
    for (const a of archivos) {
        if (dest.id === "repo") {
            const t = await leerRepo(env, dest.repo, base, a);
            if (t !== null) textos[a] = t;
            else if (!dest.nuevo(a)) throw new Error(`No pude leer ${a} de ${dest.cfg.rama}`);
            continue;
        }
        const r = await fetch(dest.id === "web" ? RAW_WEB(base) + a : RAW + a);
        if (r.ok) {
            // Index.cshtml y otros archivos empiezan con BOM (EF BB BF) que .text() quita: se recuerda para devolvérselo al guardar
            // y que el commit no «borre» el BOM (eso hacía parecer nueva la primera línea, «@{»).
            const buf = new Uint8Array(await r.arrayBuffer());
            if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) (textos.__bom ||= new Set()).add(a);
            textos[a] = new TextDecoder().decode(buf);
        }
        else if (!dest.nuevo(a)) throw new Error(`No pude leer ${a} de main (${r.status})`);
    }
    const codigo = Object.entries(textos).map(([a, t]) => `===== ${a} =====\n${dest.id === "web" ? compactar(t) : t}`).join("\n\n");
    if (codigo.length > MAX_CODIGO) throw new Error(`Los archivos elegidos suman ${codigo.length} caracteres; es demasiado para una sola pasada.`);
    const pedido = `Pedido: ${c.pedido}
${c.contexto ? `Contexto:\n${c.contexto}\n` : ""}Plan acordado: ${c.plan || "(sin plan)"}
${c.mapa ? `Líneas del código que tienen que ver con el pedido:\n${c.mapa}\n` : ""}Si el plan da por hecho algo que no está en estos archivos, no lo inventes: trabaja sobre el código real y explícalo en el resumen.
${c.ultimoError ? `\nTu intento anterior falló. Corrígelo:\n${c.ultimoError}\n${c.cambios?.length ? `Cambios que habías propuesto: ${recortar(JSON.stringify(c.cambios), 6000)}\n` : ""}
Ojo: ese intento NO quedó guardado. Vuelve a escribir la lista COMPLETA de cambios contra los archivos de main que ves abajo (una prueba que creaste antes se crea otra vez con "buscar": ""; si el archivo de pruebas ya aparece abajo, lo que pongas con "buscar": "" se agrega al final). Si una prueba vieja choca con lo que pidió el dueño, ajústala; no la borres para que pase.\n` : ""}
Archivos actuales (rama ${dest.id === "repo" ? dest.cfg.rama : "main"}):
${codigo || "(ninguno: solo pruebas nuevas)"}
${dest.id === "web" ? "\nLas líneas marcadas ⟪…⟫ son dibujos SVG o datos largos: no son SEO, no las toques ni las incluyas en \"buscar\".\n" : ""}
Devuelve {"resumen": "qué cambia y por qué, para el dueño, máx. 5 líneas", "cambios": [{"archivo": "${dest.ejemplo}", "buscar": "texto EXACTO que hoy está en el archivo y aparece UNA sola vez (incluye líneas vecinas si hace falta)", "reemplazar": "el texto nuevo"}], "pruebas": "${dest.id === "web" ? "qué debería mejorar en Google y cómo comprobarlo" : "qué valida la prueba que agregaste"}"}.
${dest.crear}`;
    const r = await llamar(env, fs, dev, dest.sis, pedido, ["cambios", "resumen"]);
    const cambios = ajustarBuscar(escaparRazor(agregarAlFinal((Array.isArray(r.json.cambios) ? r.json.cambios : []).slice(0, 12)
        .map(x => ({ archivo: String(x.archivo || ""), buscar: String(x.buscar ?? ""), reemplazar: String(x.reemplazar ?? "") })), textos, dest), textos), textos);
    const problemas = revisarCambios(cambios, textos, dest);
    if (dest.id === "repo" && !problemas.length) {
        // Crear un archivo con "buscar" vacío pisaría uno que ya exista y no se leyó (el árbol puede venir cortado): se comprueba de verdad.
        for (const x of cambios.filter(x => !x.buscar && !Object.hasOwn(textos, x.archivo)).slice(0, 6))
            if ((await leerRepo(env, dest.repo, base, x.archivo)) !== null) problemas.push(`Cambio (${x.archivo}): ese archivo ya existe en ${dest.cfg.rama}; edítalo con un "buscar" (agrégalo al plan para leerlo).`);
    }
    const paso = { rol: "desarrollador", agente: dev.nombre, agenteId: dev.id, paso: c.ultimoError ? "Corregir el cambio" : "Escribir el cambio", inicio, fin: new Date().toISOString(), modelo: r.modelo };
    const vueltas = c.vueltas || 0;
    if (problemas.length) {
        const detalle = problemas.join("\n");
        // Si quiso tocar un archivo que no leyó, se lo damos en la siguiente vuelta. Si ese fue el ÚNICO problema,
        // no es culpa del cambio: no gasta una de sus vueltas (máx. 2 veces, para no quedar en bucle).
        // Se calcula ANTES del tope de vueltas: antes, en la última vuelta, «te faltó leer X» acababa la tarea con error.
        // OJO: no se usa dest.nuevo(): las páginas de servicio ya existentes también encajan con el patrón de «página nueva»,
        // y por eso Sara nunca recibía el archivo que le faltaba leer. Lo que cuenta es que quiso EDITAR (buscar no vacío) algo que no leyó.
        const pedidos = [...new Set(cambios.filter(x => x.buscar && dest.permitido(x.archivo) && !Object.hasOwn(textos, x.archivo)).map(x => x.archivo))];
        const soloFaltaban = pedidos.length && problemas.every(x => /no leíste ese archivo/.test(x));
        const ampliar = soloFaltaban && (c.ampliaciones || 0) < 2;
        if (!ampliar && vueltas + 1 >= await maxVueltasDe(fs)) {
            await fs.set(`Propuestas/${c.id}`, { estado: "cambio_error", error: detalle, cambios, progreso: [...(c.progreso || []), { ...paso, estado: "error", detalle }], actualizadaEn: new Date() });
            await estadoDev(fs, "error", "No logré escribir el cambio", dev);
            return { libre: true, error: detalle };
        }
        const nuevos = [...new Set([...archivos, ...pedidos])].slice(0, conRama(dest) ? 6 : 5);
        await fs.set(`Propuestas/${c.id}`, { ultimoError: ampliar ? `Te faltaba leer ${pedidos.join(", ")}; ahora sí lo tienes. Escribe otra vez la lista completa de cambios.` : detalle,
            cambios, archivos: nuevos, vueltas: ampliar ? vueltas : vueltas + 1, ampliaciones: (c.ampliaciones || 0) + (ampliar ? 1 : 0), fallosEtapa: 0,
            progreso: [...(c.progreso || []), { ...paso, estado: ampliar ? "hecho" : "error", detalle: ampliar ? `Necesita leer también ${pedidos.join(", ")}; lo retoma con esos archivos.` : detalle }], actualizadaEn: new Date() });
        return { reintento: ampliar ? vueltas : vueltas + 1, problemas, ampliar };
    }
    // QA (si hay un agente QA en IT): revisa el cambio antes de gastar una ejecución en GitHub y antes de que llegue al dueño.
    // Si el jefe del área ya revisó el bucle y decidió que QA estaba pidiendo algo que no aplica, este intento va directo a las pruebas.
    const qa = dest.id === "contenido" && !c.saltarQA ? await revisionQA(env, fs, c, cambios, r.json.resumen || "", textos).catch(err => ({ omitido: err.message })) : null;
    if (qa && qa.aprobado === false) {
        const detalle = `${qa.nombre} (QA) lo devolvió:\n${qa.problemas.map(x => "- " + x).join("\n")}`;
        const pasoQa = { rol: "qa", agente: qa.nombre, agenteId: qa.id, paso: "Revisar el cambio antes de probarlo", inicio: qa.inicio, fin: new Date().toISOString(), modelo: qa.modelo, estado: "error", detalle };
        const prog = [...(c.progreso || []), { ...paso, estado: "hecho", detalle: recortar(r.json.resumen || "", 600) }, pasoQa];
        await anotar(fs, dev, "devueltoQA", r.modeloId).catch(() => {});
        await registrarLeccion(fs, { puesto: dev, texto: qa.problemas[0], origen: `QA (${qa.nombre})`, ref: c.id, pedido: c.pedido }).catch(() => {});
        if (vueltas + 1 >= await maxVueltasDe(fs)) {
            await fs.set(`Propuestas/${c.id}`, { estado: "cambio_error", error: detalle, cambios, progreso: prog, actualizadaEn: new Date() });
            await estadoDev(fs, "error", "QA no aprobó el cambio", dev);
            return { libre: true, error: detalle };
        }
        // Cada N devoluciones de QA entra el jefe del área: decide si el problema es el cambio, el plan o lo que pide QA.
        const { intervenirCada } = reglaJefes(await fs.get("Oficina/config").catch(() => null));
        const jefeRevisa = intervenirCada > 0 && (vueltas + 1) % intervenirCada === 0;
        await fs.set(`Propuestas/${c.id}`, { ultimoError: detalle, cambios, vueltas: vueltas + 1, fallosEtapa: 0, progreso: prog, jefeRevisa, actualizadaEn: new Date() });
        return { reintento: vueltas + 1, qa: qa.problemas, jefeRevisa };
    }
    const pasoQaOk = qa && qa.aprobado ? [{ rol: "qa", agente: qa.nombre, agenteId: qa.id, paso: "Revisar el cambio antes de probarlo", inicio: qa.inicio, fin: new Date().toISOString(), modelo: qa.modelo, estado: "hecho", detalle: recortar(qa.nota || "Aprobado", 400) }] : [];
    let rama, extra = {}, revRepo = null;
    if (dest.id === "repo") {
        rama = `oficina/repo-${c.id}`;
        const commit = await crearRamaWeb(env, rama, base, aplicarCambios(cambios, textos), `Oficina (${dev.nombre}): ${recortar(r.json.resumen || c.pedido, 120)}`, dest.repo);
        extra = { commitRama: commit, base, pruebaDesde: new Date() };
        revRepo = await revisarRamaWeb(env, rama, dest);
        if (!revRepo.adelante && !revRepo.problemas.length) revRepo.problemas.push("La rama no cambia nada frente a " + dest.cfg.rama + ".");
    } else if (dest.id === "web") {
        rama = `oficina/seo-${c.id}`;
        const commit = await crearRamaWeb(env, rama, base, conBom(aplicarCambios(cambios, textos), textos), `SEO (oficina): ${recortar(r.json.resumen || c.pedido, 120)}`);
        extra = { commitRama: commit, base, pruebaDesde: new Date() };
    } else {
        rama = `oficina/cambio-${c.id}`;
        const muestra = cambios.some(x => ARCHIVOS_MUESTRA.has(x.archivo)) ? await piezaDeMuestra(fs, c).catch(() => null) : null;
        await despachar(env, "oficina-cambio-probar", { id: c.id, rama, cambios }, muestra);
    }
    const progreso = [...(c.progreso || []), { ...paso, estado: "hecho", detalle: recortar(r.json.resumen || "", 600) }, ...pasoQaOk,
        { rol: "github", agente: "GitHub", paso: dest.id === "web" ? "Armar la página y auditar el SEO en una rama aparte" : dest.id === "repo" ? `Crear la rama ${rama} en ${dest.repo} y revisar los cambios` : "Probar en una rama aparte", estado: "trabajando", inicio: new Date().toISOString() }];
    await fs.set(`Propuestas/${c.id}`, { estado: "cambio_probando", archivos, resumen: recortar(r.json.resumen || "", 1200), pruebas: recortar(r.json.pruebas || "", 600), cambios, rama, ...extra, ultimoError: "", saltarQA: "", progreso,
        autor: { agenteId: dev.id, puesto: puestoDe(dev), modelo: r.modeloId || "" },
        revisorQA: qa?.aprobado ? qa.id : "", revisorPuesto: qa?.aprobado ? qa.puesto : "", actualizadaEn: new Date() });
    await estadoDev(fs, "trabajando", "Probando el cambio en GitHub…", dev);
    if (revRepo) {
        // Un repositorio de afuera no tiene pruebas automáticas aquí: la revisión es el diff contra la rama y lo que el dueño ve antes de aprobar.
        await cambioProbado(env, { id: c.id, ok: !revRepo.problemas.length, rama, diff: revRepo.diff,
            salida: revRepo.problemas.length ? revRepo.problemas.join("\n") : `Este repositorio no tiene pruebas automáticas en la oficina: revisa el cambio antes de aprobar. La rama ${rama} se compara con ${dest.cfg.rama}.` }, fs);
    }
    return { libre: true, rama, cambios: cambios.length };
}

/**
 * Una prueba "nueva" (buscar vacío) en un archivo de pruebas que YA existe en main se agrega al final del archivo,
 * en vez de rechazarla: el modelo repetía el mismo intento y la tarea se perdía («ese archivo ya existe»).
 * Se expresa como buscar = el archivo completo, así GitHub lo aplica igual que cualquier otro cambio.
 */
/**
 * El error más común de los modelos gratis: el "buscar" no coincide letra por letra (otra sangría, espacios de más,
 * saltos de línea distintos). Si ignorando solo los espacios aparece UNA vez en el archivo, se usa el texto real
 * del archivo; y si la sangría venía corrida, se corrige igual en el "reemplazar" (en Python la sangría importa).
 */
export function ajustarBuscar(cambios, textos = {}) {
    const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sangria = (l) => (l.match(/^[ \t]*/) || [""])[0].replace(/\t/g, "    ").length;
    return cambios.map(x => {
        const texto = textos[x.archivo];
        if (texto === undefined || !x.buscar || texto.split(x.buscar).length === 2) return x;
        const fichas = x.buscar.trim().split(/\s+/).filter(Boolean);
        if (!fichas.length || fichas.length > 400) return x;
        const halladas = [...texto.matchAll(new RegExp(fichas.map(esc).join("\\s+"), "g"))];
        if (halladas.length !== 1) return x;
        const real = halladas[0][0];
        const lb = x.buscar.replace(/^\s*\n/, "").split("\n"), lr = real.split("\n");
        let reemplazar = x.reemplazar;
        // Lo que el "buscar" traía antes de su primera palabra (sangría) se quita también del principio del "reemplazar".
        const prefijo = (x.buscar.replace(/^\s*\n/, "").match(/^[ \t]*/) || [""])[0];
        if (prefijo && reemplazar.startsWith(prefijo)) reemplazar = reemplazar.slice(prefijo.length);
        if (lb.length > 1 && lr.length > 1) {
            const delta = sangria(lr[1]) - sangria(lb[1]);
            if (delta) reemplazar = reemplazar.split("\n").map((l, i) => i === 0 || !l.trim() ? l : delta > 0 ? " ".repeat(delta) + l : l.replace(new RegExp(`^ {0,${-delta}}`), "")).join("\n");
        }
        return { ...x, buscar: real, reemplazar, ajustado: true };
    });
}

/**
 * En las vistas Razor (.cshtml) un @ suelto es código: el JSON-LD necesita "@@context", "@@type"… La SEO lo
 * olvidaba una y otra vez y GitHub rechazaba el cambio. Se escapa solo, y si su "buscar" trae "@context" donde el
 * archivo tiene "@@context", se usa el texto real del archivo.
 */
export function escaparRazor(cambios, textos = {}) {
    const escapar = (t) => String(t).replace(/(["'])@(?!@)([A-Za-z]\w*)\1/g, "$1@@$2$1");
    return cambios.map(x => {
        if (!/\.cshtml$/i.test(x.archivo)) return x;
        const texto = textos[x.archivo];
        const buscar = texto !== undefined && x.buscar && !texto.includes(x.buscar) && texto.includes(escapar(x.buscar)) ? escapar(x.buscar) : x.buscar;
        return { ...x, buscar, reemplazar: escapar(x.reemplazar) };
    });
}

export function agregarAlFinal(cambios, textos, dest = DESTINOS.contenido) {
    return cambios.map(x => {
        const actual = textos[x.archivo];
        if (dest.id !== "contenido" || x.buscar || actual === undefined || !dest.nuevo(x.archivo) || !x.reemplazar.trim()) return x;
        if (actual.includes(x.reemplazar.trim())) return x;   // ya está: que lo marque revisarCambios
        return { ...x, buscar: actual, reemplazar: actual.replace(/\s*$/, "") + "\n\n\n" + x.reemplazar.replace(/^\s+/, "") + (x.reemplazar.endsWith("\n") ? "" : "\n") };
    });
}

const autorDe = (c) => ({ id: c.autor.agenteId, puesto: c.autor.puesto || "" });
const qaDe = (c) => ({ id: c.revisorQA, puesto: c.revisorPuesto || "" });

/** Resultado de GitHub en la hoja de vida: el autor acierta o falla; QA acierta si lo que aprobó pasó. */
async function anotarPrueba(fs, c, ok, salida) {
    if (!c.autor?.agenteId || c.estado !== "cambio_probando") return;   // un aviso repetido de GitHub no cuenta dos veces
    const dest = destinoDe(c);
    await anotar(fs, autorDe(c), ok ? "acierto" : "falloPruebas", c.autor.modelo);
    if (c.revisorQA) await anotar(fs, qaDe(c), ok ? "qaAcierto" : "qaFallo");
    if (ok) return;
    const linea = lineaDeError(salida);
    if (!linea) return;
    await registrarLeccion(fs, { puesto: autorDe(c), texto: `Un cambio tuyo hizo fallar las pruebas: ${linea}`, origen: "pruebas de GitHub", ref: c.id, pedido: c.pedido });
    if (c.revisorQA) await registrarLeccion(fs, { puesto: qaDe(c), texto: `Dejaste pasar un cambio que falló en las pruebas: ${linea}`, origen: "pruebas de GitHub", ref: c.id, pedido: c.pedido });
}

/** El agente QA del área de IT (rol «QA» o «tester»); el revisor de contenido (Tomás) no cuenta. */
const esQa = (a) => /\bqa\b|tester/i.test(a.rol || "") && !esDev(a) && !esSeo(a);

/**
 * QA revisa el cambio del desarrollador contra el pedido, sin ejecutarlo: lo que se sale del pedido, lo que
 * puede romper lo que hoy funciona (detener un script, borrar o debilitar pruebas, cambiar valores por defecto).
 * Si el modelo falla, no bloquea: las pruebas de GitHub siguen siendo la red de seguridad.
 */
export async function revisionQA(env, fs, c, cambios, resumen, textos) {
    const qa = (await fs.list("Agentes").catch(() => [])).filter(a => a.activo !== false).find(esQa);
    if (!qa) return null;
    const inicio = new Date().toISOString();
    await estadoDev(fs, "trabajando", "Revisando el cambio de código…", qa).catch(() => {});
    const diff = cambios.map((x, i) => {
        const antes = x.buscar && x.buscar === textos[x.archivo] ? "(archivo completo; solo se agrega al final)" : x.buscar;
        return `--- Cambio ${i + 1}: ${x.archivo}\nANTES:\n${recortar(antes || "(archivo nuevo)", 2500)}\nDESPUÉS:\n${recortar(x.buscar && x.buscar === textos[x.archivo] ? x.reemplazar.slice(x.buscar.length) : x.reemplazar, 2500)}`;
    }).join("\n\n").slice(0, 14000);
    const config = (await fs.get("Oficina/config")) || {};
    const aprendido = await memoria(fs, qa);
    const r = await chatConCadena(env, {
        modelos: cadena(qa).slice(0, 2).map(id => ({ id, limiteDia: limiteDe(config, id) })),
        sistema: `${qa.prompt || ""}\n\n${instruccionesArea(config, qa)}\n\nEres QA de los scripts de jdt-contenido (Reels y banners). Revisas un cambio de código ANTES de probarlo. Recházalo solo por problemas reales:
- hace algo que el pedido no pidió, o no hace lo que pidió;
- puede detener un script (raise, SystemExit, assert) con datos que hoy funcionan, en vez de ajustar el valor;
- borra, debilita o cambia lo que esperan las pruebas existentes para poder pasar;
- cambia valores por defecto o parámetros de calidad sin que el pedido lo diga;
- toca archivos que no tienen que ver con el pedido.
No rechaces por estilo ni por gustos. Si el pedido nombra un valor o un cambio concreto (p. ej. «noise_scale 0.4»), hacerlo NO es un motivo de rechazo: es lo que se pidió. Y si por eso una prueba que esperaba el valor viejo se actualiza al valor nuevo, tampoco: eso no es debilitarla. «Podría fallar si…» sin una razón concreta en el código tampoco es motivo.
${aprendido ? aprendido + "\n" : ""} Respondes SOLO JSON: {"aprobado": true|false, "problemas": ["concretos, máx. 4"], "nota": "una línea para el dueño"}`.trim(),
        mensajes: [{ role: "user", content: `Pedido del dueño: ${c.pedido}\n${c.plan ? `Plan acordado: ${c.plan}\n` : ""}Resumen del desarrollador: ${resumen}\n\nCambios propuestos:\n${diff}` }],
        json: true, claves: ["aprobado", "problemas"], limiteMs: 90000, agente: qa.id, prioridad: "normal", maxLlamadas: MAX_LLAMADAS_TURNO
    });
    const d = leerJSON(r.texto);
    const problemas = (Array.isArray(d.problemas) ? d.problemas : []).map(x => recortar(String(x), 300)).filter(Boolean).slice(0, 4);
    const aprobado = d.aprobado !== false || !problemas.length;
    await estadoDev(fs, "libre", aprobado ? "Cambio revisado: pasa a pruebas" : "Devolví un cambio al desarrollador", qa).catch(() => {});
    return { id: qa.id, puesto: puestoDe(qa), nombre: qa.nombre, modelo: r.modelo, inicio, aprobado, problemas, nota: d.nota || "" };
}

/** Lo mismo que revisa GitHub antes de aplicar, para no gastar una ejecución en un cambio que no encaja. */
export function revisarCambios(cambios, textos, dest = DESTINOS.contenido) {
    const problemas = [];
    if (!cambios.length) problemas.push("No propusiste ningún cambio.");
    for (const [i, x] of cambios.entries()) {
        const n = `Cambio ${i + 1} (${x.archivo || "sin archivo"})`;
        if (!dest.permitido(x.archivo)) { problemas.push(`${n}: ese archivo no se puede tocar.`); continue; }
        if (!x.buscar) {
            if (!dest.nuevo(x.archivo)) problemas.push(dest.id === "web" ? `${n}: "buscar" vacío solo sirve para crear páginas nuevas JDTTechnologies/wwwroot/<slug>/index.html.` : dest.id === "repo" ? `${n}: "buscar" vacío solo sirve para crear un archivo que NO existe todavía (ese ya existe o está fuera de las rutas permitidas).` : `${n}: "buscar" vacío solo sirve para crear pruebas en tests/.`);
            else if (Object.hasOwn(textos, x.archivo)) problemas.push(`${n}: ese archivo ya existe; edítalo con un "buscar".`);
            continue;
        }
        const texto = textos[x.archivo];
        if (texto === undefined) { problemas.push(`${n}: no leíste ese archivo; agrégalo al plan.`); continue; }
        const veces = texto.split(x.buscar).length - 1;
        if (veces !== 1) problemas.push(`${n}: el texto de "buscar" aparece ${veces} veces; debe aparecer exactamente una (cópialo tal cual, con sus espacios).` + (veces === 0 ? pista(texto, x.buscar) : " Agrega líneas vecinas para que sea único."));
        if (x.buscar === x.reemplazar) problemas.push(`${n}: "buscar" y "reemplazar" son iguales.`);
    }
    // En la página, además: el resultado final de cada archivo debe seguir siendo solo SEO (mismas reglas que GitHub).
    if (dest.id === "web" && !problemas.length) {
        try {
            const finales = aplicarCambios(cambios, textos);
            for (const [a, t] of Object.entries(finales)) {
                const { agregadas, quitadas } = diferencias(textos[a] || "", t);
                problemas.push(...revisarLineasSeo(a, agregadas, quitadas));
            }
        } catch (err) { problemas.push(err.message); }
    }
    return problemas;
}

/** Para la página: las líneas enormes (trazos SVG, datos) se resumen; no son SEO y comerían todo el contexto. */
export function compactar(texto, max = 400) {
    return String(texto).split("\n").map((l, i) => l.length > max ? `${l.match(/^\s*/)[0]}⟪línea ${i + 1}: ${l.trim().slice(0, 40)}… (${l.length} caracteres, no editable)⟫` : l).join("\n");
}

/** Aplica los cambios en orden y devuelve el texto final de cada archivo tocado. */
export function aplicarCambios(cambios, textos) {
    const finales = {};
    for (const [i, x] of cambios.entries()) {
        if (!x.buscar) { finales[x.archivo] = x.reemplazar; continue; }
        const actual = finales[x.archivo] ?? textos[x.archivo] ?? "";
        const partes = actual.split(x.buscar);
        if (partes.length !== 2) throw new Error(`Cambio ${i + 1} (${x.archivo}): después de los cambios anteriores, su "buscar" aparece ${partes.length - 1} veces; júntalos en un solo cambio.`);
        finales[x.archivo] = partes.join(x.reemplazar);
    }
    return finales;
}

/* ---------- Leer el código real ---------- */
async function leerTodos(dest = DESTINOS.contenido, env = null, consulta = "") {
    if (dest.id === "repo") {
        // Un repositorio puede tener cientos de archivos y el worker tiene pocas peticiones: se leen los que el pedido nombra
        // o cuya ruta comparte palabras con él (máx. 10).
        const palabras = [...new Set((sinTilde(String(consulta).toLowerCase()).match(/[a-z]{4,}/g) || []).filter(w => !VACIAS.has(w)))];
        const puntos = Object.keys(dest.archivos).map(a => ({ a, n: (archivoNombrado(a, consulta) ? 100 : 0) + palabras.filter(w => sinTilde(a.toLowerCase()).includes(w)).length }));
        const elegidos = puntos.filter(x => x.n > 0).sort((x, y) => y.n - x.n).slice(0, 10).map(x => x.a);
        const pares = await Promise.all(elegidos.map(async a => { try { return [a, (await leerRepo(env, dest.repo, dest.cfg.rama, a)) || ""]; } catch { return [a, ""]; } }));
        return Object.fromEntries(pares);
    }
    const raiz = dest.id === "web" ? RAW_WEB("main") : RAW;
    const pares = await Promise.all(Object.keys(dest.archivos).map(async a => {
        try { const r = await fetch(raiz + a); return [a, r.ok ? await r.text() : ""]; } catch { return [a, ""]; }
    }));
    return Object.fromEntries(pares);
}
const VACIAS = new Set("que los las del con por una para mas más como este esta esto pero sus son hay sin sobre entre cuando donde todo toda todos cada debe hace hacer tiene ser están esta está desde hasta muy también tambien porque archivo archivos script scripts codigo código cambio cambios agrega agregar ajusta ajustar revisar revisa equipo dueño jdt contenido the and for with".split(" "));
const sinTilde = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** Funciones de cada archivo + las líneas que comparten palabras con el pedido (archivo:línea). */
export function mapaCodigo(textos, consulta) {
    const palabras = [...new Set((sinTilde(String(consulta).toLowerCase()).match(/[a-z]{3,}|\d{2,}/g) || []).filter(w => !VACIAS.has(w)))].slice(0, 30);
    const funciones = [], filas = [], cuenta = Object.fromEntries(palabras.map(w => [w, 0]));
    for (const [a, t] of Object.entries(textos)) {
        if (!t) continue;
        const defs = /\.(cshtml|html)$/.test(a)
            ? [...t.matchAll(/<(title|h1|h2)\b[^>]*>([\s\S]{1,90}?)<\/\1>/gi)].map(m => `${m[1]}: ${m[2].replace(/<[^>]+>|\s+/g, " ").trim()}`)
            : [...t.matchAll(/^(?:def|class) (\w+)/gm)].map(m => m[1]);
        funciones.push(`- ${a} (${t.split("\n").length} líneas): ${defs.slice(0, 60).join(/\.(cshtml|html)$/.test(a) ? " | " : ", ")}${defs.length > 60 ? "…" : ""}`);
        t.split("\n").forEach((l, i) => {
            if (!l.trim()) return;
            // Palabras completas (también partes de nombres_con_guion_bajo); con 6+ letras basta la misma raíz.
            const fichas = sinTilde(l.toLowerCase()).match(/[a-z]+|\d+/g) || [];
            const ws = palabras.filter(w => fichas.some(f => f === w || (w.length >= 6 && f.length >= 6 && f.slice(0, 6) === w.slice(0, 6))));
            ws.forEach(w => cuenta[w]++);
            if (ws.length) filas.push({ ws, txt: `${a}:${i + 1}: ${l.trim().slice(0, 150)}` });
        });
    }
    // Las palabras raras pesan más que las que salen en todas partes (p. ej. "24" o "voz").
    const hallazgos = filas.map(f => ({ ...f, n: f.ws.reduce((x, w) => x + 1 / Math.log(2 + cuenta[w]), 0) }));
    hallazgos.sort((x, y) => y.n - x.n);
    return `Funciones o encabezados de cada archivo (código real de main):\n${funciones.join("\n")}\n\nLíneas que coinciden con el pedido (archivo:línea):\n${hallazgos.slice(0, 45).map(h => h.txt).join("\n") || "(ninguna: lo que pide puede no existir todavía)"}`;
}
function lineasDe(mapa, archivos) {
    return mapa.split("\n").filter(l => archivos.some(a => l.startsWith(a + ":"))).join("\n");
}
/** Cuando "buscar" no aparece: le muestra lo más parecido que sí hay en el archivo. */
export function pista(texto, buscar) {
    const ref = buscar.split("\n").map(l => l.trim()).filter(l => l.length > 3);
    const fichas = (l) => new Set(sinTilde(l.toLowerCase()).match(/[a-z_]{3,}|\d+/g) || []);
    const lineas = texto.split("\n");
    let mejor = -1, puntos = 0;
    for (const r of ref.slice(0, 3)) {
        const f = fichas(r);
        if (!f.size) continue;
        lineas.forEach((l, i) => {
            const g = fichas(l); let n = 0;
            f.forEach(w => { if (g.has(w)) n++; });
            const p = n / f.size;
            if (p > puntos) { puntos = p; mejor = i; }
        });
    }
    if (mejor < 0 || puntos < 0.5) return " Eso no parece existir en el archivo: no lo inventes; ajusta el cambio al código que sí está (o explícalo en el resumen si no hay nada que tocar).";
    const ini = Math.max(0, mejor - 3), fin = Math.min(lineas.length, mejor + 6);
    return ` Lo más parecido que sí hay (líneas ${ini + 1}-${fin}); si es eso, cópialo tal cual:\n${lineas.slice(ini, fin).join("\n")}`;
}

/** Botón «Probar acceso» de la página: ¿el token del worker llega a este repositorio y a esta rama? ¿puede escribir? */
export async function probarRepo(env, { repo, rama = "main" }) {
    repo = String(repo || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    rama = String(rama || "main").trim();
    if (!REPO_VALIDO.test(repo)) throw conEstado("Escribe el repositorio como dueño/nombre, por ejemplo Douglis2005-dev/mi-repo.", 400);
    if (!RAMA_VALIDA.test(rama)) throw conEstado("El nombre de la rama no es válido.", 400);
    if (!env.GITHUB_TOKEN) return { ok: false, mensaje: "Falta el secreto GITHUB_TOKEN en el worker: agrégalo en Cloudflare (Variables y secretos)." };
    const info = await gh(env, "GET", "", undefined, repo).catch(err => ({ error: err }));
    if (info.error) return { ok: false, mensaje: `El token no llega a ${repo}: ${info.error.message}` };
    const puedeEscribir = info.permissions ? !!(info.permissions.push || info.permissions.admin) : null;
    const r = await gh(env, "GET", `/branches/${rutaRef(rama)}`, undefined, repo).catch(err => ({ error: err }));
    if (r.error) return { ok: false, mensaje: `Se ve el repositorio, pero no la rama «${rama}»: ${r.error.message}`, privado: !!info.private };
    return { ok: puedeEscribir !== false, privado: !!info.private, puedeEscribir, ramaPorDefecto: info.default_branch || "",
        mensaje: puedeEscribir === false ? `El token ve ${repo} pero solo puede leer: debe tener Contents de lectura y escritura para crear ramas.`
            : `Acceso correcto a ${repo} (${info.private ? "privado" : "público"}), rama ${rama}${puedeEscribir ? ", con permiso de escritura" : ""}.` };
}

/** Vigilante (cada 5 min): cambios que GitHub no devolvió. */
export async function vigilarDesarrollo(fs) {
    const colgados = [];
    {
        for (const c of await propuestasEn(fs, ["cambio_probando", "cambio_aplicando"], 20).catch(() => [])) {
            if (minutosDesde(c.actualizadaEn) < MIN_COLGADO_GITHUB) continue;
            const motivo = c.destino === "repo" ? `La revisión del cambio en ${c.repoCfg?.repo || "el repositorio"} no terminó en ${MIN_COLGADO_GITHUB} minutos. Dale «Reintentar».` : `GitHub Actions no respondió en ${MIN_COLGADO_GITHUB} minutos (revisa el flujo ${c.destino === "web" ? "oficina-seo en JDTTechnologies" : (c.tipoTarea === "muestra" ? "oficina-render" : "oficina-cambio") + " en jdt-contenido"}).`;
            await fs.set(`Propuestas/${c.id}`, { estado: "cambio_error", error: motivo, progreso: avance(c, { cerrar: { estado: "error", detalle: motivo } }), actualizadaEn: new Date() }).catch(() => {});
            colgados.push(c.id);
        }
    }
    return colgados;
}

/** Una vez por semana (lunes 10 a. m. de Bogotá), si está activo en Oficina/config.desarrollo. */
export async function revisarTendencias(env, fs) {
    const b = new Date(Date.now() - 5 * 3600 * 1000);
    const config = (await fs.get("Oficina/config")) || {};
    const cfg = { tendencias: true, dia: 1, hora: 10, ...(config.desarrollo || {}) };
    if (!cfg.tendencias || b.getUTCDay() !== Number(cfg.dia) || b.getUTCHours() !== Number(cfg.hora)) return null;
    const semana = b.toISOString().slice(0, 10);
    const d = (await fs.get("Oficina/desarrollo")) || {};
    if (d.tendencias === semana) return null;
    await fs.set("Oficina/desarrollo", { tendencias: semana });
    return pedirCambio(env, { origen: "tendencias", pedido: "Revisión semanal: ¿falta alguna plantilla de moda (estilo de banner o recurso de video) en los scripts?" }, fs);
}

/* ============================================
   Página web (área de IT): ramas por la API de GitHub, sin secretos en Actions
   ============================================ */
async function gh(env, metodo, ruta, cuerpo, repo = REPO_WEB) {
    if (!env.GITHUB_TOKEN) throw new Error("Falta el secreto GITHUB_TOKEN en el worker");
    const r = await fetch(`https://api.github.com/repos/${repo}${ruta}`, {
        method: metodo,
        headers: cabecerasGh(env),
        body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    if (r.status === 204) return null;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
        const acceso = [401, 403, 404].includes(r.status) ? (repo === REPO_WEB ? " Revisa que el token del worker (GITHUB_TOKEN) tenga acceso al repositorio JDTTechnologies: Contents de lectura y escritura, y Actions de lectura." : AYUDA_TOKEN(repo)) : "";
        throw conEstado(`GitHub respondió ${r.status} en ${ruta.split("?")[0]}: ${data.message || ""}.${acceso}`, r.status === 409 ? 409 : 502);
    }
    return data;
}

async function shaMain(env, dest = null) { return (await gh(env, "GET", `/git/ref/heads/${rutaRef(dest?.id === "repo" ? dest.cfg.rama : "main")}`, undefined, dest?.repo || REPO_WEB)).object.sha; }

/** Crea (o reescribe) la rama con los archivos finales, encima del commit de main que se leyó. */
async function crearRamaWeb(env, rama, base, finales, mensaje, repo = REPO_WEB) {
    const padre = await gh(env, "GET", `/git/commits/${base}`, undefined, repo);
    const arbol = await gh(env, "POST", "/git/trees", {
        base_tree: padre.tree.sha,
        tree: Object.entries(finales).map(([path, content]) => ({ path, mode: "100644", type: "blob", content }))
    }, repo);
    const commit = await gh(env, "POST", "/git/commits", { message: mensaje, tree: arbol.sha, parents: [base] }, repo);
    try { await gh(env, "POST", "/git/refs", { ref: `refs/heads/${rama}`, sha: commit.sha }, repo); }
    catch (err) {
        if (!/Reference already exists|422/.test(err.message)) throw err;
        await gh(env, "PATCH", `/git/refs/heads/${rutaRef(rama)}`, { sha: commit.sha, force: true }, repo);
    }
    return commit.sha;
}

async function borrarRama(env, c) {
    if (!c.rama) return;
    if (c.destino === "web") { await gh(env, "DELETE", `/git/refs/heads/${c.rama}`).catch(() => {}); return; }
    if (c.destino === "repo") { await gh(env, "DELETE", `/git/refs/heads/${rutaRef(c.rama)}`, undefined, c.repoCfg?.repo).catch(() => {}); return; }
    await despachar(env, "oficina-cambio-aplicar", { id: c.id, modo: "borrar", rama: c.rama });
}

/** Devuelve el BOM a los archivos que lo tenían, para que guardar no cambie esa primera línea. */
export function conBom(finales, textos) {
    for (const a of textos.__bom || []) if (typeof finales[a] === "string" && !finales[a].startsWith("\uFEFF")) finales[a] = "\uFEFF" + finales[a];
    return finales;
}

/** Líneas + y - de un parche de GitHub (sin las cabeceras). */
export function lineasParche(patch = "") {
    const agregadas = [], quitadas = [];
    for (const l of String(patch).split("\n")) {
        if (l.startsWith("+++") || l.startsWith("---") || l.startsWith("@@")) continue;
        if (l.startsWith("+")) agregadas.push(l.slice(1)); else if (l.startsWith("-")) quitadas.push(l.slice(1));
    }
    // Una línea que solo cambió por el BOM (o que se quitó y se volvió a poner igual) no es un cambio real.
    const sinBom = (x) => x.replace(/^\uFEFF/, "");
    const cuenta = new Map();
    for (const x of quitadas) cuenta.set(sinBom(x), (cuenta.get(sinBom(x)) || 0) + 1);
    const nuevas = [];
    for (const x of agregadas) { const k = sinBom(x), n = cuenta.get(k) || 0; if (n > 0) cuenta.set(k, n - 1); else nuevas.push(k); }
    const viejas = [];
    for (const [k, n] of cuenta) for (let i = 0; i < n; i++) viejas.push(k);
    return { agregadas: nuevas.filter(x => x.trim()), quitadas: viejas.filter(x => x.trim()) };
}

/** Tercera guarda: lo que de verdad cambió la rama frente a main. */
async function revisarRamaWeb(env, rama, dest = DESTINOS.web) {
    const repo = dest.repo || REPO_WEB, baseRama = dest.id === "repo" ? dest.cfg.rama : "main";
    const cmp = await gh(env, "GET", `/compare/${rutaRef(baseRama)}...${rutaRef(rama)}`, undefined, repo);
    const problemas = [];
    for (const f of cmp.files || []) {
        if (f.status === "removed") { problemas.push(`${f.filename}: la rama lo borra.`); continue; }
        if (!dest.permitido(f.filename)) { problemas.push(`${f.filename}: fuera de lo que este agente puede tocar.`); continue; }
        if (f.patch) { if (dest.id === "web") { const { agregadas, quitadas } = lineasParche(f.patch); problemas.push(...revisarLineasSeo(f.filename, agregadas, quitadas)); } }
        else if (f.changes > 0) problemas.push(`${f.filename}: GitHub no mostró el cambio (muy grande); no se puede revisar.`);
    }
    const diff = (cmp.files || []).map(f => `diff --git a/${f.filename} b/${f.filename}\n${f.patch || "(sin vista del cambio)"}`).join("\n");
    return { problemas, diff, adelante: cmp.ahead_by || 0, atras: cmp.behind_by || 0 };
}

/** El dueño aprobó: merge a main (Cloudflare publica solo) y se borra la rama. */
async function aplicarWeb(env, fs, c, quien) {
    const ahora = new Date();
    const dest = destinoDe(c), esRepo = dest.id === "repo", baseRama = esRepo ? dest.cfg.rama : "main", repo = dest.repo || REPO_WEB;
    const { problemas, adelante } = await revisarRamaWeb(env, c.rama, dest);
    if (problemas.length || !adelante) {
        const motivo = problemas.length ? "La rama no pasó la revisión final: " + problemas.join(" ") : `La rama ya no tiene cambios frente a ${baseRama}.`;
        await fs.set(`Propuestas/${c.id}`, { estado: "cambio_error", error: recortar(motivo, 1500), progreso: avance(c, { cerrar: { rol: "dueño", estado: "error", detalle: recortar(motivo, 600) } }), actualizadaEn: ahora });
        throw conEstado(motivo, 409);
    }
    let sha = "";
    try {
        const r = await gh(env, "POST", "/merges", { base: baseRama, head: c.rama, commit_message: `${esRepo ? "Oficina" : "SEO (oficina)"}: ${recortar(c.resumen || c.pedido || "", 100)}\n\nCambio ${c.id}, aprobado por ${quien || "el dueño"}.` }, repo);
        sha = r?.sha || "";
    } catch (err) {
        if (err.status === 409) throw conEstado(`El cambio choca con algo que entró a ${baseRama} después. Dale «Reintentar» para que lo rehaga sobre la versión actual.`, 409);
        throw err;
    }
    await gh(env, "DELETE", `/git/refs/heads/${rutaRef(c.rama)}`, undefined, repo).catch(() => {});
    const progreso = avance({ ...c, progreso: avance(c, { cerrar: { rol: "dueño", estado: "hecho", detalle: "Aprobado" } }) }, {
        agregar: [{ rol: "github", agente: "GitHub", paso: esRepo ? `Pasar a ${baseRama} de ${repo}` : "Pasar a main (Cloudflare publica la página)", estado: "hecho", fin: new Date().toISOString(), detalle: sha ? `En ${baseRama} (${sha.slice(0, 7)}).${esRepo ? "" : " Cloudflare la publica en unos minutos."}` : `Ya estaba en ${baseRama}.` }] });
    await fs.set(`Propuestas/${c.id}`, { estado: "cambio_aplicado", commit: sha, aprobadaPor: quien, aprobadaEn: ahora, aplicadoEn: ahora, progreso, actualizadaEn: ahora });
    await estadoTrasDecision(fs, c, esRepo ? "Cambio aplicado en el repositorio" : "Cambio publicado en la página");
    return { estado: "cambio_aplicado", commit: sha };
}

/** Cada 2 minutos: lee el resultado de la prueba SEO en GitHub Actions para las ramas que esperan. */
export async function revisarPruebasWeb(env, fs = firestore(env), abiertos = null) {
    const pendientes = (abiertos ? abiertos.filter(x => x.estado === "cambio_probando") : await fs.where("Propuestas", "estado", "cambio_probando", 10).catch(() => [])).filter(c => c.destino === "web" && c.commitRama);
    const hechos = [];
    for (const c of pendientes.slice(0, 2)) {
        try {
            const runs = (await gh(env, "GET", `/actions/runs?head_sha=${c.commitRama}&per_page=5`)).workflow_runs || [];
            const run = runs.find(r => /oficina-seo\.yml$/.test(r.path || "")) || runs.find(r => /SEO/i.test(r.name || ""));
            if (!run) {
                if (minutosDesde(c.pruebaDesde || c.actualizadaEn) > 15) {
                    await cambioProbado(env, { id: c.id, ok: false, salida: "GitHub no arrancó la prueba SEO en 15 minutos. Revisa que .github/workflows/oficina-seo.yml esté en main de JDTTechnologies y que Actions esté activo.", rama: c.rama }, fs, true);
                    hechos.push({ id: c.id, sinFlujo: true });
                }
                continue;
            }
            if (run.status !== "completed") continue;
            const jobs = (await gh(env, "GET", `/actions/runs/${run.id}/jobs`)).jobs || [];
            const notas = [];
            for (const j of jobs.slice(0, 2)) {
                for (const a of (await gh(env, "GET", `/check-runs/${j.id}/annotations?per_page=50`).catch(() => [])) || []) {
                    if (/^Process completed with exit code/.test(a.message || "")) continue;
                    notas.push(`${a.annotation_level === "failure" ? "ERROR" : "Aviso"}: ${a.message}`);
                }
            }
            const ok = run.conclusion === "success";
            const salida = notas.join("\n") || (ok ? "La página se armó y pasó la auditoría SEO sin avisos." : `La prueba terminó en «${run.conclusion}» sin detalle; revisa la ejecución.`);
            let diff = "";
            if (ok) {
                const r = await revisarRamaWeb(env, c.rama);
                diff = r.diff;
                if (r.problemas.length) { await cambioProbado(env, { id: c.id, ok: false, salida: r.problemas.join("\n"), rama: c.rama, ejecucion: run.html_url }, fs); continue; }
            }
            await cambioProbado(env, { id: c.id, ok, salida, diff, rama: c.rama, ejecucion: run.html_url }, fs);
            hechos.push({ id: c.id, ok });
        } catch (err) { hechos.push({ id: c.id, error: err.message }); }
    }
    return hechos;
}

/* ============================================
   Internos
   ============================================ */
async function cargarAgente(fs, dest = DESTINOS.contenido, preferido = "") {
    const agentes = (await fs.list("Agentes").catch(() => [])).filter(a => a.activo !== false);
    if (dest.id === "repo") return agentes.find(a => a.id === preferido && dest.agente(a)) || agentes.find(dest.agente) || null;
    const fijo = dest.id === "web" ? "seo" : "desarrollador";
    return agentes.find(a => a.id === fijo) || agentes.find(dest.agente) || null;
}

/** Tras aprobar, rechazar o borrar: sigue «te necesita» solo si le queda otro cambio por revisar. */
async function estadoTrasDecision(fs, c, burbuja) {
    const dest = destinoDe(c);
    const quedan = (await fs.where("Propuestas", "estado", "cambio_listo", 10).catch(() => [])).filter(x => x.id !== c.id && destinoDe(x) === dest);
    await estadoDev(fs, quedan.length ? "esperando" : "libre", quedan.length ? `${quedan.length} cambio${quedan.length > 1 ? "s esperan" : " espera"} tu revisión` : burbuja, null, dest);
}

async function estadoDev(fs, estado, burbuja, dev, dest) {
    dev = dev || await cargarAgente(fs, dest);
    if (dev) await fs.set(`Agentes/${dev.id}`, { estado, burbuja: burbuja || "", actualizadoEn: new Date() }).catch(() => {});
}

async function llamar(env, fs, dev, sistema, pedido, claves = []) {
    const config = (await fs.get("Oficina/config")) || {};
    const r = await chatConCadena(env, {
        modelos: (await cadenaOrdenada(fs, dev, cadena(dev))).map(id => ({ id, limiteDia: limiteDe(config, id) })),
        sistema: unirSistema([dev.prompt || "", instruccionesArea(config, dev), await memoria(fs, dev)], sistema),
        mensajes: [{ role: "user", content: pedido }],
        json: true, claves, limiteMs: LIMITE_ETAPA_MS, maxCaracteres: MAX_CODIGO + 20000, noRecortar: true, agente: dev.id, prioridad: "normal", maxLlamadas: MAX_LLAMADAS_TURNO
    });
    return { json: leerJSON(r.texto), modeloId: r.modelo, modelo: r.modelo + (r.intentos?.length ? ` (tras ${r.intentos.length} fallido${r.intentos.length > 1 ? "s" : ""})` : "") };
}

/** La pieza con la que se renderiza la muestra: la propuesta que originó el cambio o la más reciente que tenga guion y banner. */
export async function piezaDeMuestra(fs, c) {
    const sirve = (p) => p && p.clase !== "cambio" && Array.isArray(p.guion?.escenas) && p.guion.escenas.length >= 3 && p.banner?.titulo;
    let p = c.propuestaId ? await fs.get(`Propuestas/${c.propuestaId}`) : null;
    if (!sirve(p)) p = (await fs.list("Propuestas", { orden: "creadaEn desc", limite: 40 })).find(sirve) || null;
    if (!p) return null;
    const m = { slug: "muestra-cambio" };
    for (const k of CAMPOS_MUESTRA) if (p[k] !== undefined) m[k] = p[k];
    m.id = "cambio-" + c.id;
    m.origen = p.id;
    return m;
}

/** URLs de la muestra en la rama oficina-previas (solo rutas de medios válidas). */
export function urlsMuestra(id, resultado = {}, commit = "", carpeta = "cambio-" + id) {
    const raw = (rel) => RUTA_MEDIO.test(String(rel || "")) ? `https://raw.githubusercontent.com/${REPO}/oficina-previas/previas/${carpeta}/${rel}` : "";
    const voz = resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : `voz local${resultado.voz?.voz ? ` (${resultado.voz.voz})` : ""}`;
    return { video: raw(resultado.video), banner: raw(resultado.banner), audio: raw(resultado.audio), voz, duracion: Number(resultado.duracion_s) || null,
        estiloBanner: String(resultado.estilo_banner || "").slice(0, 40), commit: String(commit).slice(0, 40),
        informe: normalizarInforme(resultado.informe, raw) };
}

async function despachar(env, evento, cambio, muestra = null) {
    if (!env.GITHUB_TOKEN) throw new Error("Falta el secreto GITHUB_TOKEN en el worker");
    const r = await fetch(`https://api.github.com/repos/${REPO}/dispatches`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "jdt-oficina", "Content-Type": "application/json" },
        body: JSON.stringify({ event_type: evento, client_payload: muestra ? { cambio, muestra } : { cambio } })
    });
    if (!r.ok) throw new Error(`GitHub no aceptó el envío (${r.status}): ${(await r.text()).slice(0, 200)}`);
}

function avance(c, { cerrar, agregar = [] }) {
    const lista = Array.isArray(c.progreso) ? c.progreso.map(x => ({ ...x })) : [];
    const ahora = new Date().toISOString();
    if (cerrar) {
        const x = [...lista].reverse().find(q => q.estado === "trabajando" && (!cerrar.rol || q.rol === cerrar.rol));
        if (x) Object.assign(x, { estado: cerrar.estado, fin: ahora, detalle: recortar(cerrar.detalle || "", 800) });
    }
    for (const n of agregar) lista.push({ inicio: ahora, estado: "trabajando", ...n });
    return lista.slice(-40);
}
const minutosDesde = (f) => { const t = f ? new Date(f).getTime() : NaN; return Number.isFinite(t) ? (Date.now() - t) / 60000 : Infinity; };
const recortar = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
function conEstado(msg, status) { const e = new Error(msg); e.status = status; return e; }
