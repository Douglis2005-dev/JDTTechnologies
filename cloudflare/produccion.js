/**
 * JDT TECHNOLOGICS — Producción autónoma de la Oficina de agentes.
 *
 * Cada pocas horas (cron del worker) el equipo arma UNA propuesta de Reel + banner sin el dueño, por etapas:
 * el turno de cada minuto hace una sola etapa (una llamada de modelo) para no pasar el límite de peticiones.
 *   Leo (investigador)  -> busca tendencias y temas propios sin usar
 *   Dana (jefa)         -> elige tema, tipo de pieza (mezcla 70/20/10) y tema del banner, y da el brief
 *   Sofi (guionista)    -> guion del Reel en el formato de render_video.py + caption
 *   Mateo (diseñador)   -> banner (consejo guardable) + caption del banner
 *   Tomás (revisor)     -> nota de 1 a 10; si no llega a la mínima (8 por defecto), Sofi/Mateo corrigen hasta lograrla (vueltas configurables)
 * Luego GitHub Actions la valida con las reglas reales de los scripts (oficina-validar); si hay
 * errores el equipo los corrige solo. Validada -> Actions genera voz, video y banner como VISTA PREVIA
 * en la rama oficina-previas (oficina-previa) y queda "pendiente" en la bandeja con el video para verlo.
 * El dueño aprueba -> Actions pasa esos mismos archivos a main de jdt-contenido (oficina-aprobada).
 *
 * Aprendizaje: antes de producir, cada agente recibe su parte de oficina/aprendizaje.json (jdt-contenido:
 * métricas confiables de Instagram y notas del revisor, lo genera aprendizaje.py) y el revisor además ve cómo
 * calificó las propuestas que el dueño aprobó o rechazó. Así cada pieza nueva sale de lo que funcionó y falló.
 *
 * Firestore: Propuestas/{id}, OficinaLecciones/{id}, Oficina/produccion (contador del día).
 */
import { chatConCadena, unirSistema } from "./oficina.js";
import { firestore } from "./firestore.js";
import { memoria, cadenaOrdenada, registrarLeccion, anotar } from "./desempeno.js";
import { muestraLista, pedirCambio, avanzarDesarrollo, vigilarDesarrollo, revisarTendencias, revisarPruebasWeb, propuestasEn } from "./desarrollo.js";
import { atenderPedidos } from "./conversaciones.js";
import { revisarPosicion } from "./posicionamiento.js";
import { avisar } from "./avisos.js";
import { esErrorDeCuota } from "./cuotas.js";
import { ponerEnFila, puedeIrEnFila, tomarDeFila, devolverAFila, reintentarTodas, vaciarFila } from "./fila.js";
import { normalizarInforme, textoInforme, tieneGraves } from "./informe.mjs";
import { VOZ_MIN, VOZ_MAX, REGLAS_FIJAS, largoVoz, pedidoVoz, filtrarPedidos, datosMedidos, planCoherente } from "./reglas-pieza.js";
import { revisarVisual, visualBloquea, erroresVisuales } from "./revisor-visual.js";
import { normalizarReceta, directivaReceta, revisarReceta, huellaReceta, pedidosValidosReceta, PARA_EL_JEFE, DEVUELVE_RECETA, SIS_ANIMADOR_ESTUDIO } from "./estudio.mjs";
import { reglaVariedad, elegirConcepto, conceptoPorId, directivaConcepto, revisarVariedad, huella, elegirComponentes, directivaComponentes, revisarComponentes, huellaComponentes } from "./variedad.mjs";

const REPO_CONTENIDO = "Douglis2005-dev/jdt-contenido";
const RAW = `https://raw.githubusercontent.com/${REPO_CONTENIDO}/main/`;
const MAX_REPARACIONES = 4;   // vueltas de corrección cuando los scripts de GitHub rechazan la pieza
const MAX_MISMO_ERROR = 2;    // si la corrección devuelve exactamente los mismos errores, se corta el bucle
export { largoVoz, pedidoVoz };   // se miden en reglas-pieza.js

const MODELOS_RESPALDO = [
    "gemini:gemini-3.8-flash",
    "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    "groq:openai/gpt-oss-120b"
];

const MEZCLA = {
    util: { meta: 0.7, que: "Contenido que se GUARDA: lista de pasos, señales de alerta, errores comunes o antes/después que el dueño de un negocio aplica hoy. El valor va primero y completo; JDT y UN servicio aparecen al cierre como el atajo. El caption invita a guardar." },
    detras: { meta: 0.2, que: "Cómo trabaja JDT: proceso Analizamos/Desarrollamos/Entregamos, qué preguntamos en la primera reunión, cómo decidimos entre web, app o automatización. Sin inventar clientes, casos ni cifras." },
    venta: { meta: 0.1, que: "Oferta directa de UN servicio para un dolor concreto, con llamado a la acción fuerte." }
};

const ICONOS = ["alerta", "bolsa", "bombilla", "caja", "calendario", "camion", "campana", "candado", "carpeta", "carrito", "casa", "chat", "check", "chispa", "ciclo", "codigo", "cohete", "corazon", "correo", "crecimiento", "datos", "documento", "engranaje", "enlace", "equipo", "equis", "escudo", "estrella", "flecha", "grafica", "lupa", "megafono", "moneda", "nube", "objetivo", "ojo", "pantalla", "papeles", "persona-feliz", "persona-pensando", "persona-sorpresa", "persona-triste", "pin", "pregunta", "rayo", "red", "reloj", "robot", "tabla", "tarjeta", "telefono", "tienda", "usuario", "wifi"];

/** Nombres de escena que ya tiene el motor (render_video.py): reservados, el animador no puede reutilizarlos. Ya no son plantillas disponibles. */
const TIPOS_ESCENA = ["terminal", "notificaciones", "contador", "dividida", "marquesina", "titular", "caos", "flujo", "panel", "lista", "telefono", "chat", "comparar", "conexion", "reloj", "web", "documento", "pasos", "palabras", "libre", "cierre"];
export const MAX_CODIGO_ESCENA = 9000, MAX_CODIGO_TOTAL = 45000;
/** Lee la respuesta del animador: una escena de código por cada escena del guion (menos el cierre, que es la marca fija). */
export function normalizarAnimacion(r, guion) {
    let entradas = Array.isArray(r?.escenas) ? r.escenas : null;
    const originales = Array.isArray(guion?.escenas) ? guion.escenas : [];
    if (!entradas) return { error: "el animador no devolvió la lista de escenas" };
    const animables = originales.filter(e => e?.tipo !== "cierre").length;
    // En una corrección las escenas ya tienen nombre: si el animador devolvió de más (repetidas o versiones viejas),
    // se toma la última que trae cada nombre esperado, en el orden del guion.
    const esperados = originales.filter(e => e?.tipo && e.tipo !== "cierre").map(e => e.tipo);
    if (entradas.length !== animables && esperados.length === animables) {
        const porNombre = new Map(entradas.map(e => [String(e?.nombre || "").trim(), e]));
        const elegidas = esperados.map(n => porNombre.get(n));
        if (elegidas.every(Boolean)) entradas = elegidas;
    }
    if (entradas.length !== animables) return { error: `el animador devolvió ${entradas.length} escenas y el guion tiene ${animables} para animar (sin contar el cierre)` };
    const codigos = {}, escenas = [];
    let k = 0, total = 0;
    for (const o of originales) {
        if (o?.tipo === "cierre") { escenas.push(o); continue; }
        const e = entradas[k++] || {};
        const nombre = String(e.nombre || "").trim(), codigo = String(e.codigo || "");
        if (!/^[a-z][a-z0-9_]{1,40}$/.test(nombre)) return { error: `escena ${k}: el nombre «${nombre}» no es válido (snake_case)` };
        if (TIPOS_ESCENA.includes(nombre) || codigos[nombre]) return { error: `escena ${k}: el nombre «${nombre}» ya existe (usa un nombre propio y distinto en cada escena)` };
        if (!new RegExp(`^def esc_${nombre}\\(capa, d, esc, t, dur\\):`, "m").test(codigo)) return { error: `escena ${k}: el código no define esc_${nombre}(capa, d, esc, t, dur)` };
        if (codigo.length > MAX_CODIGO_ESCENA) return { error: `escena ${k}: el código mide ${codigo.length} caracteres; el máximo es ${MAX_CODIGO_ESCENA}. Hazlo más corto` };
        total += codigo.length;
        codigos[nombre] = codigo;
        escenas.push({ ...o, tipo: nombre });
    }
    if (total > MAX_CODIGO_TOTAL) return { error: `entre todas las escenas suman ${total} caracteres de código; el máximo es ${MAX_CODIGO_TOTAL}. Acorta las escenas` };
    return { escenas, codigos };
}
/** Motor del animador: "estudio" (receta sin código: personajes, KIT o los dos), "hyperframes" (HTML + GSAP libre) o "python" (escenas de código, motor Pillow).
 *  Se puede cambiar sin desplegar con el campo motor_animador de Oficina/config. */
export const MOTOR_ANIMADOR = "estudio";
export const motorAnimador = (config) => (["estudio", "hyperframes", "python"].includes(config?.motor_animador) ? config.motor_animador : MOTOR_ANIMADOR);
/** Para corregir una pieza se sigue con el motor en que ya está hecha (las de HTML libre no se pasan a receta a medio camino). */
export const motorDePieza = (g, config) => (g?.estudio ? "estudio" : g?.hyperframes ? "hyperframes" : g?.escenas_codigo ? "python" : motorAnimador(config));
/** El HTML viaja dentro del client_payload de GitHub (tope ~60 000 caracteres en total). */
export const MAX_HTML = 32000;
/** Quita del HTML las escenas marcadas con data-escena mayor que las que se animan (casi siempre es el cierre, que pone el sistema).
 *  Antes eso rechazaba toda la corrección y gastaba una vuelta de las 4 permitidas. Lo que quede suelto en el script se desactiva. */
export function quitarEscenasDeMas(html, animables) {
    let salida = String(html);
    const abre = /<([a-zA-Z][\w-]*)\b[^>]*\bdata-escena\s*=\s*["'](\d+)["'][^>]*>/g;
    const extras = [...salida.matchAll(abre)].filter(m => +m[2] > animables && !m[0].endsWith("/>")).reverse();
    for (const m of extras) {
        const nombre = m[1], ini = m.index;
        const tag = new RegExp(`<(/?)${nombre}\\b[^>]*>`, "gi");
        tag.lastIndex = ini + m[0].length;
        let nivel = 1, fin = -1, t;
        while ((t = tag.exec(salida))) {
            nivel += t[1] ? -1 : (t[0].endsWith("/>") ? 0 : 1);
            if (nivel === 0) { fin = t.index + t[0].length; break; }
        }
        if (fin > 0) salida = salida.slice(0, ini) + salida.slice(fin);
    }
    return salida.replace(/data-escena(\s*=\s*["'](\d+)["'])/g, (x, resto, n) => (+n > animables ? `data-escena-extra${resto}` : x));
}
/** Lee la respuesta del animador en HyperFrames: {"hyperframes": "<!doctype html>..."} con un data-escena por escena (menos el cierre). */
export function normalizarHyperframes(r, guion) {
    let html = String(r?.hyperframes ?? r?.html ?? "").trim();
    const originales = Array.isArray(guion?.escenas) ? guion.escenas : [];
    const animables = originales.filter(e => e?.tipo !== "cierre").length;
    if (!html) return { error: 'el animador no devolvió {"hyperframes": "<!doctype html>..."}' };
    if (!/^(<!--[\s\S]*?-->\s*)*<!doctype html|^<html/i.test(html)) return { error: "el HTML debe ser un documento completo que empiece por <!doctype html>" };
    if (html.length > MAX_HTML) return { error: `el HTML mide ${html.length} caracteres; el máximo es ${MAX_HTML}. Compáctalo (menos comentarios, CSS y JS repetidos)` };
    if (!/data-composition-id\s*=\s*["']main["']/.test(html)) return { error: 'falta el raíz <div id="root" data-composition-id="main">' };
    if (!/__timelines\s*\[\s*["']main["']\s*\]\s*=/.test(html)) return { error: 'falta registrar la línea de tiempo: window.__timelines["main"] = tl' };
    html = quitarEscenasDeMas(html, animables);
    const marcas = [...html.matchAll(/data-escena\s*=\s*["'](\d+)["']/g)].map(m => +m[1]);
    for (let i = 1; i <= animables; i++) if (!marcas.includes(i)) return { error: `falta data-escena="${i}" (hay ${animables} escenas para animar, sin contar el cierre)` };
    const sobran = marcas.filter(n => n < 1 || n > animables);
    if (sobran.length) return { error: `sobran escenas (data-escena ${sobran.join(", ")}): el cierre lo pone el sistema` };
    const escenas = originales.map(o => (o?.tipo === "cierre" ? o : { ...o, tipo: "hyperframes" }));
    return { escenas, html };
}
/** Algunos modelos pegan el resto del JSON dentro del título (`...negocio","url":"https://...","servicio":"..."}`): se separa. */
export function limpiarTema(tema) {
    if (!tema || typeof tema !== "object") return tema;
    const titulo = String(tema.titulo ?? "");
    const corte = titulo.match(/\\?"\s*,\s*\\?"(?:url|servicio|angulo|titulo)\\?"\s*:/);
    if (!corte) return tema;
    const resto = titulo.slice(corte.index);
    const campo = (k) => (resto.match(new RegExp(`\\\\?"${k}\\\\?"\\s*:\\s*\\\\?"(.*?)\\\\?"\\s*(?:,|\\}|$)`)) || [])[1];
    return { ...tema, titulo: titulo.slice(0, corte.index).replace(/^["\\\s]+|["\\\s]+$/g, ""), url: tema.url || campo("url") || tema.url, servicio: tema.servicio || campo("servicio") || tema.servicio };
}
/** Lee la respuesta del animador con el motor que toque. */
export const leerAnimacion = (r, guion, motor) => (motor === "estudio" ? normalizarReceta(r, guion) : motor === "hyperframes" ? normalizarHyperframes(r, guion) : normalizarAnimacion(r, guion));
/** Deja en el guion lo que escribió el animador (y quita lo del otro motor para que el render no se confunda). */
export function aplicarAnimacion(g, res, motor) {
    g.escenas = res.escenas;
    delete g.estudio; delete g.hyperframes; delete g.escenas_codigo;
    if (motor === "estudio") g.estudio = res.estudio;            // el HTML lo arma jdt-contenido con la receta
    else if (motor === "hyperframes") g.hyperframes = res.html;
    else g.escenas_codigo = res.codigos;
    return g;
}
/** "3 escenas con personajes, 1 con KIT…": lo que se lee en la bitácora de la Oficina. */
function resumenReceta(estudio) {
    const { componentes, modo } = huellaReceta(estudio);
    return `${estudio.escenas.length} escenas, ${{ personajes: "solo personajes", kit: "solo KIT", ambos: "personajes y KIT" }[modo]}${componentes.length ? ` (${componentes.join(", ")})` : ""}`;
}
/** Lo que se le pide devolver al animador según el motor. */
const DEVUELVE_ANIMADOR = (motor) => motor === "estudio" ? DEVUELVE_RECETA : motor === "hyperframes"
    ? `Devuelve {"hyperframes": "<!doctype html>..."}: UN documento HTML con un data-escena por escena del guion (sin contar el cierre).`
    : `Devuelve {"escenas": [una entrada {"nombre","codigo"} por escena del guion, sin contar el cierre, en el mismo orden]}.`;
/** Lo que el animador ya escribió (para corregirlo). */
const OBRA_ACTUAL = (g) => g?.estudio ? `Tu receta actual:\n${JSON.stringify(g.estudio)}` : g?.hyperframes ? `Tu HTML actual:\n${String(g.hyperframes).slice(0, MAX_HTML)}` : `Tu código actual: ${JSON.stringify(g?.escenas_codigo || {}).slice(0, 40000)}`;

/** Problemas del guion libre de la guionista antes de pasarlo al animador (el cierre es la única escena con «tipo»). */
export function tiposInvalidos(guion) {
    const escenas = Array.isArray(guion?.escenas) ? guion.escenas : [];
    const problemas = escenas.map((e, i) => {
        if (i === escenas.length - 1) return e?.tipo !== "cierre" ? `la última escena debe ser {"tipo":"cierre",...}` : String(e?.voz || "").trim().length < 8 ? `el cierre también lleva «voz»` : null;
        if (e?.tipo) return `escena ${i + 1}: no lleva «tipo» (solo el cierre); describe lo que se ve en «escena»`;
        if (String(e?.escena || "").trim().length < 30) return `escena ${i + 1}: falta «escena» (qué se ve y cómo se mueve, mínimo 30 caracteres)`;
        if (String(e?.voz || "").trim().length < 8) return `escena ${i + 1}: falta «voz» (lo que dice la locución en esa escena)`;
        return null;
    }).filter(Boolean);
    if (escenas.length < 4 || escenas.length > 6) problemas.push(`el guion tiene ${escenas.length} escenas; deben ser de 4 a 6`);
    return problemas;
}
/** Quita el código de las escenas para no gastar el prompt de quien solo lee el guion. */
export const sinCodigo = (obj) => JSON.stringify(obj, (k, v) => (k === "escenas_codigo" || k === "hyperframes" || k === "estudio" ? undefined : v));
/** El guion como lo escribe la guionista: sin código y sin el «tipo» que el sistema les pone a las escenas animadas
 *  (solo el cierre lleva tipo). Así el revisor no pide en cada vuelta quitar un «tipo» que el sistema vuelve a poner. */
export const vistaGuion = (obj) => JSON.stringify(obj, (k, v) => (k === "escenas_codigo" || k === "hyperframes" || k === "estudio" || (k === "tipo" && v !== "cierre") ? undefined : v));
/** La guionista corrigió solo la locución (largo de voz, marcas…): la estructura y el código de las escenas se conservan SIEMPRE;
 *  de lo que devolvió solo se toma «voz» (y «texto» si lo trae), escena por escena, aunque haya devuelto otro número de escenas. */
export function conservarCodigo(nuevo, viejo) {
    if (!(viejo?.escenas_codigo || viejo?.hyperframes || viejo?.estudio) || !Array.isArray(viejo.escenas)) return nuevo;
    const nuevas = Array.isArray(nuevo?.escenas) ? nuevo.escenas : [];
    return { ...viejo, escenas: viejo.escenas.map((v, i) => ({ ...v, voz: String(nuevas[i]?.voz ?? v.voz ?? ""), ...(nuevas[i]?.texto !== undefined ? { texto: nuevas[i].texto } : {}) })) };
}

const FORMATO_GUION = `FORMATO DEL GUION (JSON; la animadora dirige cada escena en JDT Estudio, así que NO hay plantillas ni tipos de escena):
CON QUÉ CUENTA LA ANIMADORA: cuatro personajes dibujados (Leo, Dani, Vale y Nico) que hablan, contestan el teléfono, empacan, entregan, se agobian o celebran en una tienda, oficina, bodega o calle; y un KIT de componentes (celular, chat, avisos, tablero, flujo entre sistemas, mapa, facturas…). Una pieza puede llevar solo personajes, solo KIT o los dos: propón lo que mejor cuente la idea.
{"formato": "nombre del formato narrativo", "concepto": "la idea en una frase", "produccion": "decisión de look en una línea",
 "escenas": [ ... de 4 a 6 escenas, la última SIEMPRE {"tipo":"cierre","texto":"Hablemos de tu proyecto","subtexto":"@technologicsjdt","voz":"..."} ]}
Cada escena (menos el cierre) es {"escena": "...", "voz": "...", "texto": "..."}:
- "escena": qué se ve y cómo se mueve, concreto y animable (una persona a la que le pasa algo, un sistema que se ve funcionando, o alguien mostrando el sistema): quién sale y qué hace, o qué pantalla, aviso, tablero o flujo se ve, cómo entran, qué animación o metáfora visual los mueve, cómo termina para pasar a la siguiente (de 40 a 400 caracteres). Cada escena con una composición distinta y pensada para ESTE tema; evita la pantalla "texto centrado".
- "voz": lo que dice la locución en esa escena, sin etiquetas entre corchetes.
- "texto" (opcional): texto que aparece en pantalla, máx. 8 palabras, 1-3 palabras clave entre *asteriscos*.
GANCHO (escena 1, máx. 3 s): el problema se VE desde el primer segundo, con un objeto reconocible en estado de fallo (el chat con mensajes sin responder, la hoja con el error, el cuaderno tachado), no solo un titular. La voz arranca con una situación concreta del dueño («Son las 9 y todavía cuadras el Excel»), nunca con frases gastadas: «¿Cansado de…?», «Deja atrás…», «¿Pierdes dinero…?».
NO pongas "tipo" en las escenas (solo en el cierre), no uses nombres de plantillas (terminal, contador, marquesina, etc.) ni campos inventados.
La locución completa (todas las "voz" unidas) debe tener ENTRE 220 Y 340 caracteres. Español de Colombia, cercano, frases cortas, exclamaciones, que duela o dé risa; nada de folleto.
PRODUCCIÓN: efectos fuertes (glitch, vibraciones) solo en UN momento; mezcla ritmos (una escena rápida, otra pausada). Colores de la marca: solo amarillo, dorado, blanco, gris, azul, superficie, borde, fondo.
PROHIBIDO: garantías («sin errores», «cero errores», «garantizado», «100 %», «resultados inmediatos»), cifras inventadas, marcas de terceros (salvo Excel, correo, WhatsApp), nombrar GitHub o herramientas de la fuente.
${REGLAS_FIJAS}`;

const FORMATO_BANNER = `FORMATO DEL BANNER (JSON, post 1080x1350, CONSEJO GUARDABLE):
{"titulo": "máx. 10 palabras, gancho práctico, 1-3 palabras clave entre *asteriscos*",
 "subtitulo": "opcional, máx. 14 palabras",
 "puntos": ["2 o 3 consejos accionables de máx. 32 caracteres cada uno (no beneficios de JDT)"],
 "cta": "Hablemos de tu proyecto", "icono": "uno de la lista (opcional)", "etiqueta": "CONSEJO (1-2 palabras en mayúsculas, sin cifras, opcional)"}
El título nombra el tema asignado con sus palabras. PROHIBIDO: garantías («sin errores», «cero errores», «garantizado», «100 %»).
${REGLAS_FIJAS}
ICONOS válidos: ${ICONOS.join(", ")}.`;

const REGLAS_CAPTION = `CAPTION de Instagram: máx. 600 caracteres; gancho, 2-3 frases de valor, llamado a la acción, @technologicsjdt y entre 3 y 5 hashtags (NUNCA más de 5): específicos del servicio o del nicho (#SoftwareAMedida, #AutomatizacionDeProcesos; #InventarioPyme o #AppsParaRestaurantes SOLO si la pieza habla de inventario o de restaurantes), al menos uno local (#Bogota o #SoftwareBogota) y ninguno genérico (#TransformacionDigital, #Tecnologia, #Reels, #Viral, #IA...).`;

/* ============================================
   API
   ============================================ */
export async function producir(env, { motivo = "cron", forzar = false } = {}) {
    // Solo ABRE la propuesta. Cada etapa la hace después el turno de cada minuto (avanzar), una por vez:
    // así ninguna ejecución del worker pasa el límite de peticiones del plan gratis de Cloudflare.
    const fs = firestore(env);
    const hoy = diaBogota();
    const config = (await fs.get("Oficina/config")) || {};
    const prod = { ...HORARIO_BASE, ...(config.produccion || {}) };
    const contador = (await fs.get("Oficina/produccion")) || {};
    const hechasHoy = contador.dia === hoy ? (contador.hechas || 0) : 0;

    // Candado: nunca dos producciones a la vez (evita agentes "en bucle").
    if (contador.enCurso && minutosDesde(contador.enCursoDesde) < MIN_COLGADA_PRODUCIENDO)
        return { saltado: "ya hay una producción en curso" };
    if (!forzar) {
        if (!prod.activa) return { saltado: "producción pausada en Oficina/config.produccion.activa" };
        if (hechasHoy >= prod.maxPorDia) return { saltado: `ya se hicieron ${hechasHoy} hoy (máximo ${prod.maxPorDia})` };
        const enCola = (await fs.where("Propuestas", "estado", "pendiente", prod.maxPendientes + 1)).length;
        if (enCola >= prod.maxPendientes) return { saltado: `hay ${enCola} propuestas esperando tu aprobación` };
    }
    const equipo = await cargarEquipo(fs);
    const leo = equipo.investigador;
    const progreso = [{ rol: "investigador", agente: leo?.nombre || "Leo", agenteId: leo?.id || "", paso: "Buscar tendencias y temas", estado: "trabajando", inicio: new Date().toISOString() }];
    // El flujo se congela al abrir la propuesta: si lo editas a mitad de camino, aplica desde la siguiente.
    const id = await fs.add("Propuestas", { estado: "produciendo", etapa: "investigar", vuelta: 0, fallosEtapa: 0, creadaEn: new Date(), actualizadaEn: new Date(), dia: hoy, motivo, progreso, trabajo: {}, agentes: {}, flujo: flujoNormal(config.flujo) });
    await fs.lote([
        // Solo las automáticas cuentan para el máximo diario: «Producir ahora» no le quita turnos al horario.
        { ruta: "Oficina/produccion", datos: { dia: hoy, hechas: forzar ? hechasHoy : hechasHoy + 1, manuales: (contador.dia === hoy ? (contador.manuales || 0) : 0) + (forzar ? 1 : 0), ultima: new Date(), motivo, enCurso: id, enCursoDesde: new Date(), paso: null } },
        ...(leo ? [{ ruta: `Agentes/${leo.id}`, datos: { estado: "trabajando", burbuja: "Buscando tendencias…", actualizadoEn: new Date() } }] : [])
    ]);
    return { id, iniciada: true };
}

const MIN_PASO = 10;              // una etapa no debería pasar de esto; si pasa, otro turno la retoma
const LIMITE_ETAPA_MS = 8 * 60000; // tope de una llamada (con todos sus respaldos) dentro de una etapa
const MAX_FALLOS_ETAPA = 2;       // reintentos de una etapa cuando ningún modelo respondió

/** Turno de cada minuto: hace UNA etapa de la producción en curso y la guarda. */
export async function avanzar(env, fs = firestore(env)) {
    const prod = (await fs.get("Oficina/produccion")) || {};
    if (!prod.enCurso) return { nada: true };
    if (prod.pausada) return { pausada: true };   // el dueño la pausó: no se gasta ni una petición
    if (prod.paso?.en && minutosDesde(prod.paso.en) < MIN_PASO) return { ocupado: prod.paso.etapa };
    const p = await fs.get(`Propuestas/${prod.enCurso}`);
    if (!p || p.estado !== "produciendo") { await fs.set("Oficina/produccion", { enCurso: "", paso: null }); return { nada: true }; }

    const id = p.id, etapa = p.etapa || "investigar";
    // Candado de etapa + latido (el vigilante no la toma por colgada mientras avanza).
    await fs.lote([
        { ruta: "Oficina/produccion", datos: { paso: { etapa, en: new Date() }, enCursoDesde: new Date() } },
        { ruta: `Propuestas/${id}`, datos: { actualizadaEn: new Date() } }
    ]);
    const [equipo, config] = await Promise.all([cargarEquipo(fs), fs.get("Oficina/config").then(c => c || {})]);
    const h = herramientas(env, p, equipo, config, fs);
    try {
        const siguiente = etapa.startsWith("extra:") ? await pasoExtra(h, p, Number(etapa.slice(6)))
            : etapa === "cerrar" ? await cerrar(h, p, env, fs)
            : await ETAPAS[etapa](h, p, env, fs);
        if (siguiente === "fin") return { id, etapa, terminada: true };
        await fs.lote([...h.cambios, { ruta: `Propuestas/${id}`, datos: { etapa: siguiente, fallosEtapa: 0, vuelta: p.vuelta || 0, trabajo: p.trabajo, progreso: h.progreso, agentes: p.agentes || {}, actualizadaEn: new Date(), ...h.extra } }]);
        await fs.set("Oficina/produccion", { paso: null, enCursoDesde: new Date() });
        return { id, etapa, siguiente };
    } catch (err) {
        const msg = String(err.message || err);
        const fallos = (p.fallosEtapa || 0) + 1;
        if (fallos <= MAX_FALLOS_ETAPA) {
            // Los modelos gratis se saturan por ratos: la misma etapa se repite en el próximo turno.
            const x = [...h.progreso].reverse().find(q => q.estado === "trabajando");
            if (x) x.detalle = `Intento ${fallos} falló; se reintenta en el próximo turno. ${recortar(msg, 400)}`;
            await fs.lote([{ ruta: `Propuestas/${id}`, datos: { fallosEtapa: fallos, progreso: h.progreso, actualizadaEn: new Date() } }]).catch(() => {});
            await fs.set("Oficina/produccion", { paso: null, enCursoDesde: new Date() }).catch(() => {});
            return { id, etapa, reintento: fallos };
        }
        for (const x of h.progreso) if (x.estado === "trabajando") Object.assign(x, { estado: "error", fin: new Date().toISOString(), detalle: recortar(msg, 600) });
        await fs.lote([
            { ruta: `Propuestas/${id}`, datos: { estado: "error", error: msg.slice(0, 1500), progreso: h.progreso, agentes: p.agentes || {}, actualizadaEn: new Date() } },
            ...["investigador", "jefe", "guionista", "disenador", "revisor", ...new Set(h.progreso.map(x => x.rol).filter(r => String(r).startsWith("agente:")))].map(r => equipo[r] && { ruta: `Agentes/${equipo[r].id}`, datos: { estado: r === "jefe" ? "error" : "libre", burbuja: r === "jefe" ? "La producción falló" : "", actualizadoEn: new Date() } }).filter(Boolean),
            { ruta: "Oficina/produccion", datos: { enCurso: "", paso: null } }
        ]).catch(() => {});
        const enFila = await devolverAFila(fs, p, msg).catch(() => null);   // si venía de la fila y fue por cuota, espera su turno otra vez
        return { id, etapa, error: msg.slice(0, 300), ...(enFila ? { enFila } : {}) };
    }
}

/** Utilidades de una etapa: llamar a un agente con su cadena de modelos y marcar su progreso. */
function herramientas(env, p, equipo, config, fs = null) {
    const progreso = Array.isArray(p.progreso) ? p.progreso.map(x => ({ ...x })) : [];
    const cambios = [], ultimoModelo = {}, extra = {};
    p.agentes = p.agentes || {};
    const estado = (rol, e, burbuja) => { if (equipo[rol]) cambios.push({ ruta: `Agentes/${equipo[rol].id}`, datos: { estado: e, burbuja: burbuja || "", actualizadoEn: new Date() } }); };
    const flujo = Array.isArray(p.flujo) && p.flujo.length ? p.flujo : flujoNormal(null);
    return {
        progreso, cambios, extra, estado, equipo, config,
        /** Paso que sigue según el flujo de la propuesta; marca al agente que arranca. */
        siguiente(actual) {
            const i = actual.startsWith("extra:") ? Number(actual.slice(6)) : flujo.findIndex(x => x.etapa === actual);
            const x = flujo[i + 1];
            if (!x) return "cerrar";
            if (x.etapa) { this.empieza(ETAPA_INFO[x.etapa].rol, ETAPA_INFO[x.etapa].paso); return x.etapa; }
            const ag = equipo["agente:" + x.agente];
            this.empieza("agente:" + x.agente, "Revisar la pieza desde su rol", ag ? "Revisando la pieza…" : "");
            return "extra:" + (i + 1);
        },
        empieza(rol, paso, burbuja) {
            progreso.push({ rol, agente: equipo[rol]?.nombre || rol, agenteId: equipo[rol]?.id || "", paso, estado: "trabajando", inicio: new Date().toISOString() });
            estado(rol, "trabajando", burbuja || paso + "…");
        },
        termina(rol, detalle, burbuja, e = "libre") {
            const x = [...progreso].reverse().find(q => q.rol === rol && q.estado === "trabajando");
            if (x) Object.assign(x, { estado: "hecho", fin: new Date().toISOString(), modelo: ultimoModelo[rol] || "", detalle: recortar(detalle, 600) });
            estado(rol, e, burbuja);
        },
        async llamar(rol, sistemaExtra, pedido, json = true) {
            const ag = equipo[rol];
            const r = await chatConCadena(env, {
                modelos: (await cadenaOrdenada(fs, ag, cadena(ag))).map(id => ({ id, limiteDia: limiteDe(config, id) })),
                sistema: unirSistema([ag?.prompt || "", instruccionesArea(config, ag), await memoria(fs, ag)], sistemaExtra, "Solo produces texto/JSON: no subes, publicas ni envías nada, y no tienes acceso a Google Drive ni a otros sistemas."),
                mensajes: [{ role: "user", content: pedido }],
                // Tope de intentos por etapa: el worker tiene ~50 peticiones por ejecución y, si se pasan, ni se guarda el error
                // y la etapa se queda «trabajando» hasta que vence el candado (igual que el desarrollador en desarrollo.js).
                json, limiteMs: LIMITE_ETAPA_MS, agente: ag?.id || rol, prioridad: "normal", maxLlamadas: 5
            });
            p.agentes[rol] = `${ag?.nombre || rol} · ${r.modelo}`;
            ultimoModelo[rol] = r.modelo + (r.intentos?.length ? ` (tras ${r.intentos.length} fallido${r.intentos.length > 1 ? "s" : ""})` : "");
            return json ? leerJSON(r.texto) : r.texto;
        }
    };
}

const SIS_GUION = () => `${FORMATO_GUION}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`;
const SIS_ANIMADOR = () => `Eres el animador del Reel de JDT. Recibes el guion de la guionista y ESCRIBES EL CÓDIGO de cada escena desde cero: no hay plantillas ni catálogo de escenas; cada Reel tiene su propia animación, efectos, transiciones y metáforas visuales según lo que cuenta su guion.
Por cada escena del guion (menos el cierre, que lo pone el sistema) devuelves una función Python:
def esc_<nombre>(capa, d, esc, t, dur):
  capa = lienzo RGBA 1080x1920 transparente (el fondo y la marca de agua los pone el sistema; deja libre y<200 arriba y y>1700 abajo), d = ImageDraw de esa capa,
  esc = la escena del guion (esc.get("texto"), esc.get("voz")...), t = segundos desde que empieza la escena, dur = duración total (≈2.6 a 8 s).
Se llama una vez por cuadro (30 por segundo): dibuja TODO en función de t (sin estado entre cuadros, sin azar). Debe verse algo desde t=0 y moverse todo el tiempo.
AYUDANTES YA DISPONIBLES (no se importan): math; Image.new(modo,(w,h),color); ImageDraw.Draw; ImageFilter.GaussianBlur/BoxBlur; W=1080, H=1920;
colores AMARILLO, DORADO, BLANCO, GRIS, GRIS_OSC, AZUL, BORDE, SUPERFICIE, FONDO (tuplas RGB; solo estos colores), con_alfa(COLOR, 0..1);
suave(x) y rebote(x) (x de 0 a 1 → 0 a 1, para animar entradas: p. ej. k = suave((t-0.3)/0.6)); fuente(tam, negrita=True);
sprite_texto(texto, ancho, tam_max, lineas_max=3, color=None, acento=None, pildora=False) → imagen con el texto ajustado (las *palabras entre asteriscos* salen resaltadas);
pegar(capa, sprite, cx, cy, escala=1.0, giro=0.0, alfa=1.0); icono(nombre, tam, color) → imagen de icono; ajustar(texto, ancho, tam, minimo) → fuente que cabe;
tarjeta(d, [x0,y0,x1,y1], radio=28, relleno=SUPERFICIE, borde=BORDE); dibujar_titular(d, texto, t, y, tam_max=96, lineas_max=4, centro=False) → y final.
Iconos válidos: ${ICONOS.join(", ")}.
REGLAS DE LA CAJA (si las rompes, el código se rechaza): nada de import, while, with, clases, open, getattr, exec, print ni atributos que empiecen por "_"; no guardar ni leer archivos; usa for sobre range; un cuadro no puede tardar más de 3 s; el código de cada escena máx. 8000 caracteres (todas juntas, máx. 40000). Ningún color RGB suelto fuera de la paleta.
Texto en pantalla grande y legible (mínimo 54 px), con márgenes de 80 px. Anima con entradas, transformaciones, trayectorias, escalas, giros, partículas hechas con ciclos for, trazos que se dibujan, contadores, barras, etc.; varía el ritmo entre escenas. Piensa la metáfora visual de CADA escena a partir de su descripción y su voz.
Ejemplo SOLO del uso de la API (tu composición debe ser original, no lo copies):
def esc_ejemplo(capa, d, esc, t, dur):
    k = suave(t / 0.8)
    d.ellipse([W/2 - 200*k, 900 - 200*k, W/2 + 200*k, 900 + 200*k], outline=AMARILLO, width=12)
    pegar(capa, icono("rayo", 160, AMARILLO), W/2, 900, rebote((t - 0.2) / 0.6))
Devuelve {"escenas": [{"nombre": "snake_case_unico", "codigo": "def esc_<nombre>(capa, d, esc, t, dur): ..."}, ...]} con UNA entrada por escena del guion (sin contar el cierre), en el mismo orden. Nombres propios de este video, que no coincidan con tipos conocidos (terminal, lista, panel, libre, palabras, contador...). Respondes SOLO JSON.`;
const SIS_ANIMADOR_HF = () => `Eres el animador del Reel de JDT. Con el guion escribes UN documento HTML animado con GSAP que se renderiza con HyperFrames (Chrome, 1080x1920, 30 fps). El Reel es un anuncio de producto: la app o el sistema del cliente se ve funcionando y alguien lo usa.
CONTRATO (si no se cumple, los scripts lo rechazan):
1. Documento completo <!doctype html><html lang="es"><head><style>...</style></head><body>...</body></html>, máximo ${MAX_HTML} caracteres.
2. Lo PRIMERO del <body> es el raíz <div id="root" data-composition-id="main"> (sin tiempos). Dentro, un contenedor vacío o con tus elementos por escena del guion MENOS el cierre: <div data-escena="1" id="e1"></div>, "2", ... (el sistema les pone los tiempos de la voz).
3. Al final del body un <script>: const tl = gsap.timeline({ paused: true }); const E = JDT.escenas; ... window.__timelines["main"] = tl; TODO se anima con tl.to/tl.from/tl.fromTo/tl.set (gsap.to suelto NO se mueve en el video). Segundos: E[i].inicio y E[i].duracion (i desde 0); E[i].texto y E[i].voz traen lo del guion (cualquier otro campo sale como «undefined» en pantalla); termina cada escena antes de E[i].inicio + E[i].duracion - .3.
SEGUNDO DE ENTRADA: en todos los componentes «t» es un número (E[i].inicio + .2) y va en el lugar que muestra la lista; si lo olvidas, el componente NUNCA aparece y la escena queda vacía. En la escena 1 el componente que muestra el problema entra en E[0].inicio.
KIT (ya cargado, úsalo SIEMPRE: arma componentes premium con una línea; n = número de escena):
KIT.fondo(tl) fondo vivo (primero) · KIT.titular(tl, n, "texto *clave*", t, {top:250, tam:120}) titular que se ajusta solo
KIT.telefono(tl, n, t, {app:"Cobros", filas:[["Cliente 01","Pendiente"],["Cliente 02","ok:Pagado"]], top:560}) → {el, pantalla, filas}
KIT.toca(tl, elemento, t, {llegada:.8}) cursor que llega en curva y presiona → devuelve el segundo del toque · KIT.estado(tl, fila, t, "Pagado")
KIT.exito(tl, contenedor, t, "¡Pago registrado!") · KIT.notificacion(tl, n, t, {titulo:"Pago recibido", texto:"Cliente 03 al día"})
KIT.buscador(tl, n, t, "¿Pagó el cliente 03?", {resultado:"0 resultados"}) · KIT.notas(tl, n, ["Debe","¿Pagó?","Fiado"], t, dur) notas que vuelan en 3D
KIT.anillo(tl, n, t, {lleno:1.9, etiqueta:"Saldos en vivo"}) → {fin} panel con anillo, barras, check y chispas · KIT.carrusel(tl, n, [["Pagos","moneda"],["Reportes","documento"]], t, {paso:.45, top:1080})
KIT.contador(tl, n, t, hasta, {sufijo:""}) (solo cifras que diga la voz) · KIT.profundidad(tl, n, t) vidrios desenfocados detrás · KIT.sacudir(tl, el, t) · KIT.destello(tl, t) · KIT.chispas(tl, x, y, t)
KIT.icono(nombre, tam, color) → <svg> (moneda grafica campana documento check alerta candado usuario chat rayo nube engranaje escudo reloj carrito calendario lupa tabla telefono datos correo)
MÁS KIT (opciones comunes entrada:"sube|zoom|mascara|glitch|giro|cae|desenfoque", estilo:"vidrio|solido|contorno|oro", top):
KIT.planos(tl, n, t, {texto:"Tu *app*", ic:"telefono"}) líneas de construcción con cotas · KIT.despiece(tl, n, t, [["Datos","datos"],["Lógica","engranaje"],["Tu *app*","telefono"]]) capas isométricas que se separan
KIT.rejilla(tl, n, t, {dur:2.6, figura:"check"}) celdas que se encienden al paso de un cursor y forman una figura · KIT.teclado(tl, n, t, "Pedido listo", {campo:640, top:980}) → {fin} · KIT.bezier(tl, n, t, {etiqueta:"ease-out"}) · KIT.seleccion(tl, n, t, "Control *total*", {top:260})
KIT.globo(tl, n, t, {pines:5, dur:E[i].duracion}) globo con pines y arcos · KIT.mapa(tl, n, t, {destino:"Tu *cliente*", detalle:"Llega en 8 min"}) ciudad isométrica + ruta + pin → {fin}
KIT.edificios(tl, n, t, [12,25,41,68], {etiquetas:["Ene","Feb","Mar","Abr"], sufijo:"%"}) · KIT.segmentos(tl, n, t, ["Pedido","En camino","Entregado"], {dur:2}) · KIT.eta(tl, n, t, {quien:"JDT", desde:15, hasta:3})
KIT.pines(tl, n, t, [["Sede Norte","4,9"],["Sede Sur","5,0"]]) · KIT.descarga(tl, n, t, {etiqueta:"Instalando", listo:"¡Lista!", boton:"Abrir"}) · KIT.entrada(tl, el, t, "glitch") para tus propios elementos
KIT.rayos(tl, n, t, {tono:"oro"}) · KIT.diana(tl, n, t, {palabra:"TOCA", despues:"LISTO", ic:"telefono"}) · KIT.tunel(tl, n, t, "A DOMICILIO", {ic:"carrito"}) · KIT.caen(tl, n, t, ["documento","moneda"], {etiqueta:"Pedido"}) · KIT.repartidor(tl, n, t, {texto:"A *DOMICILIO*"})
KIT.boton(tl, n, t, "DESCÁRGALA") · KIT.mano(tl, elemento, t) → toque · KIT.vortice(tl, n, t, {dur:1.4}) · KIT.eco(tl, n, t, "Construye.") · KIT.pildora(tl, n, t, "a cualquier *escala*") · KIT.bombilla(tl, n, t, {texto:"De la *idea* a la realidad"})
KIT.tareas(tl, n, t, "Planea mi lanzamiento", "Plan · *Café Aurora*", ["Competencia","Presupuesto"]) · KIT.progreso(tl, n, t, "Manos a la *obra*", ["Tarea 1","Tarea 2"]) · KIT.terminal(tl, n, t, "crea la app web", ["Creando 14 archivos"], {pruebas:32}) · KIT.orbitas(tl, n, t, [["imagina","diseña"],["construye","prueba"]])
KIT.revelado(tl, n, t, {texto:"JDT *TECHNOLOGICS*", boton:"Cotiza tu app"}) · KIT.heroe(tl, n, t, ["TU","APP","A","MEDIDA"], {etiqueta:"Software sin límites"}) · KIT.hielos(tl, n, t) · KIT.arcos(tl, n, t) · KIT.frase(tl, n, t, "¿Y si pudieras *imaginarlo*?") · KIT.gigante(tl, n, t, "Imagínalo", "nosotros lo *construimos*")
KIT.menu3d(tl, n, t, [["Pedidos","carrito"],["Reportes","grafica"]], {titulo:"Tu *App*"}) · KIT.chat(tl, n, t, "pregunta", ["respuesta 1","respuesta 2"])
KIT.radial(tl, n, t, ["vende","cobra","agenda"]) · KIT.galaxia(tl, n, t) · KIT.celular(tl, n, t, {valores:[30,55,80,100], minutos:"8 min"})
ESCENAS CLARAS (isométrico crema): KIT.claro(tl, n, t) primero · KIT.subtitulo(tl, n, t, "tus *oportunidades* comerciales.", {resalte:"seleccion|oro"}) · KIT.etiqueta(tl, n, t, "CRM", {tono:"azul|oro|marino"}) · KIT.cubo(tl, n, t, "CRM", {x, y, tono, entrada:"cuelga|cae|sube|gira"})
KIT.kanban(tl, n, t, {cubo:"CRM"}) · KIT.confirmado(tl, n, t, {nombre:"Ana Paredes", texto:"Venta confirmada"}) · KIT.flujo(tl, n, t, [["Formulario","documento"],["IA","engranaje"],["WhatsApp","chat"]], {cubo:"n8n"}) · KIT.documentos(tl, n, t, {cubo:"ERP"}) · KIT.pantallas(tl, n, t, {app:"Tu app", web:"tuempresa.com"})
Usa 1 a 3 escenas claras por video mezcladas con las oscuras, no todas.
TRANSICIONES: KIT.transicion(tl, E[i].inicio, "iris|barrido|persiana|boton") en 2 o 3 cortes por video, distintas cada vez.
VARIEDAD: en cada pedido te llega la lista de componentes OBLIGATORIOS y PROHIBIDOS de ese video (se revisa con un script); cambia entradas y estilos; nunca dos escenas iguales seguidas.
CADA escena: un titular + al menos un componente grande del KIT + tus propios toques (elementos con CSS, drawSVG, morphSVG, cámara 3D). Una escena casi vacía o un texto que se sale del cuadro se rechazan.
LEGIBLE: cada texto y componente con su propia zona (top distinto), nada encima de otro; con KIT.claro nada de texto blanco (tus textos en #0A0E27). Texto tapado o con poco contraste se rechaza.
EJEMPLO SOLO DE ESTRUCTURA (los componentes salen de tu lista de obligatorios, no de aquí):
<div id="root" data-composition-id="main"><div data-escena="1" id="e1"></div><div data-escena="2" id="e2"></div></div>
<script>const tl=gsap.timeline({paused:true});const E=JDT.escenas;KIT.fondo(tl);
KIT.titular(tl,1,"¿Quién te *debe*?",E[0].inicio);/* escena 1: un componente obligatorio + tus toques */
KIT.transicion(tl,E[1].inicio,"persiana");KIT.claro(tl,2,E[1].inicio);KIT.subtitulo(tl,2,E[1].inicio+.1,"tus *cobros* al día.");/* escena 2: otro obligatorio */
window.__timelines["main"]=tl;</script>
PROHIBIDO: http/https o //, fetch, XMLHttpRequest, WebSocket, <iframe>, <link>, <script src>, import(); <audio>, <video>; Math.random, Date, setTimeout, setInterval, requestAnimationFrame, repeat:-1, eval; emojis; imágenes fuera de assets/ (assets/logo.jpeg es el logo de JDT). Azar: KIT.rnd(i).
COLORES: solo #0A0E27 #0D1230 #131A3A #2A3460, #FACC15 #EAB308, #FFFFFF y #94A3B8 (y sus rgba). La marca de arriba, la voz con música y el CIERRE los pone el sistema: no los dibujes.
Respondes SOLO JSON: {"hyperframes": "<!doctype html>..."} (escapa bien comillas y saltos de línea dentro del JSON).`;
const SIS_ANIMADOR_M = (motor) => (motor === "estudio" ? SIS_ANIMADOR_ESTUDIO : motor === "hyperframes" ? SIS_ANIMADOR_HF() : SIS_ANIMADOR());
const SIS_BANNER = () => `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`;

/** Cada etapa hace una sola llamada de modelo, deja su resultado en p.trabajo y devuelve la siguiente. */
const ETAPAS = {
    // 1) Leo: contexto (temas, historial, mezcla, lecciones, tendencias) y 3 candidatos
    async investigar(h, p, env, fs) {
        const ctx = await contexto(fs);
        const t = p.trabajo = { ctx: { temas: ctx.temas.slice(0, 10).map(x => ({ titulo: x.titulo, url: x.url, servicio: x.servicio })), lecciones: ctx.lecciones, tipo: tipoDeHoy(ctx.mezcla), aprendizaje: ctx.aprendizaje } };
        const r = await h.llamar("investigador", "Respondes SOLO JSON.", `Eres el investigador de contenido de JDT TECHNOLOGICS (software a medida, web, apps móviles y automatizaciones en Bogotá).
Elige 3 temas para un Reel que consiga clientes para JDT: mezcla tendencias de hoy (si alguna conecta con un dolor real de una pyme colombiana) y temas propios de JDT sin usar.

Tendencias de hoy:
${ctx.tendencias.map(x => `- ${x.titulo} (${x.url})`).join("\n") || "- (no hubo)"}

Temas propios de JDT, del menos usado al más usado:
${t.ctx.temas.map(x => `- ${x.titulo} · servicio: ${x.servicio} · ${x.url}`).join("\n")}

Temas en cola (no repetir): ${ctx.enCola.join(" | ") || "ninguno"}${aprende(t, "investigador")}

Devuelve {"candidatos":[{"titulo":"...","url":"jdt:slug o https://...","servicio":"servicio de JDT que lo resuelve","angulo":"por qué le duele a un dueño de negocio"}]}`);
        t.candidatos = ((r.candidatos || r || []).slice?.(0, 5) || []).map(limpiarTema);
        const lista = t.candidatos.map(c => c.titulo).filter(Boolean);
        h.termina("investigador", lista.length ? "Propuso: " + lista.join(" · ") : "Entregó candidatos", "Listo: temas");
        return h.siguiente("investigar");
    },
    // 2) Dana: tema, tipo, banner y brief
    async planear(h, p) {
        const t = p.trabajo, tipo = t.ctx.tipo;
        let plan = await h.llamar("jefe", "Respondes SOLO JSON.", `Hoy toca una pieza de tipo "${tipo}": ${MEZCLA[tipo].que}
Candidatos de Leo: ${JSON.stringify(t.candidatos).slice(0, 2500)}
Temas propios para el BANNER (debe ser un tema DISTINTO al del Reel): ${t.ctx.temas.slice(0, 8).map(x => `${x.titulo} (${x.url})`).join(" | ")}
Lecciones del dueño (cúmplelas): ${t.ctx.lecciones || "ninguna aún"}${notasTxt(t)}${aprende(t, "jefe")}
${REGLAS_FIJAS}

Devuelve {"tema":{"titulo":"...","url":"...","servicio":"..."},"slug":"3-5 palabras en minúsculas con guiones","banner_tema":{"titulo":"...","url":"jdt:..."},"brief_guion":"instrucciones concretas para la guionista: ángulo, gancho de los primeros 2 segundos, formato narrativo, metáfora visual","brief_banner":"instrucciones para el diseñador SOBRE EL TEMA DEL BANNER (banner_tema), no sobre el del Reel"}`);
        plan.tema = limpiarTema(plan.tema); plan.banner_tema = limpiarTema(plan.banner_tema);
        plan = planCoherente(plan);   // ni marcas de terceros ni un cierre distinto: los scripts lo rechazan
        t.plan = plan;
        Object.assign(h.extra, { tema: plan.tema || {}, tipo, banner_tema: plan.banner_tema || {} });   // la bandeja ya muestra el título
        h.termina("jefe", `Tema: ${plan.tema?.titulo || "?"} · tipo ${tipo} · banner: ${plan.banner_tema?.titulo || "?"}. Brief: ${plan.brief_guion || ""}`, `Tema: ${recortar(plan.tema?.titulo, 30)}`);
        return h.siguiente("planear");
    },
    // 3) Sofi: guion + caption
    async guion(h, p, env, fs) {
        const t = p.trabajo, tipo = t.ctx.tipo;
        // Concepto visual: distinto al de los últimos videos (se ajusta en ⚙ Configuración → Horario).
        const regla = reglaVariedad(h.config);
        let concepto = null;
        if (regla.activa) {
            const doc = await fs.get("Oficina/variedad").catch(() => null);
            concepto = elegirConcepto((doc?.recientes || []).filter(r => r.pieza !== p.id), regla);
            t.concepto = concepto.id;
        }
        const pedir = (extra = "") => h.llamar("guionista", SIS_GUION(), `Tema: ${t.plan.tema?.titulo} · Servicio: ${t.plan.tema?.servicio} · Tipo: ${tipo} (${MEZCLA[tipo].que})
Brief de Dana: ${t.plan.brief_guion}
Lecciones del dueño: ${t.ctx.lecciones || "ninguna aún"}${notasTxt(t)}${aprende(t, "guionista")}
${directivaConcepto(concepto, regla)}${extra}
Devuelve {"guion": {...formato de arriba...}, "caption": "..."}`);
        t.guion = await pedir();
        for (let i = 0; i < 2; i++) {
            const malos = tiposInvalidos(t.guion.guion || t.guion);
            if (!malos.length) break;
            t.guion = await pedir(`\nTU GUION ANTERIOR TIENE TIPOS QUE NO EXISTEN: ${malos.join(" | ")}\nGuion anterior: ${JSON.stringify(t.guion.guion || t.guion)}\nEntrega el guion completo usando solo los tipos del formato.`);
        }
        await verificarVariedad(h, fs, p, t, (errores) => pedir(`\nTU GUION ANTERIOR NO CUMPLE LA VARIEDAD: ${errores.join(" | ")}\nGuion anterior: ${JSON.stringify(t.guion.guion || t.guion)}\nEntrega el guion completo corregido.`));
        const g = t.guion.guion || t.guion;
        h.termina("guionista", `${(g.escenas || []).length} escenas · ${g.concepto || g.formato || ""}`, "Guion entregado");
        return alJefe(h, p, "guion", "guionista", { k: "siguiente", desde: "guion" });
    },
    // 3b) Animador: lee el guion libre de Victoria y escribe, desde cero, el código de CADA escena (sin plantillas).
    // El código viaja con la propuesta (guion.escenas_codigo) y se ejecuta solo en el render de esta pieza, en una caja restringida.
    async animar(h, p, env, fs) {
        const t = p.trabajo;
        const g = t.guion.guion || t.guion;
        const motor = motorAnimador(h.config);
        const reparto = await repartirComponentes(h, fs, p, t, motor);
        const previo = (extra = "") => `Guion de la guionista:\n${sinCodigo(g)}${motor === "estudio" ? directivaReceta(reparto?.sel, reparto?.doc?.recientes) : directivaComponentes(reparto?.sel, reparto?.regla)}${extra}\n${DEVUELVE_ANIMADOR(motor)}`;
        let r = await h.llamar("animador", SIS_ANIMADOR_M(motor), previo());
        let res = leerAnimacion(r, g, motor);
        if (res.error) {
            // Un reintento con el error exacto (las respuestas largas de código fallan por detalles de forma).
            r = await h.llamar("animador", SIS_ANIMADOR_M(motor), previo(`\nTU RESPUESTA ANTERIOR NO SIRVIÓ: ${res.error}\nRespuesta anterior: ${JSON.stringify(r).slice(0, 12000)}\nEntrega la respuesta completa corregida.`));
            res = leerAnimacion(r, g, motor);
        }
        if (res.error) throw new Error(res.error);
        for (let i = 0; reparto && i < 2; i++) {
            const errores = motor === "estudio" ? revisarReceta(res.estudio, reparto.sel) : revisarComponentes(res.html, reparto.sel, reparto.regla);
            if (!errores.length) break;
            const r2 = await h.llamar("animador", SIS_ANIMADOR_M(motor), previo(motor === "estudio" ? `\nCAMBIA ESTO DE TU RECETA: ${errores.join(" | ")}\nTu receta anterior:\n${JSON.stringify(res.estudio)}\nEntrega la receta completa corregida.` : `\nTU HTML NO CUMPLE LOS COMPONENTES DE ESTE VIDEO: ${errores.join(" | ")}\nTu HTML anterior:\n${String(res.html).slice(0, MAX_HTML)}\nEntrega el documento completo corregido.`));
            const res2 = leerAnimacion(r2, g, motor);
            if (res2.error) break;
            res = res2;
        }
        aplicarAnimacion(g, res, motor);
        if (reparto) await anotarComponentes(h, fs, p, res, reparto.doc);
        h.termina("animador", motor === "estudio" ? `Reel dirigido en JDT Estudio: ${resumenReceta(res.estudio)}` : motor === "hyperframes" ? `Reel animado en HyperFrames + GSAP (${res.html.length} caracteres)` : `${Object.keys(res.codigos).length} escenas escritas en código: ${Object.keys(res.codigos).join(", ")}`, "Escenas listas");
        return alJefe(h, p, "animacion", "animador", { k: "animar" });
    },
    // La pieza espera a que el cambio de escenas nuevas se aplique en main. Si se cae, la pieza termina con el motivo.
    async esperar_cambio(h, p, env, fs) {
        const t = p.trabajo;
        const c = await fs.get(`Propuestas/${t.esperaCambio}`);
        if (!c) throw new Error("No encuentro el cambio de las escenas nuevas");
        if (c.estado === "cambio_aplicado") { h.empieza(ETAPA_INFO.banner.rol, ETAPA_INFO.banner.paso); return "banner"; }
        if (["cambio_error", "cambio_rechazado", "cambio_descartado"].includes(c.estado)) throw new Error(`El cambio de las escenas nuevas no se aplicó (${c.estado}${c.error ? ": " + c.error : ""})`);
        return "esperar_cambio";
    },
    // 4) Mateo: banner + caption
    async banner(h, p) {
        const t = p.trabajo;
        t.banner = await h.llamar("disenador", SIS_BANNER(), `Tema del banner: ${t.plan.banner_tema?.titulo}
El banner trata SOLO de ese tema (es distinto al del Reel). Si el brief habla de otro tema, manda el tema del banner.
Brief de Dana: ${t.plan.brief_banner}${notasTxt(t)}${aprende(t, "disenador")}
Devuelve {"banner": {...formato de arriba...}, "caption_banner": "..."}`);
        h.termina("disenador", `Banner: ${(t.banner.banner || t.banner).titulo || "?"}`, "Banner entregado");
        return alJefe(h, p, "banner", "disenador", { k: "siguiente", desde: "banner" });
    },
    // 5) Tomás califica; con nota menor a la mínima corrigen Sofi y/o Mateo y se vuelve a calificar
    async revisar(h, p, env, fs) {
        const t = p.trabajo, tipo = t.ctx.tipo, vuelta = p.vuelta || 0;
        // Tomás conoce las mismas reglas que Sofi y Mateo: así no pide cambios que los scripts prohíben
        // (p. ej. quitar el look amarillo/azul, que es obligatorio, o el "24/7" del contador, que está permitido).
        const rev = t.revision = await h.llamar("revisor", `${FORMATO_GUION}\n\n${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\n\nEstas son las reglas que validan los scripts. Tus correcciones deben cumplirlas: nunca pidas algo que las rompa ni quitar algo que exigen. Respondes SOLO JSON.`, `Califica de 1 a 10 esta pieza para Instagram de JDT TECHNOLOGICS (objetivo: conseguir clientes). Criterios: gancho en 2 s, claridad, valor real para un dueño de negocio, tipo "${tipo}" bien cumplido, JDT como solución al final, sobrio y creativo (no recargado), sin cifras inventadas ni marcas de terceros, español natural de Colombia.
Lecciones del dueño: ${t.ctx.lecciones || "ninguna"}${notasTxt(t, "Notas de otros agentes del flujo (tenlas en cuenta al calificar y pedir correcciones)")}${aprende(t, "revisor")}${t.guiaRevisor ? `\nTU JEFE (${t.guiaRevisor.jefe}) REVISÓ TUS CALIFICACIONES Y TE PIDIÓ ESTO (cúmplelo): ${t.guiaRevisor.texto}` : ""}
${temasDe(t)}
REEL: ${vistaGuion(t.guion).slice(0, 5000)}
BANNER: ${JSON.stringify(t.banner).slice(0, 1500)}
${datosMedidos(t.guion)}${t.pedidosFalsos ? `\nTU CALIFICACIÓN ANTERIOR SE BASÓ EN PEDIDOS QUE NO PROCEDEN: ${t.pedidosFalsos}. Califica de nuevo sin tenerlos en cuenta.` : ""}
Devuelve {"nota": 1-10, "fuertes": ["..."], "correcciones_guion": ["máx. 3, concretas"], "correcciones_banner": ["máx. 2"]}`);
        // Se descartan los pedidos falsos (voz que sí cumple) o que los scripts rechazan (marcas, otro cierre).
        const fg = filtrarPedidos(rev.correcciones_guion, t.guion), fb = filtrarPedidos(rev.correcciones_banner, t.guion, "banner");
        const falsos = [...fg.descartadas, ...fb.descartadas];
        rev.correcciones_guion = fg.validas; rev.correcciones_banner = fb.validas;
        const notaTxt = `Nota ${rev.nota}/10` + (rev.correcciones_guion?.length ? ` · pide: ${rev.correcciones_guion.join(" | ")}` : "") + (rev.fuertes?.length ? ` · bien: ${rev.fuertes.join(" | ")}` : "")
            + (falsos.length ? ` · descartado: ${falsos.join(" | ")}` : "");
        const { minima, vueltas } = reglaNota(h.config);
        const nota = Number(rev.nota);
        const aprobada = Number.isFinite(nota) && nota >= minima;
        // Bajó la nota SOLO por pedidos falsos: se vuelve a calificar una vez en lugar de gastar una vuelta de correcciones.
        const recalificar = !aprobada && falsos.length && !fg.validas.length && !fb.validas.length && t.recalificada !== vuelta;
        delete t.pedidosFalsos;
        if (recalificar) {
            t.recalificada = vuelta; t.pedidosFalsos = falsos.join(" | ").slice(0, 900);
            h.termina("revisor", notaTxt, `Nota ${rev.nota}: pidió algo que no procede`);
            h.empieza("revisor", "Calificar de nuevo con los datos medidos");
            return "revisar";
        }
        // Historial corto de las calificaciones: lo lee el jefe de calidad cuando la pieza no sale del bucle.
        t.historialNotas = [...(t.historialNotas || []), { vuelta, nota: rev.nota, guion: rev.correcciones_guion || [], banner: rev.correcciones_banner || [] }].slice(-6);
        if (aprobada) {
            t.bajaNota = false;
            h.termina("revisor", notaTxt, `Nota ${rev.nota}/10`);
            return h.siguiente("revisar");   // «cerrar» va en su propio turno: aquí ya se gastaron peticiones en el revisor
        }
        if (vuelta >= vueltas) {
            // Se agotaron las vueltas sin llegar a la nota mínima: «cerrar» la entrega a tu bandeja marcada con nota baja (nunca se descarta).
            t.bajaNota = true;
            h.termina("revisor", `${notaTxt} · no llegó a ${minima} en ${vueltas} correcciones`, `Nota ${Number.isFinite(nota) ? nota : "?"}: no llegó a ${minima}`);
            return h.siguiente("revisar");
        }
        // Nota baja: si Tomás no dijo qué corregir, se obliga una mejora general para que cada vuelta cambie algo.
        if (!rev.correcciones_guion?.length && !rev.correcciones_banner?.length) {
            rev.correcciones_guion = [`Súbele la calidad hasta nota ${minima}: gancho más fuerte en los primeros 2 segundos, un beneficio concreto para el dueño de negocio y cierre claro con JDT.`];
        }
        h.termina("revisor", notaTxt, `Nota ${Number.isFinite(nota) ? nota : "?"}: a corregir (mínimo ${minima})`, "esperando");
        // Cada N vueltas sin aprobar entra el jefe del revisor: decide si el problema es la pieza o lo que se está pidiendo.
        const { intervenirCada } = reglaJefes(h.config);
        const jefeCalidad = intervenirCada > 0 && vuelta > 0 && vuelta % intervenirCada === 0 && t.intervencion !== vuelta
            ? liderDe(h.config, agentesDe(h.equipo), h.equipo.revisor) : null;
        if (jefeCalidad) {
            h.empieza("agente:" + jefeCalidad.id, `Revisar por qué la pieza no pasa de ${minima} tras ${vuelta} correcciones`, "Revisando el bucle…");
            return "jefe_calidad";
        }
        return irACorregir(h, p);
    },
    /* Jefe de calidad: la pieza lleva varias vueltas sin aprobar. Aprueba, o deja solo lo que hace falta y cambia el camino. */
    async jefe_calidad(h, p, env, fs) {
        const t = p.trabajo, rev = t.revision || {}, revisor = h.equipo.revisor, vuelta = p.vuelta || 0;
        t.intervencion = vuelta;
        const jefe = liderDe(h.config, agentesDe(h.equipo), revisor);
        if (!jefe) return irACorregir(h, p);
        const rol = "agente:" + jefe.id, { minima } = reglaNota(h.config);
        const historial = (t.historialNotas || []).map(x => `- vuelta ${x.vuelta}: nota ${x.nota} · guion: ${x.guion.join(" | ") || "-"} · banner: ${x.banner.join(" | ") || "-"}`).join("\n");
        const r = await h.llamar(rol, `${FORMATO_GUION}\n\n${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\n\nRespondes SOLO JSON.`, `Eres ${jefe.nombre}, jefe de ${revisor?.nombre || "el revisor"}. Esta pieza lleva ${vuelta} correcciones y no llega a la nota mínima (${minima}).
Revisa si el problema es la pieza o lo que se está pidiendo: pedidos repetidos que ya se cumplieron, contradictorios, imposibles o que rompen las reglas de arriba. Tú NO corriges la pieza: decides.
- "aprobar": lo que importa ya está bien y lo pendiente es menor o no aplica. La pieza pasa a la bandeja del dueño.
- "cambiar_camino": deja solo las correcciones que de verdad hacen falta (puedes escribir otras con un enfoque distinto) y dile al revisor qué dejar de pedir.
Historial de calificaciones:
${historial || "(sin historial)"}
Lecciones del dueño: ${t.ctx?.lecciones || "ninguna"}
${temasDe(t)}
REEL: ${vistaGuion(t.guion).slice(0, 5000)}
BANNER: ${JSON.stringify(t.banner).slice(0, 1500)}
${datosMedidos(t.guion)}
Devuelve {"decision": "aprobar" | "cambiar_camino", "motivo": "una o dos frases", "correcciones_guion": ["máx. 3"], "correcciones_banner": ["máx. 2"], "al_revisor": "qué debe dejar de pedir o cómo calificar"}`);
        const motivo = String(r?.motivo || "").trim().slice(0, 500);
        const lista = (x, n) => (Array.isArray(x) ? x : []).map(s => String(s).trim()).filter(Boolean).slice(0, n);
        if (String(r?.decision || "").toLowerCase().startsWith("aprob")) {
            t.bajaNota = false;
            Object.assign(rev, { aprobadaPor: jefe.nombre, motivoJefe: motivo });
            t.notas = [...(t.notas || []), { agente: jefe.nombre, notas: [`Aprobé la pieza con nota ${rev.nota} tras ${vuelta} correcciones: ${motivo}`] }];
            await registrarLeccion(fs, { puesto: revisor, texto: `Tu jefe ${jefe.nombre} aprobó una pieza que tenías en bucle: ${motivo}`, origen: `su jefe (${jefe.nombre})`, ref: p.id }).catch(() => {});
            h.termina(rol, `Aprobó la pieza con nota ${rev.nota}/10: ${motivo}`, "Aprobé la pieza");
            return h.siguiente("revisar");
        }
        const cg = filtrarPedidos(lista(r?.correcciones_guion, 3), t.guion).validas, cb = filtrarPedidos(lista(r?.correcciones_banner, 2), t.guion, "banner").validas;
        if (cg.length || cb.length) Object.assign(rev, { correcciones_guion: cg, correcciones_banner: cb });
        const guia = String(r?.al_revisor || "").trim().slice(0, 600);
        if (guia) {
            t.guiaRevisor = { jefe: jefe.nombre, texto: guia };
            await registrarLeccion(fs, { puesto: revisor, texto: guia, origen: `su jefe (${jefe.nombre})`, ref: p.id }).catch(() => {});
        }
        h.termina(rol, `Cambió el camino: ${motivo}${cg.length || cb.length ? ` · deja: ${[...cg, ...cb].join(" | ")}` : ""}${guia ? ` · a ${revisor?.nombre || "el revisor"}: ${guia}` : ""}`, "Cambié el camino");
        return irACorregir(h, p);
    },
    async corregir_guion(h, p, env, fs) {
        const t = p.trabajo;
        const regla = reglaVariedad(h.config), concepto = regla.activa ? conceptoPorId(t.concepto) : null;
        const pedir = (extra = "") => h.llamar("guionista", SIS_GUION(),
            `Corrige esta pieza según el revisor y devuelve el JSON completo {"guion": {...}, "caption": "..."}.\nCorrecciones: ${t.revision.correcciones_guion.join(" | ")}\nPieza actual: ${vistaGuion(t.guion)}\n${directivaConcepto(concepto, regla)}${extra}`);
        t.guion = await pedir();
        await verificarVariedad(h, fs, p, t, (errores) => pedir(`\nTU CORRECCIÓN ROMPIÓ LA VARIEDAD: ${errores.join(" | ")}\nEntrega el guion completo corregido.`));
        h.termina("guionista", "Aplicó: " + t.revision.correcciones_guion.join(" | "), "Corregido");
        // El guion corregido cambia las escenas: el animador las vuelve a escribir antes de seguir con la vuelta (después de que lo revise su jefe).
        return alJefe(h, p, "guion", "guionista", { k: "corregir_guion", tras: t.revision.correcciones_banner?.length ? "corregir_banner" : "revisar" });
    },
    async corregir_banner(h, p) {
        const t = p.trabajo;
        t.banner = await h.llamar("disenador", SIS_BANNER(),
            `Corrige el banner según el revisor y devuelve {"banner": {...}, "caption_banner": "..."}.\nCorrecciones: ${t.revision.correcciones_banner.join(" | ")}\nBanner actual: ${JSON.stringify(t.banner)}`);
        h.termina("disenador", "Aplicó: " + t.revision.correcciones_banner.join(" | "), "Corregido");
        return alJefe(h, p, "banner", "disenador", { k: "corregir_banner" });
    },

    /* ---------- Jefe de área: revisa cada entrega de su gente; aprueba o la devuelve (a quien la hizo o a otro de su área) ---------- */
    async revision_jefe(h, p, env, fs) {
        const t = p.trabajo, rj = t.revJefe;
        if (!rj) return h.siguiente("banner");
        const jefe = h.equipo["agente:" + rj.jefe], autor = h.equipo[rj.rolRehace || rj.rol];
        if (!jefe) { delete t.revJefe; return continuar(h, p, rj.cont); }
        const rol = "agente:" + jefe.id, info = QUE_JEFE[rj.que], { maxDevoluciones } = reglaJefes(h.config);
        // Sin entrega no hay nada que aprobar: antes el jefe respondía «Aprobado: no hay entrega para evaluar» y la pieza seguía vacía.
        // Se devuelve sola (sin gastar una llamada al modelo) a quien la tenía que hacer.
        if (sinEntrega(t, rj.que)) {
            const motivoVacio = `No llegó ${info.txt}: no hay nada que revisar`;
            if (rj.historial.length >= maxDevoluciones) {
                h.termina(rol, `${motivoVacio} y ya se devolvió ${rj.historial.length} veces.`, "Sin entrega", "error");
                throw new Error(`${autor?.nombre || "El equipo"} no entregó ${info.txt} tras ${rj.historial.length} devoluciones.`);
            }
            rj.historial.push({ a: autor?.nombre || rj.rol, motivo: motivoVacio, correcciones: [`Entrega ${info.txt} completa`], enfoque: "" });
            rj.rolRehace = rj.rolRehace || rj.rol;
            h.termina(rol, `Devuelto a ${autor?.nombre || "quien lo hizo"}: ${motivoVacio}`, "Devolví la entrega");
            h.empieza(rj.rolRehace, `Rehacer ${info.corto} (devuelto por ${jefe.nombre}, vez ${rj.historial.length})`);
            return "rehacer_jefe";
        }
        const gente = companerosDe(h.config, agentesDe(h.equipo), jefe);
        const antes = rj.historial.map((x, i) => `- devolución ${i + 1} a ${x.a}: ${x.motivo}${x.correcciones.length ? ` · ${x.correcciones.join(" | ")}` : ""}${x.enfoque ? ` · otro camino: ${x.enfoque}` : ""}`).join("\n");
        const r = await h.llamar(rol, `${reglasDeEntrega(rj.que, h.config, t.guion?.guion || t.guion)}\n\nRespondes SOLO JSON.`, `Eres ${jefe.nombre}, jefe del área. ${autor?.nombre || "Tu equipo"} te entregó ${info.txt}. Antes de que siga, revisa que cumpla lo que se pidió y las reglas de arriba.
Tú NO la corriges: la apruebas o la devuelves. Devuélvela solo por algo que de verdad esté mal o falte y que quien la hizo PUEDA arreglar dentro de su entrega, con correcciones concretas (no por gustos).
NO inventes requisitos: pide solo lo que está en «Lo que se pidió», en las reglas de arriba o en las lecciones del dueño. Nada de colores, fondos, íconos, tamaños de letra, escenas o elementos que nadie pidió, y ningún color fuera de la paleta de las reglas. El estilo y las ideas visuales son decisión de quien hizo la entrega (tiene libertad creativa): no se devuelven. Cada devolución gasta cuota de los modelos: si lo esencial está bien, apruébala. Ignora «escenas_codigo», «hyperframes» y el «tipo» de las escenas animadas: los pone el sistema.
QUÉ ENTRA EN ESTA ENTREGA: ${info.alcance}
Las lecciones del dueño hablan de todo el video: aplica solo las que tocan a esta entrega.
Si ya la devolviste y vuelve con el mismo problema, cambia de camino: pide otro enfoque y, si alguien de tu área lo haría mejor, asígnaselo.
Lo que se pidió: ${encargoDe(t, rj.que)}
Lecciones del dueño: ${t.ctx?.lecciones || "ninguna"}
${antes ? `Lo que ya devolviste:\n${antes}\n` : ""}Tu área (quién puede rehacerlo):
${gente.map(a => `- ${a.id}: ${a.nombre}, ${a.rol}`).join("\n") || "- (solo quien lo hizo)"}
Lo que entregó:
${entregaDe(t, rj.que)}
${rj.que === "guion" ? datosMedidos(t.guion) + "\n" : ""}Devuelve {"veredicto": "aprobado" | "devuelto", "motivo": "una frase", "correcciones": ["máx. 3, concretas"], "enfoque": "otro camino si el anterior no funcionó, o \\"\\"", "asignar_a": "id de quien lo rehace"}`);
        let motivo = String(r?.motivo || "").trim().slice(0, 400);
        const pedidas = (Array.isArray(r?.correcciones) ? r.correcciones : []).map(s => String(s).trim()).filter(Boolean).slice(0, 3);
        // En la animación en HTML no se filtra: ahí los pedidos son visuales. En la receta sí: lo que ya comprobó el código no se devuelve.
        // Si todo lo pedido era falso o imposible, la entrega sigue.
        const esReceta = rj.que === "animacion" && motorDePieza(t.guion?.guion || t.guion, h.config) === "estudio";
        const filtro = esReceta ? pedidosValidosReceta(pedidas.length ? pedidas : [motivo]) : rj.que === "animacion" ? { validas: pedidas, descartadas: [] } : filtrarPedidos(pedidas.length ? pedidas : [motivo], t.guion, rj.que);
        const correcciones = pedidas.length ? filtro.validas : [];
        const devuelto = String(r?.veredicto || "").toLowerCase().startsWith("devuel") && filtro.validas.length > 0;
        const descartado = filtro.descartadas.length ? ` · descartado: ${filtro.descartadas.join(" | ")}` : "";
        // El motivo también llega a quien corrige y queda como lección: si repite un pedido descartado, se usa lo que sí hay que hacer.
        let enfoque = String(r?.enfoque || "").trim().slice(0, 500);
        if (devuelto && rj.que !== "animacion") {
            if (filtrarPedidos([motivo], t.guion, rj.que).descartadas.length) motivo = filtro.validas[0].slice(0, 400);
            if (enfoque) enfoque = filtrarPedidos([enfoque], t.guion, rj.que).validas[0] || "";
        }
        if (devuelto && esReceta) {
            if (pedidosValidosReceta([motivo]).descartadas.length) motivo = String(filtro.validas[0]).slice(0, 400);
            if (enfoque && pedidosValidosReceta([enfoque]).descartadas.length) enfoque = "";
        }
        if (!devuelto || rj.historial.length >= maxDevoluciones) {
            // Aprobado, o se agotaron las devoluciones: sigue y lo pendiente le llega al revisor como nota (la pieza nunca se descarta).
            // Una sola nota por jefe (la última): así no se repite la misma observación en cada vuelta.
            if (devuelto) t.notas = [...(t.notas || []).filter(x => x.agente !== jefe.nombre), { agente: jefe.nombre, notas: [motivo, ...correcciones].filter(Boolean).slice(0, 4) }];
            h.termina(rol, devuelto ? `Sigue sin convencerle tras ${rj.historial.length} devoluciones: ${motivo}. Pasa con esa nota para el revisor.` : `Aprobado${descartado || (motivo ? ": " + motivo : "")}`, devuelto ? "Pasa con observaciones" : "Aprobado");
            delete t.revJefe;
            return continuar(h, p, rj.cont);
        }
        const elegido = gente.find(a => a.id === String(r?.asignar_a || "").trim()) || autor;
        const rolRehace = rolDe(h.equipo, elegido, rj.rol);
        rj.historial.push({ a: elegido?.nombre || rolRehace, motivo, correcciones, enfoque });
        rj.rolRehace = rolRehace;
        if (autor) await registrarLeccion(fs, { puesto: autor, texto: motivo || correcciones[0], origen: `su jefe (${jefe.nombre})`, ref: p.id }).catch(() => {});
        h.termina(rol, `Devuelto a ${elegido?.nombre || "quien lo hizo"}: ${motivo}${correcciones.length ? ` · ${correcciones.join(" | ")}` : ""}${enfoque ? ` · otro camino: ${enfoque}` : ""}${descartado}`, "Devolví la entrega");
        h.empieza(rolRehace, `Rehacer ${info.corto} (devuelto por ${jefe.nombre}, vez ${rj.historial.length})`);
        return "rehacer_jefe";
    },
    async rehacer_jefe(h, p, env, fs) {
        const t = p.trabajo, rj = t.revJefe;
        if (!rj) return h.siguiente("banner");
        const d = rj.historial[rj.historial.length - 1] || {}, rol = rj.rolRehace || rj.rol;
        const jefe = h.equipo["agente:" + rj.jefe];
        const orden = `${jefe?.nombre || "Tu jefe"} devolvió esta entrega: ${d.motivo || ""}\nCorrecciones: ${(d.correcciones || []).join(" | ") || "-"}${d.enfoque ? `\nCambia de camino: ${d.enfoque}` : ""}`;
        let hecho = "Rehízo: " + ((d.correcciones || []).join(" | ") || d.motivo || "");
        if (rj.que === "guion") {
            const pedir = (extra = "") => h.llamar(rol, SIS_GUION(), `${orden}\nCorrígelo y devuelve el JSON completo {"guion": {...}, "caption": "..."}.\nPieza actual: ${vistaGuion(t.guion)}${extra}`);
            let res = await pedir();
            const malos = tiposInvalidos(res.guion || res);
            if (malos.length) res = await pedir(`\nTU RESPUESTA ANTERIOR TIENE ESTOS PROBLEMAS: ${malos.join(" | ")}\nEntrega el guion completo corregido.`);
            t.guion = res;
            if (t.rechazo) t.rechazo.guionNuevo = true;
        } else if (rj.que === "animacion") {
            const g = t.guion.guion || t.guion, motor = motorDePieza(g, h.config);
            const pedido = (extra = "") => `${orden}\nGuion: ${sinCodigo(g)}\n${OBRA_ACTUAL(g)}\n(corrígelo; reescribe partes enteras si hace falta)${extra}\n${DEVUELVE_ANIMADOR(motor)}`;
            let resp = await h.llamar(rol, SIS_ANIMADOR_M(motor), pedido());
            let res = leerAnimacion(resp, g, motor);
            if (res.error) {
                resp = await h.llamar(rol, SIS_ANIMADOR_M(motor), pedido(`\nTU RESPUESTA ANTERIOR NO SIRVIÓ: ${res.error}\nRespuesta anterior: ${JSON.stringify(resp).slice(0, 12000)}\nEntrega la respuesta completa corregida.`));
                res = leerAnimacion(resp, g, motor);
            }
            if (res.error) hecho = `No logró rehacerla (${recortar(res.error, 200)}); queda la anterior`;
            else {
                aplicarAnimacion(g, res, motor);
                if (motor !== "python") await anotarComponentes(h, fs, p, res);
            }
        } else {
            t.banner = await h.llamar(rol, SIS_BANNER(), `${orden}\nDevuelve {"banner": {...}, "caption_banner": "..."}.\nBanner actual: ${JSON.stringify(t.banner)}`);
        }
        h.termina(rol, hecho, "Rehecho");
        if (!jefe) { delete t.revJefe; return continuar(h, p, rj.cont); }
        h.empieza("agente:" + jefe.id, `Revisar de nuevo ${QUE_JEFE[rj.que].corto}`, "Revisando de nuevo…");
        return "revision_jefe";
    },

    /* ---------- Rechazo del dueño: el jefe analiza y reparte; cada uno corrige lo suyo; Tomás vuelve a calificar ---------- */
    async rechazo_analizar(h, p, env, fs) {
        const t = p.trabajo, r = t.rechazo;
        const ctx = await contexto(fs);
        t.ctx = { ...t.ctx, lecciones: ctx.lecciones, aprendizaje: ctx.aprendizaje };
        const nom = (rol, def) => h.equipo[rol]?.nombre || def;
        const g = t.guion.guion || t.guion;
        const a = await h.llamar("jefe", "Respondes SOLO JSON.", `El dueño RECHAZÓ esta pieza. Su motivo: «${r.motivo}»
Eres el jefe: NO corriges tú. Analiza el motivo y reparte la corrección a quien le corresponde, con instrucciones concretas.
Equipo:
- "guion" → ${nom("guionista", "guionista")} (guionista): textos en pantalla, locución, estructura y orden de las escenas, caption del Reel.
- "animacion" → ${nom("animador", "animador")} (animador): el código de cada escena del Reel: lo que se ve y cómo se mueve (composición, efectos, transiciones, ritmo, metáforas visuales, tamaños, legibilidad del texto animado).
- "banner" → ${nom("disenador", "diseñador")} (diseñador): el banner y su caption.
- "codigo" → ${nom("desarrollador", "desarrollador")} (desarrollador): SOLO fallos de los scripts de Python que afectan a TODAS las piezas (motor de render, fondo, marca de agua, cierre de marca, voz en off, validación, plantillas del banner). Lo que solo pasa en esta pieza NO es suyo.
Reglas: todo lo visual de las escenas animadas es de animación, no del desarrollador. Si el guion cambia, la animación se rehace sola. Deja "" a quien no tenga nada que hacer. Un motivo puede repartirse entre varios.
Lecciones del dueño: ${t.ctx.lecciones || "ninguna"}${aprende(t, "jefe")}
Pieza (tipo ${t.ctx.tipo || "?"}, tema «${t.plan.tema?.titulo || "?"}»):
REEL: ${sinCodigo(t.guion).slice(0, 5000)}
Escenas animadas: ${(g.escenas || []).map((e, i) => `${i + 1}. ${e.tipo || "?"}`).join(", ")}
BANNER: ${JSON.stringify(t.banner).slice(0, 1500)}
${t.informe ? `Informe de la vista previa: ${recortar(t.informe, 1500)}` : ""}
Devuelve {"analisis": "una o dos frases: qué falló y de quién es", "guion": "", "animacion": "", "banner": "", "codigo": ""}`);
        const txt = (k) => String(a?.[k] || "").trim().slice(0, 1200);
        Object.assign(r, { analisis: txt("analisis"), guion: txt("guion"), animacion: txt("animacion"), banner: txt("banner"), codigo: txt("codigo") });
        if (!r.guion && !r.animacion && !r.banner && !r.codigo) r.guion = r.motivo;   // el jefe no repartió nada: que al menos se corrija la pieza
        if (r.guion && !r.animacion) r.animacion = "El guion cambió: reescribe las escenas para que sigan el guion corregido.";
        const quien = { guion: nom("guionista", "Guionista"), animacion: nom("animador", "Animador"), banner: nom("disenador", "Diseñador"), codigo: nom("desarrollador", "Desarrollador") };
        const reparto = ["guion", "animacion", "banner", "codigo"].filter(k => r[k]).map(k => `${quien[k]} (${k === "animacion" ? "animación" : k === "codigo" ? "código" : k}): ${r[k]}`);
        h.termina("jefe", `${r.analisis || "Analizó el rechazo"}\n${reparto.join("\n")}`, "Repartí la corrección");
        Object.assign(h.extra, { rechazo: { ...(p.rechazo || {}), estado: "corrigiendo", motivo: r.motivo, analisis: r.analisis, asignado: Object.fromEntries(["guion", "animacion", "banner", "codigo"].filter(k => r[k]).map(k => [k, { agente: quien[k], tarea: r[k] }])) } });
        if (r.codigo) {
            const res = await pedirCambio(env, { origen: "rechazo", pedido: `${nom("jefe", "El jefe")} analizó el rechazo del dueño y te asigna esto: ${r.codigo}\nMotivo del dueño: ${r.motivo}`, contexto: resumenPieza(p), propuestaId: p.id, quien: p.rechazadaPor || "" }, fs).catch(err => ({ omitido: err.message }));
            h.progreso.push({ rol: "desarrollador", agente: quien.codigo, paso: "Arreglar los scripts por tu rechazo", estado: res?.omitido ? "error" : "hecho", inicio: new Date().toISOString(), fin: new Date().toISOString(),
                detalle: res?.omitido ? `No se pudo pasar: ${res.omitido}` : "Quedó como cambio de código ligado a esta propuesta; lo apruebas o rechazas aparte." });
        }
        r.cola = ["guion", "animacion", "banner"].filter(k => r[k]);
        if (!r.cola.length) {
            // Solo era de código: la pieza sigue rechazada y el arreglo de los scripts corre por su lado.
            await fs.lote([...h.cambios,
                { ruta: `Propuestas/${p.id}`, datos: { estado: "rechazada", etapa: "", trabajo: null, progreso: h.progreso, agentes: p.agentes || {}, rechazo: { ...h.extra.rechazo, estado: "delegado" }, actualizadaEn: new Date() } },
                { ruta: "Oficina/produccion", datos: { enCurso: "", paso: null } }]);
            return "fin";
        }
        return siguienteRechazo(h, t);
    },
    async rechazo_guion(h, p) {
        const t = p.trabajo, r = t.rechazo;
        // Las escenas animadas llevan como «tipo» el nombre del código: la guionista las ve como guion libre (solo el cierre lleva tipo).
        const g = t.guion.guion || t.guion;
        const libre = { guion: { ...g, escenas: (g.escenas || []).map(e => e?.tipo === "cierre" ? e : Object.fromEntries(Object.entries(e || {}).filter(([k]) => k !== "tipo"))) }, caption: t.guion.caption || "" };
        const pedir = (extra = "") => h.llamar("guionista", SIS_GUION(), `El dueño rechazó esta pieza (motivo: «${r.motivo}») y ${h.equipo.jefe?.nombre || "el jefe"} te asigna esta corrección: ${r.guion}
Corrígela y devuelve el JSON completo {"guion": {...}, "caption": "..."}.
Pieza actual: ${sinCodigo(libre)}${extra}`);
        let res = await pedir();
        const malos = tiposInvalidos(res.guion || res);
        if (malos.length) res = await pedir(`\nTU RESPUESTA ANTERIOR TIENE ESTOS PROBLEMAS: ${malos.join(" | ")}\nEntrega el guion completo corregido.`);
        t.guion = res;
        r.guionNuevo = true;   // el código anterior ya no sirve: el animador escribe las escenas desde cero
        h.termina("guionista", "Aplicó: " + r.guion, "Guion corregido");
        return alJefe(h, p, "guion", "guionista", { k: "rechazo" });
    },
    async rechazo_animacion(h, p, env, fs) {
        const t = p.trabajo, r = t.rechazo;
        const g = t.guion.guion || t.guion;
        const motor = r.guionNuevo ? motorAnimador(h.config) : motorDePieza(g, h.config);
        const actual = !r.guionNuevo && (g.escenas_codigo || g.hyperframes || g.estudio)
            ? `\n${OBRA_ACTUAL(g)}\n(corrígelo; reescribe partes enteras si hace falta)`
            : "\nEl guion se corrigió: anima cada escena desde cero.";
        const pedido = (extra = "") => `El dueño rechazó este Reel (motivo: «${r.motivo}») y ${h.equipo.jefe?.nombre || "el jefe"} te asigna esta corrección: ${r.animacion}
Guion: ${sinCodigo(g)}${actual}${extra}
${DEVUELVE_ANIMADOR(motor)}`;
        let resp = await h.llamar("animador", SIS_ANIMADOR_M(motor), pedido());
        let res = leerAnimacion(resp, g, motor);
        if (res.error) {
            resp = await h.llamar("animador", SIS_ANIMADOR_M(motor), pedido(`\nTU RESPUESTA ANTERIOR NO SIRVIÓ: ${res.error}\nRespuesta anterior: ${JSON.stringify(resp).slice(0, 12000)}\nEntrega la respuesta completa corregida.`));
            res = leerAnimacion(resp, g, motor);
        }
        if (res.error) throw new Error(res.error);
        aplicarAnimacion(g, res, motor);
        if (motor !== "python" && fs) await anotarComponentes(h, fs, p, res);
        h.termina("animador", "Aplicó: " + r.animacion, "Escenas corregidas");
        return alJefe(h, p, "animacion", "animador", { k: "rechazo" });
    },
    async rechazo_banner(h, p) {
        const t = p.trabajo, r = t.rechazo;
        t.banner = await h.llamar("disenador", SIS_BANNER(), `El dueño rechazó esta pieza (motivo: «${r.motivo}») y ${h.equipo.jefe?.nombre || "el jefe"} te asigna esta corrección del banner: ${r.banner}
Devuelve {"banner": {...}, "caption_banner": "..."}.
Banner actual: ${JSON.stringify(t.banner)}`);
        h.termina("disenador", "Aplicó: " + r.banner, "Banner corregido");
        return alJefe(h, p, "banner", "disenador", { k: "rechazo" });
    }
};

/** Siguiente corrección repartida por el jefe; al terminar, Tomás vuelve a calificar (con su bucle de nota mínima). */
function siguienteRechazo(h, t) {
    const k = (t.rechazo.cola || []).shift();
    if (!k) { h.empieza("revisor", "Calificar la pieza corregida"); return "revisar"; }
    const info = { guion: ["guionista", "Corregir el guion por tu rechazo"], animacion: ["animador", "Corregir la animación por tu rechazo"], banner: ["disenador", "Corregir el banner por tu rechazo"] }[k];
    h.empieza(info[0], info[1]);
    return "rechazo_" + k;
}

/** Toma el siguiente rechazo en cola y lo pone en producción (la misma propuesta): el jefe lo analiza en el próximo turno. */
async function empezarRechazo(env, fs, prod) {
    const cola = [...(prod.rechazos || [])];
    let p = null;
    while (cola.length && !p) {
        const x = await fs.get(`Propuestas/${cola.shift()}`).catch(() => null);
        if (x && x.estado === "rechazada" && x.rechazo?.estado === "por_analizar" && x.guion && x.banner) p = x;
    }
    if (!p) { await fs.set("Oficina/produccion", { rechazos: cola }); return { nada: true }; }
    const equipo = await cargarEquipo(fs);
    const motivo = p.rechazo.motivo || p.motivo || "";
    const trabajo = {
        ctx: { tipo: p.tipo || "educativo" },
        plan: { tema: p.tema || {}, banner_tema: p.banner_tema || {}, slug: p.slug || "" },
        guion: { guion: p.guion, caption: p.caption || "" },
        banner: { banner: p.banner, caption_banner: p.caption_banner || "" },
        notas: p.notas || [], informe: textoInforme(p.previa?.informe) || "",
        rechazo: { motivo }
    };
    const progreso = (Array.isArray(p.progreso) ? p.progreso : []).map(x => x.rol === "jefe" && x.estado === "trabajando" ? { ...x, detalle: "", inicio: new Date().toISOString() } : x);
    await fs.lote([
        { ruta: `Propuestas/${p.id}`, datos: { estado: "produciendo", etapa: "rechazo_analizar", vuelta: 0, fallosEtapa: 0, pausada: false, error: "", trabajo, progreso,
            rechazo: { ...p.rechazo, estado: "analizando" }, rechazosPrevios: [...(p.rechazosPrevios || []), { motivo, en: p.rechazadaEn || new Date(), por: p.rechazadaPor || "" }].slice(-5), actualizadaEn: new Date() } },
        { ruta: "Oficina/produccion", datos: { enCurso: p.id, enCursoDesde: new Date(), paso: null, pausada: false, rechazos: cola } },
        ...(equipo.jefe ? [{ ruta: `Agentes/${equipo.jefe.id}`, datos: { estado: "trabajando", burbuja: "Analizando tu rechazo…", actualizadoEn: new Date() } }] : [])
    ]);
    return { id: p.id, rechazo: true };
}

/** Lo que sigue cuando el jefe aprueba (o se agotan sus devoluciones): retoma el flujo donde iba. */
function continuar(h, p, cont) {
    const t = p.trabajo;
    switch (cont?.k) {
        case "animar": return despuesDeAnimar(h, p, t);
        case "corregir_guion":
            t.tras_animar = cont.tras || "revisar";
            h.empieza("animador", "Reescribir las escenas con el guion corregido");
            return "animar";
        case "corregir_banner":
            p.vuelta = (p.vuelta || 0) + 1;
            h.empieza("revisor", "Volver a calificar");
            return "revisar";
        case "rechazo": return siguienteRechazo(h, t);
        default: return h.siguiente(cont?.desde || "banner");
    }
}
/** Después de animar: en una vuelta de corrección se sigue por donde iba (no se repite el banner); si no, el flujo normal. */
function despuesDeAnimar(h, p, t) {
    if (!t.tras_animar) return h.siguiente("animar");
    const sigue = t.tras_animar; delete t.tras_animar;
    if (sigue === "corregir_banner") { h.empieza("disenador", `Corregir el banner (vuelta ${(p.vuelta || 0) + 1})`); return "corregir_banner"; }
    p.vuelta = (p.vuelta || 0) + 1;
    h.empieza("revisor", "Volver a calificar");
    return "revisar";
}
/** Manda a corregir lo que pidió el revisor (o su jefe). */
function irACorregir(h, p) {
    const rev = p.trabajo.revision || {}, vuelta = p.vuelta || 0, { vueltas, limitada } = reglaNota(h.config);
    if (!rev.correcciones_guion?.length && !rev.correcciones_banner?.length) rev.correcciones_guion = ["Súbele la calidad: gancho más fuerte en los primeros 2 segundos, un beneficio concreto para el dueño de negocio y cierre claro con JDT."];
    const de = `(vuelta ${vuelta + 1}${limitada ? ` de ${vueltas}` : ""})`;
    if (rev.correcciones_guion?.length) { h.empieza("guionista", `Corregir el guion ${de}`); return "corregir_guion"; }
    h.empieza("disenador", `Corregir el banner ${de}`);
    return "corregir_banner";
}

/* ---------- Jefes de área (Oficina/config.jefes): revisan cada entrega de su gente antes de que siga ---------- */
export const JEFES_BASE = { activa: true, maxDevoluciones: 2, intervenirCada: 3 };
/** activa: si los jefes revisan · maxDevoluciones: veces que un jefe puede devolver una misma entrega (0 = no revisan)
 *  · intervenirCada: cada cuántas vueltas sin aprobar entra el jefe del revisor o del QA (0 = nunca). */
export function reglaJefes(config) {
    const c = config?.jefes || {};
    const n = (v, def, min, max) => { const x = Math.floor(Number(v)); return Number.isFinite(x) && x >= min && x <= max ? x : def; };
    const activa = c.activa !== false;
    return { activa, maxDevoluciones: activa ? n(c.maxDevoluciones, JEFES_BASE.maxDevoluciones, 0, 5) : 0, intervenirCada: activa ? n(c.intervenirCada, JEFES_BASE.intervenirCada, 0, 10) : 0 };
}
const QUE_JEFE = {
    guion: { txt: "el guion y el caption del Reel", corto: "el guion",
        alcance: "El guion es solo texto (JSON con escenas: qué se ve, voz y texto en pantalla) y el caption. NO tiene HTML, CSS, colores, fondos, tamaños ni logo: eso lo hace la animadora. El cierre (logo, «Hablemos de tu proyecto», @technologicsjdt) lo pone el sistema. Juzga el mensaje: gancho, claridad, beneficio, que siga el brief y el formato." },
    animacion: { txt: "la animación del Reel (el código de las escenas)", corto: "la animación",
        alcance: "Juzga solo las escenas que pide el guion (todas menos el cierre). La escena de cierre con el logo y el llamado a la acción la AÑADE EL SISTEMA después: no la pidas. No pidas imágenes ni archivos (no hay assets/logo.png): solo existe lo que está en las reglas de arriba. Si la entrega es una receta de JDT Estudio (fichas con personajes y kit), el dibujo, los colores, los tamaños y el espacio los pone el sistema: juzga si se entiende la historia, si cada escena muestra lo que dice la voz y si hay un problema y una solución. Si es HTML, juzga también legibilidad, contraste, que nada se encime y movimiento." },
    banner: { txt: "el banner y su caption", corto: "el banner",
        alcance: "El banner solo tiene los campos del formato de arriba; NO inventes campos (logo, fondo, color, margen, servicio...): los colores, el logo y el diseño los pone la plantilla. El icono debe ser uno de la lista permitida. Juzga el texto: título, puntos, CTA, caption y que respete los límites." }
};
/** Lista de agentes activos del equipo cargado (cada uno está como «agente:<id>»). */
const agentesDe = (equipo) => Object.entries(equipo || {}).filter(([k]) => k.startsWith("agente:")).map(([, a]) => a);
/** El líder del área del agente (Oficina/config.areas[].lider), si es otra persona. */
export function liderDe(config, agentes, ag) {
    if (!ag) return null;
    const ar = areasDe(config).find(a => a.id === areaIdDe(config, ag));
    const l = ar?.lider ? agentes.find(a => a.id === ar.lider && a.activo !== false) : null;
    return l && l.id !== ag.id ? l : null;
}
/** Quienes trabajan en el área del líder (sin él): a ellos puede pasarles una entrega devuelta. */
export function companerosDe(config, agentes, lider) {
    if (!lider) return [];
    const id = areaIdDe(config, lider);
    return agentes.filter(a => a.id !== lider.id && a.activo !== false && areaIdDe(config, a) === id);
}
/** La clave del equipo con la que se llama a ese agente: su puesto del flujo si lo tiene, o «agente:<id>». */
function rolDe(equipo, ag, preferido) {
    if (!ag) return preferido;
    if (equipo[preferido]?.id === ag.id) return preferido;
    const k = ["guionista", "animador", "disenador", "revisor", "investigador"].find(r => equipo[r]?.id === ag.id);
    return k || "agente:" + ag.id;
}
/**
 * El Reel y el banner del mismo turno son dos publicaciones con temas distintos. El revisor no lo sabía: calificaba el Reel con el tema
 * del banner (4/10), el jefe de redacción lo devolvía al suyo, y así se iban las 3 correcciones (2026-12-24).
 */
export function temasDe(t) {
    const reel = t.plan?.tema?.titulo || "?", banner = t.plan?.banner_tema?.titulo || "?";
    return `SON DOS PUBLICACIONES APARTE, CADA UNA CON SU TEMA. Califica cada una SOLO contra el suyo y nunca pidas que una hable del tema de la otra ni que coincidan:
- Tema del REEL: ${reel}${t.plan?.brief_guion ? ` · encargo: ${recortar(t.plan.brief_guion, 500)}` : ""}
- Tema del BANNER: ${banner}${t.plan?.brief_banner ? ` · encargo: ${recortar(t.plan.brief_banner, 300)}` : ""}`;
}
/** Lo que se le pidió a quien entregó (para que el jefe compare). */
function encargoDe(t, que) {
    const tema = `Tema: ${t.plan?.tema?.titulo || "?"} · tipo ${t.ctx?.tipo || "?"}`;
    const rev = t.revision, rech = t.rechazo;
    const extra = [
        rech?.motivo && `El dueño rechazó la pieza: «${rech.motivo}»${rech[que] ? `; a esta entrega le tocaba: ${rech[que]}` : ""}`,
        que === "guion" && rev?.correcciones_guion?.length && `Correcciones del revisor: ${rev.correcciones_guion.join(" | ")}`,
        que === "banner" && rev?.correcciones_banner?.length && `Correcciones del revisor: ${rev.correcciones_banner.join(" | ")}`
    ].filter(Boolean).join("\n");
    const base = que === "guion" ? `${tema}\nBrief del jefe: ${t.plan?.brief_guion || "-"}`
        : que === "banner" ? `Tema del banner: ${t.plan?.banner_tema?.titulo || "?"}\nBrief del jefe: ${t.plan?.brief_banner || "-"}`
        : `${tema}\nAnimar cada escena del guion (menos el cierre) cumpliendo el contrato de arriba: legible, nada encimado, con contraste y movimiento.\nGuion: ${vistaGuion(t.guion).slice(0, 3000)}`;
    return (base + (extra ? "\n" + extra : "")).slice(0, 4500);
}
/** La entrega, recortada a lo que el jefe necesita leer. */
/** ¿La entrega llegó vacía? (p. ej. la animación sin HTML ni código, o un guion sin escenas). */
export function sinEntrega(t, que) {
    if (que === "guion") return !((t.guion?.guion || t.guion)?.escenas?.length);
    if (que === "banner") return !t.banner || !Object.keys(t.banner.banner || t.banner).length;
    const g = t.guion?.guion || t.guion;
    return !g?.estudio?.escenas?.length && !String(g?.hyperframes || "").trim() && !Object.keys(g?.escenas_codigo || {}).length;
}
function entregaDe(t, que) {
    if (que === "guion") return vistaGuion(t.guion).slice(0, 5000);
    if (que === "banner") return JSON.stringify(t.banner).slice(0, 2000);
    return OBRA_ACTUAL(t.guion?.guion || t.guion).slice(0, 14000);
}
/** Las reglas con las que el jefe juzga cada entrega (las mismas que validan los scripts). */
function reglasDeEntrega(que, config, g) {
    if (que === "guion") return `${FORMATO_GUION}\n\n${REGLAS_CAPTION}`;
    if (que === "banner") return `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}`;
    const motor = motorDePieza(g, config);
    return SIS_ANIMADOR_M(motor) + (motor === "estudio" ? `\n\n${PARA_EL_JEFE}` : "");
}
/** Al terminar una entrega: si el área del autor tiene jefe (y no es él mismo), pasa por su revisión antes de seguir. */
function alJefe(h, p, que, rol, cont) {
    const { maxDevoluciones } = reglaJefes(h.config);
    const autor = h.equipo[rol];
    const jefe = maxDevoluciones > 0 ? liderDe(h.config, agentesDe(h.equipo), autor) : null;
    if (!jefe) return continuar(h, p, cont);
    p.trabajo.revJefe = { que, rol, cont, jefe: jefe.id, historial: [] };
    h.empieza("agente:" + jefe.id, `Revisar ${QUE_JEFE[que].corto} de ${autor?.nombre || rol}`, "Revisando una entrega…");
    return "revision_jefe";
}

/* ---------- Instrucciones de cada área (Oficina/config.areas[].instrucciones) ---------- */
const AREAS_FABRICA = [{ id: "contenido", nombre: "Contenido" }, { id: "it", nombre: "IT" }];
const areasDe = (config) => (Array.isArray(config?.areas) && config.areas.length ? config.areas : AREAS_FABRICA);
/** Mismo criterio que el admin: el área del agente, o IT para el desarrollador y la SEO, o la primera. */
function areaIdDe(config, ag) {
    const ids = areasDe(config).map(a => a.id);
    const tecnico = ag.id === "desarrollador" || ag.id === "seo" || /desarroll|\bseo\b/i.test(ag.rol || "");
    return ag.area && ids.includes(ag.area) ? ag.area : (tecnico && ids.includes("it") ? "it" : ids[0]);
}
export function instruccionesArea(config, ag) {
    if (!ag) return "";
    const id = areaIdDe(config, ag);
    const ar = areasDe(config).find(a => a.id === id);
    const txt = String(ar?.instrucciones || "").trim().slice(0, 3000);
    return txt ? `INSTRUCCIONES DEL ÁREA ${ar.nombre || id} (obligatorias para ti; no cambian lo que el sistema te deja tocar):\n${txt}` : "";
}

/* ---------- Flujo editable (Oficina/config.flujo) ---------- */
// Los 5 pasos base siempre van y en este orden (cada uno necesita lo del anterior). Entre ellos se pueden
// meter otros agentes: aportan desde su rol y dejan notas que leen los pasos siguientes.
export const ETAPA_INFO = {
    investigar: { rol: "investigador", paso: "Buscar tendencias y temas" },
    planear: { rol: "jefe", paso: "Elegir tema, tipo y brief" },
    guion: { rol: "guionista", paso: "Escribir guion y caption" },
    animar: { rol: "animador", paso: "Escribir el código de las escenas" },
    banner: { rol: "disenador", paso: "Diseñar banner y caption" },
    revisar: { rol: "revisor", paso: "Calificar la pieza" }
};
const BASE_FLUJO = Object.keys(ETAPA_INFO);
export function flujoNormal(f) {
    const pasos = (Array.isArray(f?.pasos) ? f.pasos : []).map(x => x?.etapa ? { etapa: String(x.etapa) } : x?.agente ? { agente: String(x.agente) } : null).filter(Boolean);
    const base = pasos.filter(x => x.etapa).map(x => x.etapa);
    if (base.join() !== BASE_FLUJO.join() || pasos[0]?.etapa !== "investigar") return BASE_FLUJO.map(etapa => ({ etapa }));
    return pasos.slice(0, 15);
}
/** La parte del aprendizaje (oficina/aprendizaje.json + decisiones del dueño) que le toca a cada rol. */
export function aprende(t, rol) {
    const a = t?.ctx?.aprendizaje || {};
    const txt = [a.por_rol?.[rol], rol === "revisor" ? a.dueno : "", rol === "jefe" ? a.dueno_jefe : ""].filter(Boolean).join("\n");
    return txt ? `\n\n${txt}` : "";
}

function notasTxt(t, titulo = "Notas de otros agentes del flujo (aplícalas si no rompen las reglas)") {
    const n = (t.notas || []).filter(x => x.notas?.length);
    return n.length ? `\n${titulo}:\n${n.map(x => `- ${x.agente}: ${x.notas.join(" | ")}`).join("\n").slice(0, 2500)}` : "";
}

/** Paso de un agente agregado al flujo: revisa lo que hay desde su rol y deja notas. */
async function pasoExtra(h, p, i) {
    const t = p.trabajo || (p.trabajo = {});
    const x = (p.flujo || [])[i] || {};
    const rol = "agente:" + x.agente, ag = h.equipo[rol];
    if (!ag) { h.termina(rol, "El agente ya no existe o está inactivo: se saltó este paso."); return h.siguiente("extra:" + i); }
    const pieza = { tema: t.plan?.tema, tipo: t.ctx?.tipo, brief_guion: t.plan?.brief_guion, brief_banner: t.plan?.brief_banner, candidatos: t.plan ? undefined : t.candidatos, guion: t.guion, banner: t.banner, revision: t.revision };
    const r = await h.llamar(rol, "Respondes SOLO JSON.", `Estás dentro del flujo de producción de contenido de JDT TECHNOLOGICS: un Reel y un banner para Instagram que consigan clientes. Te toca aportar desde TU rol, con lo que sabes hacer, sobre lo que el equipo lleva hasta ahora.
No reescribas la pieza: deja notas concretas que los agentes siguientes (o el dueño, si eres el último) deben tener en cuenta. Si todo está bien desde tu rol, devuelve notas vacías.
Lo que hay hasta ahora: ${JSON.stringify(pieza).slice(0, 7000)}${notasTxt(t, "Notas que ya dejaron otros")}
Devuelve {"notas": ["máx. 5, concretas"], "resumen": "una línea"}`);
    const notas = (Array.isArray(r.notas) ? r.notas : []).map(String).filter(Boolean).slice(0, 5);
    t.notas = [...(t.notas || []), { agente: ag.nombre, notas }];
    h.termina(rol, notas.length ? "Notas: " + notas.join(" | ") : (r.resumen || "Sin observaciones"), notas.length ? "Dejó notas" : "Todo bien");
    return h.siguiente("extra:" + i);
}

/** Última etapa: deja la propuesta lista y manda a GitHub Actions a validarla con los scripts. */
async function cerrar(h, p, env, fs) {
    const t = p.trabajo, plan = t.plan || {}, rev = t.revision || {};
    if (t.bajaNota) {
        // Nunca se descarta: si se agotó el tope de vueltas la pieza llega a tu bandeja marcada con su nota para que decidas tú.
        const { minima } = reglaNota(h.config);
        await avisar(env, { titulo: "Pieza con nota baja en tu bandeja", cuerpo: `Tomás le puso ${rev.nota ?? "?"}/10 (mínimo ${minima}) y se agotaron las correcciones permitidas.`, etiqueta: `propuesta-${p.id}` }, fs).catch(() => {});
    }
    // La voz fuera de rango era el rechazo más común de GitHub: se mide aquí y se ajusta antes de enviar.
    const largo = largoVoz(t.guion);
    if (largo && (largo < VOZ_MIN || largo > VOZ_MAX) && !t.vozAjustada) {
        h.empieza("guionista", `Ajustar el largo de la voz (${largo} caracteres)`);
        const r = await h.llamar("guionista", `${FORMATO_GUION}\nRespondes SOLO JSON.`,
            `${pedidoVoz(t.guion)}\nDevuelve el JSON completo {"guion": {...}, "caption": "..."}.\nPieza actual: ${sinCodigo(t.guion)}`).catch(() => null);
        const g = r && (r.guion || r);
        if (g?.escenas && Math.abs(largoVoz(g) - 280) < Math.abs(largo - 280)) t.guion = { guion: conservarCodigo(g, t.guion.guion || t.guion), caption: r.caption || t.guion.caption || "" };
        t.vozAjustada = true;
        h.termina("guionista", `Voz: ${largo} → ${largoVoz(t.guion)} caracteres`, "Voz ajustada");
    }
    const propuesta = {
        estado: "validando", tipo: t.ctx.tipo, slug: plan.slug || slug(plan.tema?.titulo || "contenido"),
        tema: plan.tema || {}, banner_tema: plan.banner_tema || {},
        guion: t.guion.guion || t.guion, caption: t.guion.caption || "",
        banner: t.banner.banner || t.banner, caption_banner: t.banner.caption_banner || "",
        nota: Number(rev.nota) || 0, notaBaja: !!t.bajaNota, revision: rev, notas: t.notas || [], agentes: p.agentes || {}, reparaciones: 0, actualizadaEn: new Date(),
        ...(t.rechazo ? { rechazo: { ...(p.rechazo || {}), estado: "corregida" } } : {})
    };
    h.progreso.push({ rol: "scripts", agente: "GitHub", paso: "Validar con las reglas de los scripts", estado: "trabajando", inicio: new Date().toISOString() });
    await fs.set(`Propuestas/${p.id}`, { ...propuesta, progreso: h.progreso, etapa: "", trabajo: null, despachadoEn: null, redespachos: 0 });
    try {
        await despachar(env, "oficina-validar", { id: p.id, ...propuesta });
    } catch (err) {
        // GitHub no recibió el pedido: la pieza vuelve a «produciendo» y este paso se repite en el próximo turno
        // (antes quedaba en «validando» esperando 45 minutos una ejecución que nunca existió).
        h.progreso.pop();
        await fs.set(`Propuestas/${p.id}`, { estado: "produciendo", etapa: "cerrar", trabajo: p.trabajo }).catch(() => {});
        throw err;
    }
    await fs.set(`Propuestas/${p.id}`, { despachadoEn: new Date() }).catch(() => {});
    h.estado("revisor", "libre", `Nota ${propuesta.nota}/10`);
    h.estado("jefe", "esperando", "Validando con los scripts…");
    await fs.lote([...h.cambios, { ruta: "Oficina/produccion", datos: { enCurso: "", paso: null } }]).catch(() => {});
    return "fin";
}

/** GitHub Actions avisa el resultado de la validación. Si hay errores, el equipo los corrige solo. */
export async function validado(env, { id, ok, errores = [] }, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (ok) {
        const progreso = avance(p, { cerrar: { rol: "scripts", estado: "hecho", detalle: "Pasó todas las reglas de los scripts" }, agregar: [GITHUB("render", "Generar el video y el banner de muestra")] });
        await fs.set(`Propuestas/${id}`, { estado: "previsualizando", errores: [], progreso, actualizadaEn: new Date() });
        await despachar(env, "oficina-previa", { ...p, id });
        await moverEquipo(fs, "jefe", "trabajando", "Generando el video de muestra…");
        return { estado: "previsualizando" };
    }
    // Bucle sin progreso: la corrección devolvió los mismos errores (se comparan sin los números).
    const huella = (l) => [...new Set((l || []).map(e => String(e).replace(/\d+/g, "#").replace(/'[^']*'/g, "'…'")))].sort().join(" | ");
    const mismo = huella(errores) === huella(p.errores);
    const repetidos = mismo ? (p.mismoError || 0) + 1 : 0;
    if ((p.reparaciones || 0) >= MAX_REPARACIONES || repetidos >= MAX_MISMO_ERROR) {
        const motivo = repetidos >= MAX_MISMO_ERROR
            ? `El equipo no logró corregir el mismo error ${repetidos + 1} veces seguidas; se detuvo para no gastar más vueltas.`
            : `No pasó la validación después de ${MAX_REPARACIONES} correcciones.`;
        const progreso = avance(p, { cerrar: { rol: "scripts", estado: "error", detalle: `${motivo} ${errores.join(" · ")}`.slice(0, 1500) } });
        await fs.set(`Propuestas/${id}`, { estado: "descartada", errores, error: motivo, progreso, actualizadaEn: new Date() });
        await moverEquipo(fs, "jefe", "error", "Una propuesta no pasó la validación");
        await avisar(env, { titulo: "Una propuesta se descartó", cuerpo: `${p.tema?.titulo || ""} · ${motivo}`, etiqueta: `propuesta-${id}` }, fs).catch(() => {});
        return { estado: "descartada", motivo };
    }
    await aprenderDeValidacion(fs, errores).catch(() => {});
    // La corrección la hacen los modelos y puede tardar varios minutos (Lía reescribe su HTML): no se hace aquí,
    // porque GitHub espera la respuesta de este aviso solo 3 min y cortaba la conexión (timeout y re-envíos).
    // Se responde ya y el turno de cada minuto la atiende (repararPendientes), con el tiempo del cron.
    const progreso = avance(p, { cerrar: { rol: "scripts", estado: "error", detalle: errores.join(" · ").slice(0, 1500) }, agregar: [{ rol: "jefe", paso: "Repartir la corrección al equipo" }] });
    await fs.set(`Propuestas/${id}`, { estado: "reparando", errores, mismoError: repetidos, progreso, reparandoDesde: null, actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "trabajando", "Repartiendo la corrección…").catch(() => {});
    return { estado: "reparando" };
}

/** Turno del cron: corrige UNA propuesta que el validador rechazó (estado «reparando») y la manda a validar otra vez. */
export async function repararPendientes(env, fs = firestore(env)) {
    const ahora = new Date();
    const lista = (await propuestasEn(fs, ["reparando"], 10).catch(() => [])).filter(p => !p.pausada);
    // Una sola a la vez; si otro turno la tomó hace menos de 12 min, se respeta.
    const p = lista.find(x => !x.reparandoDesde || minutosDesde(x.reparandoDesde) >= 12);
    if (!p) return null;
    const id = p.id, errores = p.errores || [], repetidos = p.mismoError || 0;
    await fs.set(`Propuestas/${id}`, { reparandoDesde: ahora });
    let reparada;
    try {
        reparada = await reparar(env, fs, p, errores);
    } catch (err) {
        // Si un agente no logra corregir (respuesta mal armada, cuota…), no se responde 500 a GitHub:
        // la vuelta cuenta como una corrección y se valida otra vez; MAX_REPARACIONES y MAX_MISMO_ERROR cortan el bucle.
        const motivo = String(err?.message || err).slice(0, 600);
        const progreso = avance(p, { cerrar: { rol: "jefe", estado: "error", detalle: `No se pudo corregir: ${motivo}`.slice(0, 1500) }, agregar: [GITHUB("scripts", "Validar de nuevo con los scripts")] });
        await fs.set(`Propuestas/${id}`, { estado: "validando", errores, errorReparacion: motivo, mismoError: repetidos, progreso, reparaciones: (p.reparaciones || 0) + 1, redespachos: 0, despachadoEn: new Date(), actualizadaEn: new Date() });
        await moverEquipo(fs, "jefe", "esperando", "Una corrección falló; se valida de nuevo").catch(() => {});
        await despachar(env, "oficina-validar", { ...p, id });
        return { estado: "validando", reparaciones: (p.reparaciones || 0) + 1, reparacionFallida: motivo };
    }
    const progreso = avance(p, { cerrar: { rol: "jefe", estado: "hecho", detalle: "Corrección repartida" }, agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
    await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", errores, mismoError: repetidos, progreso, reparaciones: (p.reparaciones || 0) + 1, redespachos: 0, despachadoEn: new Date(), actualizadaEn: new Date() });
    await despachar(env, "oficina-validar", { ...p, ...reparada, id });
    return { estado: "validando", reparaciones: (p.reparaciones || 0) + 1 };
}

/**
 * Cada agente que trabajó en la pieza (según su progreso) suma a su hoja de vida; si el dueño la rechazó con
 * motivo, el motivo queda en la memoria de cada uno de esos puestos (incluidos los agentes agregados al flujo).
 */
async function anotarEquipoPieza(fs, p, evento, leccion = "") {
    const ids = [...new Set((p.progreso || []).map(x => x.agenteId).filter(Boolean))];
    if (!ids.length) return;
    const agentes = (await fs.list("Agentes").catch(() => [])).filter(a => ids.includes(a.id));
    for (const a of agentes) {
        await anotar(fs, a, evento);
        if (leccion) await registrarLeccion(fs, { puesto: a, texto: leccion, origen: "el dueño", ref: p.id || "" });
    }
}

/** Lo que marcó el validador de los scripts queda en la memoria de quien lo escribió (guion o banner), máx. 2. */
async function aprenderDeValidacion(fs, errores) {
    const equipo = await cargarEquipo(fs);
    const esBanner = (e) => /^(banner|caption_banner)/.test(e) || /render_banner|El icono '/.test(e);
    for (const e of (errores || []).slice(0, 2)) {
        const ag = esBanner(e) ? equipo.disenador : /(?:^|\s)animador:|Escena de codigo «|hyperframes-composition:\/\//.test(sinAvisos(e)) ? (equipo.animador || equipo.guionista) : equipo.guionista;
        if (ag) await registrarLeccion(fs, { puesto: ag, texto: `El validador de los scripts marcó: ${e}`, origen: "validador" });
    }
}

/** El dueño aprueba lo que vio en la vista previa: se pasa a main tal cual. */
export async function aprobar(env, id, quien, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    if (p.estado !== "pendiente" && p.estado !== "error_publicar") throw conEstado(`La propuesta está en estado "${p.estado}"`, 409);
    if (!p.previa?.base) throw conEstado("La propuesta no tiene vista previa", 409);
    await despachar(env, "oficina-aprobada", { ...p, id });
    const abierto = (p.progreso || []).some(x => x.rol === "dueño" && x.estado === "trabajando");
    const progreso = avance(p, abierto
        ? { cerrar: { rol: "dueño", estado: "hecho", detalle: `Aprobada por ${quien || "el dueño"}` }, agregar: [GITHUB("publicar", "Subir los archivos a main")] }
        : { agregar: [{ rol: "dueño", agente: "Tú", paso: "Reintentar la subida", estado: "hecho" }, GITHUB("publicar", "Subir los archivos a main")] });
    await fs.set(`Propuestas/${id}`, { estado: "publicando", aprobadaPor: quien, aprobadaEn: new Date(), progreso, actualizadaEn: new Date() });
    if (abierto) await anotarEquipoPieza(fs, { ...p, id }, "piezaAprobada").catch(() => {});
    await moverEquipo(fs, "jefe", "trabajando", "Subiendo al repositorio…");
    return { estado: "publicando" };
}

/**
 * El dueño rechaza con un motivo: queda como lección y el JEFE lo analiza y reparte la corrección
 * (guion → guionista, animación → animador, banner → diseñador, scripts → desarrollador). La pieza corregida
 * vuelve a la bandeja como la misma propuesta. Sin motivo no hay nada que corregir.
 */
export async function rechazar(env, id, motivo, quien, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    motivo = String(motivo || "").trim();
    const conMotivo = !!motivo && !!p.guion && !!p.banner;
    const equipo = conMotivo ? await cargarEquipo(fs) : {};
    const progreso = avance(p, { cerrar: { rol: "dueño", estado: "error", detalle: "Rechazada" + (motivo ? ": " + motivo : "") },
        agregar: conMotivo ? [{ rol: "jefe", agente: equipo.jefe?.nombre || "Jefe", agenteId: equipo.jefe?.id || "", paso: "Analizar tu rechazo y repartir la corrección",
            detalle: "En cola: empieza en cuanto el equipo termine la pieza que tenga en curso." }] : [] });
    await fs.set(`Propuestas/${id}`, { estado: "rechazada", motivo, rechazadaPor: quien, rechazadaEn: new Date(), progreso, actualizadaEn: new Date(),
        ...(conMotivo ? { rechazo: { estado: "por_analizar", motivo, en: new Date() } } : {}) });
    if (motivo) await fs.add("OficinaLecciones", { texto: motivo.slice(0, 500), propuesta: id, tema: p.tema?.titulo || "", fecha: new Date() });
    await jefeSegunPendientes(fs, id, "Rechazaste la propuesta");
    if (conMotivo) {
        const prod = (await fs.get("Oficina/produccion")) || {};
        await fs.set("Oficina/produccion", { rechazos: [...(prod.rechazos || []).filter(x => x !== id), id].slice(-10) });
    }
    // Al final: es lo que más peticiones gasta (una por agente) y no debe frenar lo de arriba.
    await anotarEquipoPieza(fs, { ...p, id }, "piezaRechazada", motivo?.trim() ? `El dueño rechazó una pieza en la que trabajaste: ${motivo.trim()}` : "").catch(() => {});
    return { estado: "rechazada" };
}

/** Estados en los que la pieza espera a GitHub y qué aviso se le vuelve a mandar. */
const EVENTO_DE = { validando: "oficina-validar", previsualizando: "oficina-previa", publicando: "oficina-aprobada", error_publicar: "oficina-aprobada" };
const ESTADO_TRAS = { "oficina-validar": "validando", "oficina-previa": "previsualizando", "oficina-aprobada": "publicando" };

/**
 * Botón «Reintentar»: una pieza en error, o que lleva rato esperando a GitHub, vuelve a intentarlo.
 * Si no alcanzó a tener guion y banner no hay nada que repetir: se borra y el equipo empieza otra.
 */
export const reintentarTodo = (env, quien, fs = firestore(env)) => reintentarTodas(fs, (estados) => propuestasEn(fs, estados, 60), quien);
export const vaciarFilaReintentos = (env, fs = firestore(env)) => vaciarFila(fs);
export async function reintentarPropuesta(env, id, quien, fs = firestore(env), { deFila = false } = {}) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    if (p.clase === "cambio") throw conEstado("Eso es un cambio de código; se reintenta desde su tarjeta", 400);
    // Se cayó por la cuota de los modelos: sigue desde la etapa en la que quedó, sin rehacer lo que ya está hecho.
    // Desde la fila también se retoma una pieza a medio hacer que falló por otra cosa: nunca se borra.
    const aMedias = !p.guion || !p.banner;
    if (p.estado === "error" && p.etapa && (esErrorDeCuota(p.error) || (deFila && aMedias))) {
        const prod = (await fs.get("Oficina/produccion")) || {};
        if (prod.enCurso && prod.enCurso !== id) {
            if (deFila) throw conEstado("El equipo está produciendo otra pieza", 409);
            const { total } = await ponerEnFila(fs, [{ ...p, id }], quien);
            return { estado: "en_fila", puesto: total, mensaje: "El equipo está con otra pieza: esta quedó en la fila y sigue sola cuando termine." };
        }
        const progreso = avance(p, { agregar: [{ rol: "dueño", agente: "Tú", paso: deFila ? "Seguir desde donde quedó (le tocó el turno en la fila)" : "Seguir desde donde quedó (se agotó la cuota de los modelos)", estado: "hecho", detalle: `Sigue en la etapa «${p.etapa}».` }] });
        await fs.lote([
            { ruta: `Propuestas/${id}`, datos: { estado: "produciendo", error: "", fallosEtapa: 0, pausada: false, reintentadaPor: quien, progreso, actualizadaEn: new Date() } },
            { ruta: "Oficina/produccion", datos: { enCurso: id, enCursoDesde: new Date(), paso: null, pausada: false } }
        ]);
        return { estado: "produciendo", reanudada: true, etapa: p.etapa };
    }
    const enGitHub = !!EVENTO_DE[p.estado] && p.estado !== "error_publicar";
    const esperando = enGitHub || p.estado === "produciendo";
    // «descartada» = no pasó la validación: si la falla era del control (o ya se arregló), se valida otra vez sin rehacer la pieza.
    if (!/^(error|descartada$)/.test(p.estado || "") && !esperando) throw conEstado("Solo se reintenta una pieza que quedó en error o que no avanza", 409);
    if (esperando && minutosDesde(p.actualizadaEn || p.creadaEn) < 3) throw conEstado("Acaba de moverse; dale unos minutos antes de reintentar", 409);
    if (aMedias) {
        const prod = (await fs.get("Oficina/produccion")) || {};
        // Con el equipo ocupado, «producir otra» no arrancaría: se deja en la fila en vez de borrarla y perderla.
        if (prod.enCurso && prod.enCurso !== id && puedeIrEnFila(p)) {
            const { total } = await ponerEnFila(fs, [{ ...p, id }], quien);
            return { estado: "en_fila", puesto: total, mensaje: "El equipo está con otra pieza: esta quedó en la fila y sigue sola cuando termine." };
        }
        await borrarPropuesta(env, id, quien, fs);
        await solicitarProduccion(env, quien, fs);
        return { estado: "reiniciada" };
    }
    const evento = EVENTO_DE[p.estado] || "oficina-validar";
    const progreso = avance(p, { agregar: [GITHUB(evento === "oficina-aprobada" ? "github" : evento === "oficina-previa" ? "render" : "scripts",
        evento === "oficina-aprobada" ? "Subir otra vez al repositorio (lo pediste)" : evento === "oficina-previa" ? "Generar la muestra otra vez (lo pediste)" : "Validar otra vez con los scripts (lo pediste)")] });
    await despachar(env, evento, { ...p, id });
    await fs.set(`Propuestas/${id}`, { estado: ESTADO_TRAS[evento], error: "", errores: [], mismoError: 0, reparaciones: 0, renderReparaciones: 0,
        redespachos: 0, despachadoEn: new Date(), reintentadaPor: quien, progreso, actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "esperando", evento === "oficina-aprobada" ? "Subiendo al repositorio…" : "Validando con los scripts…");
    return { estado: ESTADO_TRAS[evento] };
}

/** «Pausar»: la producción en curso se queda quieta (sin gastar modelos) hasta que se le dé «Continuar». */
export async function pausarPropuesta(env, id, quien, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    if (p.clase === "cambio") throw conEstado("Eso es un cambio de código; se pausa desde su tarjeta", 400);
    if (p.estado !== "produciendo") throw conEstado("Solo se puede pausar una pieza que el equipo está armando", 409);
    if (p.pausada) return { estado: "produciendo", pausada: true };
    const lote = [{ ruta: `Propuestas/${id}`, datos: { pausada: true, pausadaPor: quien, pausadaEn: new Date(), actualizadaEn: new Date() } }];
    const prod = (await fs.get("Oficina/produccion")) || {};
    if (prod.enCurso === id) lote.push({ ruta: "Oficina/produccion", datos: { pausada: true } });
    await fs.lote(lote);
    return { estado: "produciendo", pausada: true };
}

/** «Continuar»: retoma la etapa en la que se quedó. */
export async function continuarPropuesta(env, id, quien, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    if (p.clase === "cambio") throw conEstado("Eso es un cambio de código; se continúa desde su tarjeta", 400);
    if (!p.pausada) return { estado: p.estado, pausada: false };
    const prod = (await fs.get("Oficina/produccion")) || {};
    if (prod.enCurso && prod.enCurso !== id) throw conEstado("El equipo está produciendo otra pieza; continúa cuando termine", 409);
    await fs.lote([
        { ruta: `Propuestas/${id}`, datos: { pausada: false, actualizadaEn: new Date() } },
        { ruta: "Oficina/produccion", datos: { enCurso: id, enCursoDesde: new Date(), pausada: false } }
    ]);
    return { estado: "produciendo", pausada: false };
}

/**
 * Botón «Eliminar» de la bandeja: quita la ejecución de la lista. Si el equipo la tenía en curso, se libera.
 * Lo que ya se publicó en jdt-contenido no se toca.
 */
export async function borrarPropuesta(env, id, quien, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { borrado: true };
    if (p.clase === "cambio") throw conEstado("Eso es un cambio de código; se elimina desde su tarjeta", 400);
    const prod = (await fs.get("Oficina/produccion")) || {};
    if (prod.enCurso === id) await fs.set("Oficina/produccion", { enCurso: "", paso: null });
    await fs.borrar(`Propuestas/${id}`);
    return { borrado: true, por: quien || "" };
}

/** GitHub Actions avisa que la vista previa está lista (o que falló el render). */
export async function previaLista(env, { id, ok, resultado, commit, error, ejecucion }, fs = firestore(env)) {
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (p.clase === "cambio") return muestraLista(fs, p, { ok, resultado, commit, error, ejecucion }, env);
    // Un video que salió pero con fallos graves en la inspección (voz que dice palabras que no están, voz cortada, sin audio)
    // no llega a tu bandeja: se repara y se renderiza otra vez (la voz se vuelve a generar). Si no se arregla, llega marcado.
    const infPrevio = ok ? normalizarInforme(resultado?.informe) : null;
    if (ok && tieneGraves(infPrevio) && (p.renderReparaciones || 0) < 2
        && (await fs.get("Oficina/config").catch(() => null))?.desarrollo?.informeBloquea !== false) {
        const errores = infPrevio.graves.map(g => "inspección: " + g);
        const reparada = await reparar(env, fs, p, errores);
        const progreso = avance(p, { cerrar: { rol: "render", estado: "error", detalle: "La inspección del video encontró: " + errores.join(" | ") },
            agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
        await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", ejecucion, errores, progreso, renderReparaciones: (p.renderReparaciones || 0) + 1, actualizadaEn: new Date() });
        await despachar(env, "oficina-validar", { ...p, ...reparada, id });
        return { estado: "validando", reintento: true, motivo: "fallos graves en la inspección" };
    }
    if (ok) {
        const raw = (rel) => `https://raw.githubusercontent.com/${REPO_CONTENIDO}/oficina-previas/previas/${id}/${rel}`;
        // Revisor visual: alguien mira el video y el banner terminados antes que tú (Tomás solo lee el guion).
        const [config, equipo] = await Promise.all([fs.get("Oficina/config").then(c => c || {}).catch(() => ({})), cargarEquipo(fs).catch(() => ({}))]);
        const porCommit = (rel) => /^[0-9a-f]{40}$/.test(String(commit || "")) ? `https://raw.githubusercontent.com/${REPO_CONTENIDO}/${commit}/previas/${id}/${rel}` : raw(rel);   // raw/<rama> puede servir la hoja anterior unos minutos
        const visual = await revisarVisual(env, p, normalizarInforme(resultado?.informe, porCommit)?.revision, config, equipo.revisor, { leerJSON, limiteDe });
        if (visualBloquea(visual) && (p.renderReparaciones || 0) < 2) {
            const errores = erroresVisuales(visual);
            try {
                const reparada = await reparar(env, fs, p, errores);
                const progreso = avance(p, { cerrar: { rol: "render", estado: "error", detalle: `El revisor visual le puso ${visual.nota}/10: ` + errores.join(" | ") },
                    agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
                await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", ejecucion, errores, progreso, renderReparaciones: (p.renderReparaciones || 0) + 1, actualizadaEn: new Date() });
                await despachar(env, "oficina-validar", { ...p, ...reparada, id });
                return { estado: "validando", reintento: true, motivo: "fallos en la revisión visual" };
            } catch (err) {
                // Sin cupo para corregir: la pieza no se pierde, llega a tu bandeja con lo que el revisor vio.
                console.warn("[producción] no pude corregir lo visual:", err.message);
            }
        }
        const voz = resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : `voz local${resultado.voz?.voz ? ` (${resultado.voz.voz})` : ""}`;
        const progreso = avance(p, { cerrar: { rol: "render", estado: "hecho", detalle: `Video de ${Math.round(resultado.duracion_s || 0)} s con ${voz}; banner estilo ${resultado.estilo_banner || "por defecto"}` },
            agregar: [{ rol: "dueño", agente: "Tú", paso: "Ver la muestra y aprobar o rechazar", estado: "trabajando" }] });
        await fs.set(`Propuestas/${id}`, {
            estado: "pendiente", ejecucion, errores: [], progreso, actualizadaEn: new Date(),
            previa: {
                base: resultado.base, commit,
                video: raw(resultado.video), banner: raw(resultado.banner), guion: raw(resultado.guion),
                voz: resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : `voz local${resultado.voz?.voz ? ` (${resultado.voz.voz})` : ""}`,
                duracion: resultado.duracion_s || null, estiloBanner: resultado.estilo_banner || "",
                informe: normalizarInforme(resultado.informe, raw), visual: visual || null
            },
            listaEn: new Date()
        });
        await moverEquipo(fs, "jefe", "esperando", "Propuesta lista para tu aprobación");
        await avisar(env, { titulo: visualBloquea(visual) ? "Propuesta con fallos visuales" : "Propuesta lista para aprobar", cuerpo: visualBloquea(visual)
            ? `${p.tema?.titulo || "Nuevo Reel y banner"}: el revisor visual le puso ${visual.nota}/10 y no se alcanzó a corregir.` : `${p.tema?.titulo || "Nuevo Reel y banner"}: mira el video y el banner de muestra.`, etiqueta: `propuesta-${id}` }, fs);
        return { estado: "pendiente" };
    }
    // Un script que se cae (TypeError, ImportError…) no es culpa del guion: va directo al desarrollador en vez de
    // pedirle a la guionista que «corrija» dos veces algo que no puede arreglar.
    if (esErrorDeCodigo(error)) return esperarIT(env, fs, p, { error, ejecucion });
    // Lo que se cae en el código de Lia (su <script> en la composición) lo arregla Lia, no IT: le damos una vuelta más.
    const deLia = errorDeLia(error);
    if ((p.renderReparaciones || 0) < (deLia ? 3 : 2)) {
        const errores = [sinAvisos(error).slice(-1200)];
        const reparada = await reparar(env, fs, p, errores);
        const progreso = avance(p, { cerrar: { rol: "render", estado: "error", detalle: errores[0] }, agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
        await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", ejecucion, errores, progreso, renderReparaciones: (p.renderReparaciones || 0) + 1, actualizadaEn: new Date() });
        await despachar(env, "oficina-validar", { ...p, ...reparada, id });
        return { estado: "validando", reintento: true };
    }
    // Si se cayó un script (no el contenido), el desarrollador lo revisa. Va ANTES del aviso para que nada lo corte.
    if (!deLia && /Traceback|Error:|falló/.test(String(error || ""))) return esperarIT(env, fs, p, { error, ejecucion });
    await fs.set(`Propuestas/${id}`, { estado: "error_previa", error: String(error || "").slice(-1500), ejecucion, progreso: avance(p, { cerrar: { rol: "render", estado: "error", detalle: String(error || "").slice(-600) } }), actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "error", "No se pudo generar el video de muestra");
    await avisar(env, { titulo: "No se pudo generar la muestra", cuerpo: p.tema?.titulo || "", etiqueta: `propuesta-${id}` }, fs);
    return { estado: "error_previa" };
}

/** Quita los avisos que los scripts ponen antes del error (p. ej. «AVISO: ElevenLabs no disponible…; uso la voz local.»):
 *  con ellos delante, el error no empezaba por «animador:» y le llegaba a la guionista y luego a IT en vez de a Lia. */
export function sinAvisos(error) {
    return String(error || "").replace(/AVISO:[^\n]*?\.(?:\s+|$)/g, "").trim();
}
/** ¿El render se cayó por el código que escribió Lia? (su <script> dentro de la composición, o un error que el script marca como del animador)
 *  Los fallos dentro del KIT (assets/jdt-kit-*.js) sí pueden ser de los scripts: esos siguen yendo a IT si Lia no los resuelve. */
export function errorDeLia(error) {
    const t = sinAvisos(error);
    if (/assets\/jdt-kit[\w-]*\.js/.test(t)) return false;
    return /(?:^|\s)animador:|hyperframes-composition:\/\/|Escena de codigo «/.test(t);
}

/* ---------- Errores de los scripts: el área de IT entra sola ---------- */
const TIPOS_CODIGO = /\b(TypeError|AttributeError|NameError|ImportError|ModuleNotFoundError|SyntaxError|IndentationError|UnboundLocalError|ZeroDivisionError|KeyError|IndexError|RecursionError|NotImplementedError|AssertionError|FileNotFoundError|PermissionError|UnicodeDecodeError|UnicodeEncodeError)\b/;
/** ¿El render se cayó por el código (un script roto) y no por lo que trae el guion? */
export function esErrorDeCodigo(error) {
    const t = String(error || "");
    return /Traceback/.test(t) && TIPOS_CODIGO.test(t);
}
/** Huella del error, igual para todas las propuestas que caen en el mismo fallo (sin rutas, fechas ni números). */
export function firmaError(error) {
    const t = String(error || "").replace(/\x1b\[[0-9;]*m/g, "");
    const m = [...t.matchAll(/\b(\w+(?:Error|Exception)): ([^\n]{0,200})/g)].filter(x => x[1] !== "RuntimeError").pop()
        || [...t.matchAll(/\b(\w+(?:Error|Exception)): ([^\n]{0,200})/g)].pop();
    if (!m) return "";
    const archivo = [...t.matchAll(/File "[^"]*\/([\w.-]+\.py)", line \d+/g)].map(x => x[1]).filter(a => a !== "oficina_render.py").pop() || "";
    const msg = m[2].replace(/\/[\w./-]+/g, "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim().slice(0, 120);
    return `${archivo}|${m[1]}: ${msg}`.slice(0, 180);
}

/** La muestra se cayó por un script: queda esperando a IT y el desarrollador recibe el pedido (sin duplicados). */
async function esperarIT(env, fs, p, { error, ejecucion }) {
    const id = p.id, firma = firmaError(error);
    const r = await pedirCambio(env, {
        origen: "error", firma, propuestaId: id,
        pedido: `Un script se cayó al generar la vista previa: ${firma || "error de los scripts"}. Arregla el código (no el contenido) y agrega una prueba que lo habría detectado.`,
        contexto: `${resumenPieza(p)}\n\nError:\n${String(error || "").replace(/\x1b\[[0-9;]*m/g, "").slice(-2500)}`
    }, fs).catch(err => ({ error: err.message }));
    const progreso = avance(p, { cerrar: { rol: "render", estado: "error", detalle: String(error || "").slice(-600) },
        agregar: r?.id ? [{ rol: "desarrollador", agente: "IT · desarrollador", paso: "Arreglar el script que falló; luego la muestra se repite sola" }] : [] });
    await fs.set(`Propuestas/${id}`, { estado: "error_previa", error: String(error || "").slice(-1500), ejecucion, progreso,
        firma, cambioIT: r?.id || "", esperaIT: !!r?.id, actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "error", r?.id ? "Un script falló: IT lo está arreglando" : "No se pudo generar el video de muestra");
    await avisar(env, { titulo: "Falló un script: IT lo está revisando", cuerpo: `${p.tema?.titulo || ""}${firma ? " · " + firma : ""}`, etiqueta: `propuesta-${id}` }, fs);
    return { estado: "error_previa", cambio: r?.id || "", omitido: r?.omitido || r?.error || "" };
}

/**
 * Vigilante: muestras caídas por un script que no tienen un arreglo de IT abierto (por ejemplo, porque el aviso
 * se cortó antes de crear el pedido). Le crea el pedido al desarrollador, uno por turno.
 */
export async function revisarFallosSinIT(env, fs) {
    const caidas = (await fs.where("Propuestas", "estado", "error_previa", 20).catch(() => []))
        .filter(p => p.clase !== "cambio" && esErrorDeCodigo(p.error) && minutosDesde(p.actualizadaEn) < 7 * 24 * 60);
    if (!caidas.length) return [];
    // Sin diffs ni progreso: solo lo necesario para ligar el error con su arreglo (los cambios pesan decenas de KB).
    const cambios = (await fs.where("Propuestas", "clase", "cambio", 60, ["clase", "estado", "firma", "propuestaId", "propuestas", "aplicadoEn", "resumen", "razon", "pedido", "commit"]).catch(() => []));
    const abiertos = cambios.filter(c => /en_curso|probando|listo|aplicando/.test(c.estado || ""));
    const hechos = [];
    for (const p of caidas) {
        const firma = p.firma || firmaError(p.error);
        const cubierta = abiertos.some(c => c.propuestaId === p.id || (c.propuestas || []).includes(p.id) || (firma && c.firma === firma));
        // Ya se aplicó un arreglo para ese error después de que la muestra cayó: se reintenta en vez de pedir otro.
        const arreglo = cambios.find(c => c.estado === "cambio_aplicado" && firma && c.firma === firma && new Date(c.aplicadoEn || 0) > new Date(p.actualizadaEn || 0));
        if (cubierta) continue;
        if (arreglo) { hechos.push(...(await reintentarPrevias(env, fs, arreglo, [p]))); continue; }
        const r = await esperarIT(env, fs, p, { error: p.error, ejecucion: p.ejecucion || "" });
        hechos.push({ id: p.id, cambio: r.cambio || r.omitido });
        if (hechos.length >= 1) break;   // uno por turno: el vigilante tiene un límite de peticiones
    }
    return hechos;
}

/** Cuando IT aplicó un arreglo: las muestras caídas por ese mismo error (o ligadas al cambio) se generan otra vez. */
export async function reintentarPrevias(env, fs, cambio, lista = null) {
    const ligadas = new Set([cambio.propuestaId, ...(cambio.propuestas || [])].filter(Boolean));
    const candidatas = lista || (await fs.where("Propuestas", "estado", "error_previa", 20).catch(() => []))
        .filter(p => p.clase !== "cambio" && (ligadas.has(p.id) || p.cambioIT === cambio.id || (cambio.firma && (p.firma || firmaError(p.error)) === cambio.firma)));
    const hechos = [];
    for (const p of candidatas.slice(0, 4)) {
        if ((p.reintentosIT || 0) >= 3) continue;
        const detalle = `${String(cambio.resumen || cambio.razon || cambio.pedido || "").slice(0, 200)}${cambio.commit ? ` (commit ${String(cambio.commit).slice(0, 7)})` : ""}`;
        const abierto = (p.progreso || []).some(x => x.rol === "desarrollador" && x.estado === "trabajando");
        const progreso = avance(p, { cerrar: abierto ? { rol: "desarrollador", estado: "hecho", detalle } : null, agregar: [
            ...(abierto ? [] : [{ rol: "desarrollador", agente: "IT · desarrollador", paso: "Revisó el script que falló", estado: "hecho", detalle }]),
            GITHUB("render", "Generar otra vez el video y el banner de muestra")] });
        await fs.set(`Propuestas/${p.id}`, { estado: "previsualizando", esperaIT: false, renderReparaciones: 0, reintentosIT: (p.reintentosIT || 0) + 1, progreso, actualizadaEn: new Date() });
        await despachar(env, "oficina-previa", { ...p, id: p.id });
        hechos.push({ id: p.id, reintento: true });
    }
    return hechos;
}

/** GitHub Actions avisa que pasó a main lo aprobado (o que falló la subida). */
export async function renderListo(env, { id, ok, resultado, commit, error, ejecucion }) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (ok) {
        const archivo = (ruta) => `https://github.com/${REPO_CONTENIDO}/blob/main/${ruta}`;
        await fs.set(`Propuestas/${id}`, {
            estado: "publicada", publicadaEn: new Date(), commit, ejecucion, actualizadaEn: new Date(),
            progreso: avance(p, { cerrar: { rol: "publicar", estado: "hecho", detalle: `En main de jdt-contenido (commit ${String(commit || "").slice(0, 7)})` } }),
            archivos: { video: archivo(resultado.video), banner: archivo(resultado.banner), guion: archivo(resultado.guion) },
            voz: resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : `voz local${resultado.voz?.voz ? ` (${resultado.voz.voz})` : ""}`
        });
        await moverEquipo(fs, "jefe", "libre", "¡Publicada en el repositorio!");
        await avisar(env, { titulo: "Reel y banner publicados", cuerpo: p.tema?.titulo || "", etiqueta: `propuesta-${id}` }, fs);
        return { estado: "publicada" };
    }
    await fs.set(`Propuestas/${id}`, { estado: "error_publicar", error: String(error || "").slice(-1500), ejecucion, progreso: avance(p, { cerrar: { rol: "publicar", estado: "error", detalle: String(error || "").slice(-600) } }), actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "error", "No se pudo subir al repositorio");
    await avisar(env, { titulo: "No se pudo publicar el Reel", cuerpo: p.tema?.titulo || "", etiqueta: `propuesta-${id}` }, fs);
    return { estado: "error_publicar" };
}

/* ============================================
   Cola, etapas y vigilante (cron cada minuto)
   ============================================ */
const MIN_COLGADA_PRODUCIENDO = 15;   // el equipo redactando
const MIN_COLGADA_GITHUB = 45;        // validando / previsualizando / publicando en Actions
const MIN_REDESPACHO = 12;            // sin respuesta y sin nada corriendo en Actions: se vuelve a enviar

/* Horario de producción: se edita desde la oficina (botón «Horario») y vive en Oficina/config.produccion.
   horas y dias son de Bogotá; dias usa 0 = domingo … 6 = sábado. */
export const HORARIO_BASE = { activa: true, horas: [6, 9, 12, 15, 18, 21], dias: [0, 1, 2, 3, 4, 5, 6], maxPorDia: 6, maxPendientes: 6, notaMinima: 8, maxVueltasNota: 0 };

/** Nota mínima que debe sacar una pieza y cuántas vueltas de corrección se permiten (Oficina/config.produccion). */
/** Sin límite configurado, Tomás sigue pidiendo correcciones hasta aprobar; este techo solo evita un bucle infinito. */
const TECHO_VUELTAS = 40;
export function reglaNota(config) {
    const c = (config && config.produccion) || {};
    const min = Number(c.notaMinima), max = Number(c.maxVueltasNota);
    return {
        minima: Number.isFinite(min) && min >= 1 && min <= 10 ? min : HORARIO_BASE.notaMinima,
        vueltas: Number.isFinite(max) && max >= 1 && max <= 40 ? Math.floor(max) : TECHO_VUELTAS,
        limitada: Number.isFinite(max) && max >= 1 && max <= 40
    };
}

function ahoraBogota() {
    const d = new Date(Date.now() - 5 * 3600e3);   // Bogotá no tiene horario de verano
    return { fecha: d.toISOString().slice(0, 10), hora: d.getUTCHours(), minuto: d.getUTCMinutes(), dia: d.getUTCDay() };
}

/** Si a esta hora le toca producir según el horario, abre la producción. Lee la config una sola vez por hora. */
async function tocaHorario(env, fs, prod) {
    const b = ahoraBogota();
    const franja = `${b.fecha}T${b.hora}`;
    // Toda la hora sirve: si el equipo está ocupado al empezar la hora, el turno espera a que se libere
    // (antes solo se miraban los primeros 30 minutos y una producción larga hacía perder el turno).
    if (prod.enCurso || prod.solicitud?.en || prod.franja === franja) return null;
    const config = (await fs.get("Oficina/config")) || {};
    const h = { ...HORARIO_BASE, ...(config.produccion || {}) };
    const toca = h.activa !== false && (h.horas || []).map(Number).includes(b.hora) && (h.dias || []).map(Number).includes(b.dia);
    if (!toca) { await fs.set("Oficina/produccion", { franja }); return { franja, toca: false }; }
    await fs.set("Oficina/produccion", { franja });
    const resultado = await producir(env, { motivo: `horario ${b.hora}:00` });
    // Queda registrado qué pasó en el último turno automático: el panel lo muestra en la bandeja.
    await fs.set("Oficina/produccion", { ultimoHorario: { franja, hora: b.hora, en: new Date(), iniciada: !!resultado.iniciada, motivo: resultado.saltado || "" } }).catch(() => {});
    return { franja, resultado };
}

/** "Producir ahora": solo deja la solicitud; el turno de cada minuto la atiende en segundo plano. */
export async function solicitarProduccion(env, quien, fs = firestore(env)) {
    const actual = (await fs.get("Oficina/produccion")) || {};
    if (actual.enCurso && (actual.pausada || minutosDesde(actual.enCursoDesde) < MIN_COLGADA_PRODUCIENDO))
        return { encolado: false, enCurso: actual.enCurso, mensaje: actual.pausada ? "Hay una pieza pausada: dale «Continuar» o elimínala para producir otra." : "El equipo ya está trabajando en una propuesta. Mira su progreso en la bandeja." };
    await fs.set("Oficina/produccion", { solicitud: { por: quien || "", en: new Date() } });
    return { encolado: true, mensaje: "Listo: el equipo empieza en menos de un minuto. Verás el progreso de cada agente en la bandeja." };
}

/** Turno de cada minuto: avanza una etapa o atiende la solicitud manual. Cada 5 minutos, además, el vigilante libera lo colgado. */
export async function atender(env, { vigilar = new Date().getUTCMinutes() % 5 === 0 } = {}, fs = firestore(env, { memoConfig: 150000 })) {
    const resumen = { colgadas: [], agentesLiberados: 0 };
    const ahora = new Date();
    // Cada etapa va aislada: si una falla, las demás igual trabajan este minuto.
    const aislar = (nombre, p) => Promise.resolve(p).catch(err => { console.error(`[oficina] ${nombre} falló:`, err.message); return { error: err.message }; });
    // Los cambios abiertos (en curso o probando) se leen UNA vez por minuto y se reparten entre quien los necesita.
    const abiertos = vigilar ? null : await propuestasEn(fs, ["cambio_en_curso", "cambio_probando"], 20).catch(() => null);
    // Cada 2 minutos: resultado de las pruebas SEO de la página (GitHub Actions en JDTTechnologies).
    if (ahora.getUTCMinutes() % 2 === 0) resumen.web = await revisarPruebasWeb(env, fs, abiertos).catch(err => ({ error: err.message }));
    // Cada minuto solo se lee Oficina/produccion; el vigilante completo corre cada 5 (cuida la cuota de lecturas).
    if (!vigilar) {
        // Chats, grupos y tareas de equipo que quedaron a medias (la página se cerró): una fase por turno.
        // Si se avanzó una, la producción espera al siguiente minuto (límite de peticiones por invocación).
        resumen.pedido = await atenderPedidos(env, fs).catch(err => ({ error: err.message }));
        if (resumen.pedido && !resumen.pedido.error && !resumen.pedido.ocupado) return resumen;
        // Nico (posicionamiento): un turno de cada 5 minutos es suyo si le toca revisar (o hay una ronda a medias).
        // Va antes de la producción para que no se quede esperando mientras la oficina está ocupada.
        if (ahora.getUTCMinutes() % 5 === 2) {
            const pos = await revisarPosicion(env, fs).catch(err => ({ error: err.message }));
            if (pos) { resumen.posicion = pos; return resumen; }
        }
        // Correcciones que pidió el validador de los scripts (estado «reparando»): van antes que una pieza nueva.
        resumen.reparacion = await aislar("reparación", repararPendientes(env, fs));
        if (resumen.reparacion && !resumen.reparacion.error) return resumen;
        let prod = {};
        try { prod = (await fs.get("Oficina/produccion")) || {}; } catch (err) { resumen.produccion = { error: err.message }; }
        // Con trabajo en las dos colas (producción y desarrollador) los minutos se reparten: nadie se queda esperando detrás del otro.
        // Una pieza pausada no gasta turno: el esfuerzo va a lo que sí está avanzando.
        const devEspera = !!abiertos?.some(c => c.estado === "cambio_en_curso" && !c.pausada);
        const turnoDev = devEspera && ahora.getUTCMinutes() % 2 === 1;
        if (prod.enCurso) { if (!prod.pausada && !turnoDev) resumen.etapa = await aislar("etapa", avanzar(env, fs)); }
        else if (prod.solicitud?.en) {
            await fs.set("Oficina/produccion", { solicitud: null }).catch(() => {});
            resumen.produccion = await aislar("producción manual", producir(env, { forzar: true, motivo: `manual: ${prod.solicitud.por || "admin"}` }));
        } else if (prod.rechazos?.length) resumen.rechazo = await aislar("rechazo", empezarRechazo(env, fs, prod));   // tus rechazos van antes que una pieza nueva
        else {
            resumen.horario = await aislar("horario", tocaHorario(env, fs, prod));
            if (prod.fila?.length && !resumen.horario?.resultado?.iniciada) resumen.fila = await aislar("fila", tomarDeFila(fs, prod, (id) => reintentarPropuesta(env, id, "fila", fs, { deFila: true })));
        }
        // El desarrollador solo trabaja cuando el contenido no gastó el turno (límite de peticiones por invocación).
        // Si la producción solo está esperando su turno (candado de etapa) no gastó peticiones: el desarrollador y la SEO sí pueden trabajar.
        const etapaCorrio = resumen.etapa && !resumen.etapa.nada && !resumen.etapa.ocupado && !resumen.etapa.error;
        const ocupado = etapaCorrio || (resumen.produccion && !resumen.produccion.error) || resumen.horario?.resultado || resumen.fila?.tomada;
        if (!ocupado) {
            resumen.tendencias = await revisarTendencias(env, fs).catch(err => ({ error: err.message }));
            resumen.desarrollo = await avanzarDesarrollo(env, fs, abiertos).catch(err => ({ error: err.message }));
        }
        return resumen;
    }

    let prod = {}, viva = false;
    try {
        // 1) Vigilante: propuestas que no avanzan.
        const limites = { produciendo: MIN_COLGADA_PRODUCIENDO, reparando: 30, validando: MIN_COLGADA_GITHUB, previsualizando: MIN_COLGADA_GITHUB, publicando: MIN_COLGADA_GITHUB };
        let ocupadoGH = null;
        const todas = await propuestasEn(fs, Object.keys(limites), 60).catch(() => []);
        for (const [est, min] of Object.entries(limites)) {
            const lista = todas.filter(p => p.estado === est);
            for (const p of lista) {
                if (p.pausada) continue;
                const espera = minutosDesde(p.actualizadaEn || p.creadaEn);
                // GitHub sin respuesta: si no hay nada en cola ni corriendo, el pedido se perdió y se manda otra vez (una vez).
                if (est !== "produciendo" && est !== "reparando" && espera >= MIN_REDESPACHO && (p.redespachos || 0) < 1 && p.clase !== "cambio") {
                    if (ocupadoGH === null) ocupadoGH = await githubOcupado(env);
                    if (ocupadoGH && espera < min) continue;   // GitHub va lento pero está trabajando: se espera
                    if (!ocupadoGH) {
                        const evento = { validando: "oficina-validar", previsualizando: "oficina-previa", publicando: "oficina-aprobada" }[est];
                        const progreso = (Array.isArray(p.progreso) ? p.progreso : []).map(x => x.estado === "trabajando" && /^(scripts|render|github)$/.test(x.rol)
                            ? { ...x, detalle: `GitHub no recibió el pedido a los ${Math.round(espera)} min; se envió otra vez.` } : x);
                        const ok = await despachar(env, evento, { ...p, id: p.id }).then(() => true).catch(() => false);
                        if (ok) {
                            await fs.set(`Propuestas/${p.id}`, { redespachos: (p.redespachos || 0) + 1, despachadoEn: ahora, progreso, actualizadaEn: ahora }).catch(() => {});
                            (resumen.redespachadas = resumen.redespachadas || []).push(p.id);
                            continue;
                        }
                    }
                }
                if (espera < min) continue;
                const motivo = est === "produciendo" || est === "reparando"
                    ? `El equipo no avanzó en ${min} minutos (probablemente se agotó el tiempo del worker o la cuota de los modelos).`
                    : `GitHub Actions no respondió en ${min} minutos. Revisa la pestaña Actions de jdt-contenido y que OFICINA_SECRETO sea igual en GitHub y Cloudflare.`;
                const progreso = (Array.isArray(p.progreso) ? p.progreso : []).map(x => x.estado === "trabajando" ? { ...x, estado: "error", fin: ahora.toISOString(), detalle: motivo } : x);
                const nuevo = est === "publicando" ? "error_publicar" : est === "previsualizando" ? "error_previa" : "error";
                await fs.set(`Propuestas/${p.id}`, { estado: nuevo, error: motivo, progreso, actualizadaEn: ahora }).catch(() => {});
                if (est === "produciendo") await devolverAFila(fs, p, motivo).catch(() => {});
                resumen.colgadas.push(p.id);
            }
        }

        resumen.cambiosColgados = await vigilarDesarrollo(fs).catch(() => []);
        resumen.fallosIT = await revisarFallosSinIT(env, fs).catch(err => ({ error: err.message }));

        // 2) Agentes que se quedaron "trabajando" sin una producción viva, o con un error de hace más de 30 minutos.
        prod = (await fs.get("Oficina/produccion")) || {};
        viva = !!prod.enCurso && (!!prod.pausada || minutosDesde(prod.enCursoDesde) < MIN_COLGADA_PRODUCIENDO);
        if (prod.enCurso && !viva) await fs.set("Oficina/produccion", { enCurso: "" }).catch(() => {});
        if (!viva) {
            const agentes = await fs.list("Agentes").catch(() => []);
            const esperandoSinMotivo = await esperandoSueltos(fs, agentes);
            const cambios = agentes
                .filter(a => (a.estado === "trabajando" && minutosDesde(a.actualizadoEn) >= 10) || (a.estado === "error" && minutosDesde(a.actualizadoEn) >= 30) || esperandoSinMotivo.has(a.id))
                .map(a => ({ ruta: `Agentes/${a.id}`, datos: { estado: "libre", burbuja: "", actualizadoEn: ahora } }));
            if (cambios.length) { await fs.lote(cambios).catch(() => {}); resumen.agentesLiberados = cambios.length; }
        }
    } catch (err) { console.error("[oficina] vigilante falló:", err.message); resumen.vigilante = { error: err.message }; }

    // 3) Solicitud manual pendiente, o la siguiente etapa de la producción viva.
    if (prod.solicitud?.en && !viva) {
        await fs.set("Oficina/produccion", { solicitud: null }).catch(() => {});
        resumen.produccion = await aislar("producción manual", producir(env, { forzar: true, motivo: `manual: ${prod.solicitud.por || "admin"}` }));
    } else if (viva) resumen.etapa = await aislar("etapa", avanzar(env, fs));
    else if (prod.rechazos?.length) resumen.rechazo = await aislar("rechazo", empezarRechazo(env, fs, { ...prod, enCurso: "" }));
    else {
        resumen.horario = await aislar("horario", tocaHorario(env, fs, { ...prod, enCurso: "" }));
        if (prod.fila?.length && !resumen.horario?.resultado?.iniciada) resumen.fila = await aislar("fila", tomarDeFila(fs, prod, (id) => reintentarPropuesta(env, id, "fila", fs, { deFila: true })));
    }
    return resumen;
}

/* ============================================
   Internos
   ============================================ */
/** Cierra el paso externo abierto (GitHub) y agrega los nuevos. Devuelve el arreglo de progreso actualizado. */
function avance(p, { cerrar, agregar = [] }) {
    const lista = Array.isArray(p.progreso) ? p.progreso.map(x => ({ ...x })) : [];
    const ahora = new Date().toISOString();
    if (cerrar) {
        const x = [...lista].reverse().find(q => q.estado === "trabajando" && (!cerrar.rol || q.rol === cerrar.rol));
        if (x) Object.assign(x, { estado: cerrar.estado, fin: ahora, detalle: recortar(cerrar.detalle || "", 800) });
    }
    for (const n of agregar) lista.push({ inicio: ahora, ...n, ...(n.estado && n.estado !== "trabajando" ? { fin: ahora } : { estado: "trabajando" }) });
    return lista.slice(-40);
}
const GITHUB = (rol, paso) => ({ rol, agente: "GitHub", paso });

/** Lo esencial de una propuesta para que el desarrollador entienda de qué pieza hablan. */
function resumenPieza(p) {
    const escenas = (p.guion?.escenas || []).map((e, i) => `${i + 1}. ${e.tipo}${e.look ? " · " + e.look : ""}${e.transicion ? " · transición " + e.transicion : ""}${e.fx ? " · fx " + [].concat(e.fx).join("/") : ""}`).join("\n");
    return recortar([`Propuesta «${p.tema?.titulo || "sin tema"}» (${p.tipo || "?"})`, escenas && `Escenas del Reel:\n${escenas}`,
        p.banner && `Banner: ${JSON.stringify(p.banner)}`, p.previa?.estiloBanner && `Estilo de banner usado: ${p.previa.estiloBanner}`, textoInforme(p.previa?.informe)].filter(Boolean).join("\n"), 5200);
}
async function reparar(env, fs, p, errores) {
    const equipo = await cargarEquipo(fs);
    const config = (await fs.get("Oficina/config")) || {};
    const lista = errores.map(e => `- ${e}`).join("\n");
    // Un error es del banner si el validador lo marca así o si falló el script del banner en el render
    // (antes los errores de render_banner.py le llegaban a la guionista y el banner nunca se corregía).
    const esBanner = (e) => /^(banner|caption_banner)/.test(e) || /render_banner|El icono '/.test(e);
    const esAnimador = (e) => /(?:^|\s)animador:|Escena de codigo «|hyperframes-composition:\/\//.test(sinAvisos(e));   // también los errores que salen del render (aunque traigan avisos delante)
    const delBanner = errores.some(esBanner);
    const delAnimador = errores.some(esAnimador);
    const delGuion = errores.some(e => !esBanner(e) && !esAnimador(e));
    const salida = { _modelos: {} };
    const llamar = async (rol, sistema, pedido) => {
        const ag = equipo[rol];
        salida._agentes = { ...(salida._agentes || {}), [rol]: ag?.nombre || rol };
        const r = await chatConCadena(env, {
            modelos: (await cadenaOrdenada(fs, ag, cadena(ag))).map(id => ({ id, limiteDia: limiteDe(config, id) })),
            sistema: unirSistema([ag?.prompt || "", instruccionesArea(config, ag), await memoria(fs, ag)], sistema), mensajes: [{ role: "user", content: pedido }], json: true, agente: ag?.id || rol, prioridad: "baja"   // reparar en bucle es lo que más cuota gasta
        });
        salida._modelos[rol] = r.modelo;
        return leerJSON(r.texto);
    };
    if (delGuion && (p.guion?.escenas_codigo || p.guion?.hyperframes || p.guion?.estudio)) {
        // Pieza con escenas de código: la guionista NO toca la estructura (el código ya está escrito para esas escenas);
        // solo devuelve la locución, una por escena, y se coloca escena por escena.
        await moverEquipo(fs, "guionista", "trabajando", "Corrigiendo la locución…");
        const escs = p.guion.escenas || [];
        const vista = (g) => JSON.stringify(g.escenas.map((e, i) => ({ n: i + 1, escena: e.escena || (e.tipo === "cierre" ? "cierre de marca" : ""), texto: e.texto || "", voz: e.voz || "" })));
        const pedirVoces = (motivo, g, cap) => llamar("guionista", `${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
            `${motivo}\nDevuelve {"voces": [EXACTAMENTE ${escs.length} textos, uno por escena y en el mismo orden (la última es el cierre)], "textos": [${escs.length} textos en pantalla de máx. 8 palabras, o "" para quitarlo; deja igual el actual si no hay error], "caption": "..."}. No agregues ni quites escenas.\nEscenas y voz actual: ${vista(g)}\nCaption actual: ${cap || ""}`);
        const aplicar = (g, r) => ({ ...g, escenas: g.escenas.map((e, i) => ({ ...e, voz: String(r.voces?.[i] ?? e.voz ?? ""), ...(typeof r.textos?.[i] === "string" && e.tipo !== "cierre" ? (r.textos[i].trim() ? { texto: r.textos[i] } : { texto: "" }) : {}) })) });
        const r = await pedirVoces(`Los scripts rechazaron esta pieza. Corrige TODOS estos errores.\nErrores:\n${lista}`, p.guion, p.caption);
        salida.guion = aplicar(p.guion, r); if (r.caption) salida.caption = r.caption;
        const largo = largoVoz(salida.guion);
        if (largo && (largo < VOZ_MIN || largo > VOZ_MAX)) {
            const r2 = await pedirVoces(pedidoVoz(salida.guion), salida.guion, salida.caption || p.caption).catch(() => null);
            const g2 = r2 && aplicar(salida.guion, r2);
            if (g2 && Math.abs(largoVoz(g2) - 280) < Math.abs(largo - 280)) { salida.guion = g2; if (r2.caption) salida.caption = r2.caption; }
        }
        await moverEquipo(fs, "guionista", "libre", "Locución corregida");
    } else if (delGuion) {
        await moverEquipo(fs, "guionista", "trabajando", "Corrigiendo errores del render…");
        const r = await llamar("guionista", `${FORMATO_GUION}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
            `Los scripts de render rechazaron esta pieza. Corrige TODOS estos errores y devuelve el JSON completo {"guion": {...}, "caption": "..."}.\nErrores:\n${lista}\n\nPieza actual: ${JSON.stringify({ guion: p.guion, caption: p.caption })}`);
        salida.guion = r.guion || r; if (r.caption) salida.caption = r.caption;
        const largo = largoVoz(salida.guion);
        if (largo && (largo < VOZ_MIN || largo > VOZ_MAX)) {
            const r2 = await llamar("guionista", `${FORMATO_GUION}\nRespondes SOLO JSON.`,
                `${pedidoVoz(salida.guion)}\nDevuelve el JSON completo {"guion": {...}, "caption": "..."}.\nPieza actual: ${JSON.stringify({ guion: salida.guion, caption: salida.caption || p.caption })}`).catch(() => null);
            const g2 = r2 && (r2.guion || r2);
            if (g2?.escenas && Math.abs(largoVoz(g2) - 280) < Math.abs(largo - 280)) { salida.guion = g2; if (r2.caption) salida.caption = r2.caption; }
        }
        await moverEquipo(fs, "guionista", "libre", "Errores corregidos");
    }
    if (delAnimador) {
        const base = salida.guion || p.guion;
        await moverEquipo(fs, "animador", "trabajando", "Corrigiendo el código de las escenas…");
        const motor = motorDePieza(base, config);
        const r = await llamar("animador", SIS_ANIMADOR_M(motor),
            `Los scripts rechazaron tu animación. Corrige TODOS estos errores sin simplificar la idea. ${DEVUELVE_ANIMADOR(motor)}${motor === "python" ? " Mismos nombres y mismo orden." : ""}\nErrores:\n${lista}\n\nGuion: ${sinCodigo(base)}\n${OBRA_ACTUAL(base)}`);
        const res = leerAnimacion(r, base, motor);
        if (res.error) throw new Error("El animador no pudo corregir su código: " + res.error);
        salida.guion = aplicarAnimacion({ ...base }, res, motor);
        await moverEquipo(fs, "animador", "libre", "Escenas corregidas");
    }
    if (delBanner) {
        await moverEquipo(fs, "disenador", "trabajando", "Corrigiendo el banner…");
        const r = await llamar("disenador", `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
            `El script rechazó este banner. Corrige SOLO lo necesario y devuelve {"banner": {...}, "caption_banner": "..."}.\nErrores:\n${lista}\n\nBanner actual: ${JSON.stringify({ banner: p.banner, caption_banner: p.caption_banner })}`);
        salida.banner = r.banner || r; if (r.caption_banner) salida.caption_banner = r.caption_banner;
        await moverEquipo(fs, "disenador", "libre", "Banner corregido");
    }
    return salida;
}

/** Pasos de progreso de una reparación (y quita los campos internos de la salida). */
function pasosReparacion(reparada, errores) {
    const modelos = reparada._modelos || {}, nombres = reparada._agentes || {};
    delete reparada._modelos; delete reparada._agentes;
    return Object.keys(modelos).map(rol => ({
        rol, agente: nombres[rol] || rol, estado: "hecho", modelo: modelos[rol],
        paso: rol === "disenador" ? "Corregir el banner según los scripts" : rol === "animador" ? "Corregir el código de las escenas según los scripts" : "Corregir el guion según los scripts",
        detalle: recortar(errores.join(" · "), 500)
    }));
}

async function cargarEquipo(fs) {
    const agentes = (await fs.list("Agentes").catch(() => [])).filter(a => a.activo !== false);
    const por = (id, rol) => agentes.find(a => a.id === id) || agentes.find(a => (a.rol || "").toLowerCase().includes(rol));
    return {
        jefe: agentes.find(a => a.esJefe) || por("jefe", "jef"),
        investigador: por("investigador", "investig"),
        guionista: por("guionista", "guion"),
        disenador: por("disenador", "diseñ"),
        revisor: por("revisor", "revis"),
        animador: por("animador", "anim"),
        desarrollador: agentes.find(a => a.id === "desarrollador") || agentes.find(a => /desarroll/i.test(a.rol || "")),
        ...Object.fromEntries(agentes.map(a => ["agente:" + a.id, a]))   // los que se agregan al flujo
    };
}

/**
 * Agentes en «te necesita» que ya no tienen nada tuyo pendiente (llevan 5+ min así): el jefe sin propuestas
 * por aprobar, el desarrollador o la SEO sin cambios por revisar, y los líderes sin solicitudes entre áreas.
 */
export async function esperandoSueltos(fs, agentes) {
    const esperando = agentes.filter(a => a.estado === "esperando" && minutosDesde(a.actualizadoEn) >= 5);
    if (!esperando.length) return new Set();
    const [pendientes, listos, mostrados, solicitudes, config] = await Promise.all([
        fs.where("Propuestas", "estado", "pendiente", 5).catch(() => []),
        fs.where("Propuestas", "estado", "cambio_listo", 10).catch(() => []),
        fs.where("Propuestas", "estado", "cambio_mostrado", 10).catch(() => []),
        fs.where("OficinaTareas", "estado", "por_aprobar", 10).catch(() => []),
        fs.get("Oficina/config").then(c => c || {}).catch(() => ({}))
    ]);
    const areas = Array.isArray(config.areas) && config.areas.length ? config.areas : [{ id: "contenido", lider: "jefe" }, { id: "it", lider: "desarrollador" }];
    const lideresConSolicitud = new Set(solicitudes.map(t => areas.find(a => a.id === t.area)?.lider).filter(Boolean));
    const sueltos = new Set();
    for (const a of esperando) {
        const esSeo = a.id === "seo" || /\bseo\b/i.test(a.rol || "");
        const esDev = !esSeo && (a.id === "desarrollador" || /desarroll/i.test(a.rol || ""));
        let motivo = lideresConSolicitud.has(a.id);
        if (a.esJefe || a.id === "jefe") motivo ||= pendientes.length > 0;
        if (esDev) motivo ||= listos.some(c => c.destino !== "web" && c.destino !== "repo") || mostrados.length > 0;
        if (esSeo) motivo ||= listos.some(c => c.destino === "web");
        if (!motivo) sueltos.add(a.id);
    }
    return sueltos;
}

/** Después de tu decisión: el jefe sigue «te necesita» solo si quedan otras propuestas esperando. */
async function jefeSegunPendientes(fs, sinId, burbujaLibre) {
    const pendientes = (await fs.where("Propuestas", "estado", "pendiente", 10).catch(() => [])).filter(x => x.id !== sinId);
    await moverEquipo(fs, "jefe", pendientes.length ? "esperando" : "libre",
        pendientes.length ? `${pendientes.length} propuesta${pendientes.length > 1 ? "s esperan" : " espera"} tu aprobación` : burbujaLibre);
}

async function moverEquipo(fs, rol, estado, burbuja) {
    const equipo = await cargarEquipo(fs);
    if (equipo[rol]) await fs.set(`Agentes/${equipo[rol].id}`, { estado, burbuja, actualizadoEn: new Date() }).catch(() => {});
}

async function contexto(fs) {
    const texto = (r) => r.ok ? r.text() : "";
    const [temas, historial, mezcla, leccionesRepo, hn, devto, lecciones, cola, aprendizaje, rechazadas, publicadas] = await Promise.all([
        fetch(RAW + "oficina/temas_jdt.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "historial.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "mezcla_estado.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "lecciones.md").then(texto).catch(() => ""),
        fetch("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=20").then(r => r.json()).catch(() => ({ hits: [] })),
        fetch("https://dev.to/api/articles?top=1&per_page=12", { headers: { "User-Agent": "jdt-oficina" } }).then(r => r.json()).catch(() => []),
        fs.list("OficinaLecciones", { orden: "fecha desc", limite: 8 }).catch(() => []),
        fs.where("Propuestas", "estado", "pendiente", 10).catch(() => []),
        fetch(RAW + "oficina/aprendizaje.json").then(r => r.ok ? r.json() : {}).catch(() => ({})),
        fs.where("Propuestas", "estado", "rechazada", 40).catch(() => []),
        fs.where("Propuestas", "estado", "publicada", 40).catch(() => [])
    ]);
    const ultimaVez = Object.fromEntries((historial || []).map(h => [h.url, h.fecha || ""]));
    const enCola = cola.map(p => p.tema?.url).filter(Boolean);
    return {
        temas: (temas || []).filter(t => !enCola.includes(t.url)).sort((a, b) => (ultimaVez[a.url] || "").localeCompare(ultimaVez[b.url] || "")),
        mezcla: Array.isArray(mezcla) ? mezcla : [],
        enCola: cola.map(p => p.tema?.titulo).filter(Boolean),
        tendencias: [
            ...(hn.hits || []).map(h => ({ titulo: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}` })),
            ...(Array.isArray(devto) ? devto : []).map(a => ({ titulo: a.title, url: a.url }))
        ].slice(0, 25),
        lecciones: [
            ...lecciones.map(l => `«${l.texto}»`),
            ...String(leccionesRepo).split("\n").filter(l => /^\s*-\s/.test(l)).slice(-6).map(l => l.replace(/^\s*-\s*/, ""))
        ].join(" · ").slice(0, 2500),
        aprendizaje: { por_rol: (aprendizaje && aprendizaje.por_rol) || {}, ...decisionesDueno(rechazadas, publicadas) }
    };
}

/** Cómo calificó Tomás lo que el dueño aprobó o rechazó: si rechazó piezas con nota alta, el revisor va blando. */
export function decisionesDueno(rechazadas = [], publicadas = [], n = 10) {
    const fecha = (p, campo) => new Date(p[campo] || p.actualizadaEn || 0).getTime() || 0;
    const ult = (l, campo) => [...l].sort((a, b) => fecha(b, campo) - fecha(a, campo)).slice(0, n).filter(p => Number(p.nota) > 0);
    const rech = ult(rechazadas, "rechazadaEn"), apro = ult(publicadas, "publicadaEn");
    if (!rech.length && !apro.length) return {};
    const prom = (l) => l.length ? Math.round(l.reduce((s, p) => s + Number(p.nota), 0) / l.length * 10) / 10 : null;
    const blandas = rech.filter(p => Number(p.nota) >= 8);
    const motivos = blandas.map(p => (p.motivo || "").trim()).filter(Boolean).slice(0, 4).map(m => `«${m.slice(0, 160)}»`);
    const lineas = [`DECISIONES DEL DUEÑO SOBRE PIEZAS QUE TÚ CALIFICASTE: aprobó ${apro.length} (tu nota promedio ${prom(apro) ?? "—"}) y rechazó ${rech.length} (tu nota promedio ${prom(rech) ?? "—"}).`];
    if (blandas.length) lineas.push(`Rechazó ${blandas.length} que tú habías puesto en 8 o más: fuiste blando. No pases a 8 algo que tenga estos problemas: ${motivos.join(" ") || "(no dejó motivo)"}`);
    const total = rech.length + apro.length;
    return {
        dueno: lineas.join("\n"),
        dueno_jefe: total >= 3 ? `El dueño aprobó ${apro.length} de las últimas ${total} propuestas decididas.` : ""
    };
}

/** Reparte los componentes del KIT de este video (obligatorios y prohibidos) según los últimos videos. Solo motor HyperFrames. */
async function repartirComponentes(h, fs, p, t, motor) {
    const regla = reglaVariedad(h.config);
    if (!regla.activa || motor === "python" || !fs) return null;
    const doc = await fs.get("Oficina/variedad").catch(() => null);
    const sel = elegirComponentes((doc?.recientes || []).filter(r => r.pieza !== p.id), regla);
    t.componentes = sel;
    return { regla, sel, doc };
}

/** Suma a la huella de esta pieza los componentes y transiciones que de verdad usó el animador. */
async function anotarComponentes(h, fs, p, res, doc) {
    doc = doc || await fs.get("Oficina/variedad").catch(() => null);
    const recientes = [...(doc?.recientes || [])];
    const i = recientes.findLastIndex(r => r.pieza === p.id);
    const extra = res.estudio ? huellaReceta(res.estudio) : huellaComponentes(res.html);
    if (i >= 0) recientes[i] = { ...recientes[i], ...extra };
    else recientes.push({ pieza: p.id, concepto: p.trabajo?.concepto || "", tipos: [], en: new Date().toISOString(), ...extra });
    for (let k = h.cambios.length - 1; k >= 0; k--) if (h.cambios[k].ruta === "Oficina/variedad") h.cambios.splice(k, 1);
    h.cambios.push({ ruta: "Oficina/variedad", datos: { recientes: recientes.slice(-30) } });
}

/** Revisa la variedad del guion (hasta 2 reintentos con la lista de problemas) y deja su huella para que los próximos videos sean distintos. */
async function verificarVariedad(h, fs, p, t, rehacer) {
    const regla = reglaVariedad(h.config);
    if (!regla.activa) return;
    const doc = await fs.get("Oficina/variedad").catch(() => null);
    const recientes = (doc?.recientes || []).filter(r => r.pieza !== p.id);
    const concepto = conceptoPorId(t.concepto);
    for (let i = 0; i < 2; i++) {
        const errores = revisarVariedad(t.guion.guion || t.guion, regla, concepto, recientes);
        if (!errores.length) break;
        t.guion = await rehacer(errores);
    }
    h.cambios.push({ ruta: "Oficina/variedad", datos: { recientes: [...recientes, huella(t.guion.guion || t.guion, t.concepto, p.id)].slice(-30) } });
}

export function tipoDeHoy(registros) {
    const recientes = (registros || []).slice(-10);
    const total = recientes.length + 1;
    let mejor = "util", deficit = -Infinity;
    for (const [tipo, { meta }] of Object.entries(MEZCLA)) {
        const d = meta * total - recientes.filter(r => r.tipo === tipo).length;
        if (d > deficit) { deficit = d; mejor = tipo; }
    }
    return mejor;
}

/** GitHub rechaza (422) un client_payload de más de ~65 000 caracteres: el render solo necesita estos campos. */
export const LIMITE_PAYLOAD = 60000;
const CAMPOS_RENDER = ["id", "slug", "tipo", "guion", "banner", "caption", "caption_banner", "tema", "banner_tema", "agentes", "sin_elevenlabs", "voz", "clase", "destino"];
const SOBRA = ["revision", "notas", "errores", "creadaEn", "actualizadaEn", "aprobadaEn", "listaEn", "error", "progreso", "trabajo", "previa", "informe", "investigacion", "historial", "variedad"];
export function propuestaParaGithub(propuesta) {
    const limpia = JSON.parse(JSON.stringify(propuesta, (k, v) => (SOBRA.includes(k) ? undefined : v)));
    if (JSON.stringify({ propuesta: limpia }).length <= LIMITE_PAYLOAD) return limpia;
    // Aun así pesa demasiado: solo lo que lee el render.
    return Object.fromEntries(CAMPOS_RENDER.filter(k => limpia[k] !== undefined).map(k => [k, limpia[k]]));
}

export { despachar as despacharPropuesta };
async function despachar(env, evento, propuesta) {
    if (!env.GITHUB_TOKEN) throw new Error("Falta el secreto GITHUB_TOKEN en el worker (permiso Contents: read/write en jdt-contenido)");
    const limpia = propuestaParaGithub(propuesta);
    const enviar = () => fetch(`https://api.github.com/repos/${REPO_CONTENIDO}/dispatches`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "jdt-oficina", "Content-Type": "application/json" },
        body: JSON.stringify({ event_type: evento, client_payload: { propuesta: limpia } })
    });
    // Un fallo de red o un 5xx de GitHub se reintenta una vez antes de rendirse.
    let r = await enviar().catch(err => ({ ok: false, status: 0, text: async () => String(err.message || err) }));
    if (!r.ok && (r.status === 0 || r.status >= 500)) {
        await new Promise(res => setTimeout(res, 2000));
        r = await enviar().catch(err => ({ ok: false, status: 0, text: async () => String(err.message || err) }));
    }
    if (!r.ok) throw new Error(`GitHub no aceptó el envío (${r.status}): ${(await r.text()).slice(0, 200)}`);
}

/** ¿Hay alguna ejecución de jdt-contenido en cola o corriendo? (entonces GitHub va lento, no perdió el pedido) */
async function githubOcupado(env) {
    const r = await fetch(`https://api.github.com/repos/${REPO_CONTENIDO}/actions/runs?per_page=15`, {
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "jdt-oficina" }
    }).catch(() => null);
    if (!r?.ok) return true;   // si no se puede saber, mejor esperar que duplicar
    const d = await r.json().catch(() => ({}));
    return (d.workflow_runs || []).some(x => x.status !== "completed" && /^oficina-(validar|previa|aprobada)/.test(x.display_title || x.event || ""));
}

export function leerJSON(texto) {
    const limpio = String(texto).replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { return JSON.parse(limpio); } catch { /* buscar el primer objeto */ }
    const m = limpio.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("El modelo no devolvió JSON");
    return JSON.parse(m[0]);
}

/** La cadena del agente y, al final, los respaldos de otros proveedores que no tenga (máx. 6). */
export function cadena(ag) {
    const propia = ag?.modelos?.length ? ag.modelos : [];
    return [...new Set([...propia, ...MODELOS_RESPALDO])].slice(0, 6);
}

export function limiteDe(config, id) {
    return (config.modelos || []).find(m => m.id === id)?.limiteDia || 0;
}
const diaBogota = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const minutosDesde = (f) => { const t = f ? new Date(f).getTime() : NaN; return Number.isFinite(t) ? (Date.now() - t) / 60000 : Infinity; };
const recortar = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const slug = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
function conEstado(msg, status) { const e = new Error(msg); e.status = status; return e; }
