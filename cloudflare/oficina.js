/**
 * JDT TECHNOLOGICS — Enrutador de modelos de la Oficina de agentes
 * Vive dentro del mismo worker "jdt" que publica la página, en /api/oficina (ver worker.js).
 *
 * El panel /admin le manda: la cadena de modelos del agente, su prompt y los mensajes.
 * El worker prueba los modelos en orden: si uno falla, se queda sin cuota (429) o pasó
 * su límite diario, salta al siguiente. Así se reparten las cuotas gratuitas entre
 * proveedores distintos y el modelo de pago queda solo como respaldo.
 *
 * Seguridad: solo atiende a usuarios con sesión de Firebase (token verificado) cuyo
 * correo esté en ALLOWED_EMAILS o que tenga su documento en la colección Admins (igual que /admin). Las claves de los proveedores son secretos del worker.
 *
 * Rutas (bajo /api/oficina):
 *   GET  /salud  -> { ok, proveedores: [...] }   (proveedores que tienen clave)
 *   GET  /uso/dias?dias=14 -> { fecha, dias: [{ dia, uso: { modelo_o_agente: llamadas } }] }  (gráficas de «Resumen»)
 *   GET  /modelos/estado -> { conClave, info: { id: { existe, contexto, topeTokens } }, aciertos }  (para repartir modelos; no gasta cuota)
 *   GET  /uso    -> { fecha, uso: { "proveedor:modelo": n } }   (requiere KV "USO")
 *   POST /avisos/prueba -> manda una notificación push de prueba (avisos.js)
 *   POST /pedidos, /pedidos/:id/seguir -> chats, grupos y tareas de equipo procesados aquí (conversaciones.js)
 *   POST /chat   -> { texto, modelo, intentos }
 *        body: { modelos: [{ id: "groq:llama-3.3-70b-versatile", limiteDia: 500 }], sistema, mensajes: [{ role, content }], json }
 */

import { validado, aprobar, rechazar, renderListo, previaLista, solicitarProduccion, reintentarPropuesta, reintentarTodo, vaciarFilaReintentos, borrarPropuesta, pausarPropuesta, continuarPropuesta } from "./produccion.js";
import { pedirCambio, aprobarCambio, rechazarCambio, reintentarCambio, borrarCambio, pausarCambio, continuarCambio, pedirMuestra, cambioProbado, cambioAplicado, probarRepo } from "./desarrollo.js";
import { firestore } from "./firestore.js";
import { leerEstado, cadenaCompleta, agotadoHasta, clasificarError, anotarCuotas, topeTokens, anotarTope, decidirAhorro, usoDelDia, sumarUsoDia, usoPorDias, usoDeCampo, ordenarConReparto, repartoActivo } from "./cuotas.js";
import { liberarPedido, crearPedido, avanzarPedido, pausarTarea, continuarTarea, reanudarTarea } from "./conversaciones.js";
import { avisar } from "./avisos.js";
import { puestoDe } from "./desempeno.js";
import { revisarAhora } from "./posicionamiento.js";

const PROVEEDORES = {
    openrouter: { clave: "OPENROUTER_API_KEY", tipo: "openai", url: "https://openrouter.ai/api/v1/chat/completions" },
    groq: { clave: "GROQ_API_KEY", tipo: "openai", url: "https://api.groq.com/openai/v1/chat/completions" },
    openai: { clave: "OPENAI_API_KEY", tipo: "openai", url: "https://api.openai.com/v1/chat/completions" },
    gemini: { clave: "GEMINI_API_KEY", tipo: "gemini" },
    cloudflare: { clave: "AI", tipo: "cloudflare" },   // Workers AI: gratis (10 000 neuronas/día), sin clave: es el binding [ai] del worker
    anthropic: { clave: "ANTHROPIC_API_KEY", tipo: "anthropic" }
};
const TIMEOUT_MS = 90000;          // los modelos grandes gratis (Nemotron 3 Ultra) pueden tardar
const PAUSA_REINTENTO_MS = 6000;
const LIMITE_CHAT_MS = 75000;      // el chat del admin nunca espera más que esto
const ES_TEMPORAL = /HTTP (429|500|502|503|504)|tiempo de espera|high demand|overloaded|rate-limited/i;
const MAX_MENSAJES = 20;
const MAX_CARACTERES = 24000;
export const MAX_SISTEMA = 16000;   // tope del prompt de sistema que se manda a un modelo

/**
 * Arma el prompt de sistema sin perder las reglas de la tarea. Antes se unía todo y se cortaba al final: lo que se perdía era
 * justo lo último (formato de salida, prohibidos, colores), y las instrucciones largas del dueño tumbaban la tarea.
 * Ahora `tarea` (y `cola`) van enteras y lo que se recorta, si hace falta, son las partes del dueño/área/lecciones.
 */
export function unirSistema(partes, tarea = "", cola = "", max = MAX_SISTEMA) {
    const fijo = [tarea, cola].filter(Boolean).join("\n\n");
    const libres = (partes || []).map(x => String(x || "").trim()).filter(Boolean);
    const cupo = Math.max(1500, max - fijo.length - 70 * (libres.length + 1));   // 70: separadores y la nota de recorte
    const total = libres.reduce((n, x) => n + x.length, 0);
    const ajustadas = total <= cupo ? libres : libres.map(x => {
        const n = Math.max(300, Math.floor(x.length * cupo / total));
        return x.length <= n ? x : x.slice(0, n - 40).trimEnd() + "\n[…recortado para que quepan las reglas de la tarea…]";
    });
    return [...ajustadas, fijo].filter(Boolean).join("\n\n");
}

/**
 * Atiende las rutas de la oficina. "prefijo" es donde vive dentro del sitio (p. ej. "/api/oficina").
 */
export async function manejarOficina(request, env, prefijo = "", ctx = null) {
        const cors = corsHeaders(request, env);
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
        const responder = (data, status = 200) =>
            new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" } });

        try {
            const ruta = new URL(request.url).pathname.slice(prefijo.length).replace(/\/$/, "");

            // Avisos de GitHub Actions (con secreto compartido, sin sesión de Firebase)
            const avisos = { "/validado": validado, "/previa-lista": previaLista, "/render-listo": renderListo, "/cambio-probado": cambioProbado, "/cambio-aplicado": cambioAplicado };
            if (request.method === "POST" && avisos[ruta]) {
                if (!env.OFICINA_SECRETO || !(await iguales(request.headers.get("X-Oficina-Secreto") || "", env.OFICINA_SECRETO))) throw conEstado("Secreto inválido", 401);
                return responder(await avisos[ruta](env, await request.json()));
            }

            const usuario = await verificarFirebase(request, env);

            if (ruta === "/posicion/revisar" && request.method === "POST") return responder(await revisarAhora(env, usuario.email));
            if (ruta === "/producir" && request.method === "POST") {
                // No se produce aquí: el navegador no espera. El turno de cada minuto la atiende (worker.js).
                return responder(await solicitarProduccion(env, usuario.email));
            }
            // Fila de reintentos (fila.js): todas las piezas en error, una tras otra.
            if (ruta === "/fila/reintentar" && request.method === "POST") return responder(await reintentarTodo(env, usuario.email));
            if (ruta === "/fila/vaciar" && request.method === "POST") return responder(await vaciarFilaReintentos(env));
            const accion = ruta.match(/^\/propuestas\/([A-Za-z0-9_-]+)\/(aprobar|rechazar|reintentar|borrar|pausar|continuar)$/);
            if (accion && request.method === "POST") {
                const [, id, que] = accion;
                if (que === "aprobar") return responder(await aprobar(env, id, usuario.email));
                if (que === "reintentar") return responder(await reintentarPropuesta(env, id, usuario.email));
                if (que === "borrar") return responder(await borrarPropuesta(env, id, usuario.email));
                if (que === "pausar") return responder(await pausarPropuesta(env, id, usuario.email));
                if (que === "continuar") return responder(await continuarPropuesta(env, id, usuario.email));
                const body = await request.json().catch(() => ({}));
                return responder(await rechazar(env, id, String(body.motivo || ""), usuario.email));
            }

            const tarea = ruta.match(/^\/tareas\/([A-Za-z0-9_-]+)\/(pausar|continuar|reanudar)$/);
            if (tarea && request.method === "POST") {
                const [, id, que] = tarea;
                if (que === "pausar") return responder(await pausarTarea(env, id));
                if (que === "continuar") return responder(await continuarTarea(env, id));
                return responder(await reanudarTarea(env, id));
            }

            // Cambios de código: jdt-contenido (desarrollador) o la página (SEO, destino "web"); pedir, aprobar, rechazar…
            if (ruta === "/cambios" && request.method === "POST") {
                const body = await request.json().catch(() => ({}));
                if (body.tipo === "muestra") return responder(await pedirMuestra(env, { pedido: body.pedido, voz: body.voz, propuestaId: body.propuestaId, quien: usuario.email }));
                return responder(await pedirCambio(env, { pedido: body.pedido, origen: body.origen === "chat" ? "chat" : "manual", contexto: body.contexto, quien: usuario.email, destino: body.destino === "web" ? "web" : "contenido", repoId: String(body.repoId || ""), agenteId: String(body.agenteId || "") }));
            }
            if (ruta === "/repos/probar" && request.method === "POST") {
                return responder(await probarRepo(env, await request.json().catch(() => ({}))));
            }
            const cambio = ruta.match(/^\/cambios\/([A-Za-z0-9_-]+)\/(aprobar|rechazar|reintentar|borrar|pausar|continuar)$/);
            if (cambio && request.method === "POST") {
                const [, id, que] = cambio;
                if (que === "aprobar") return responder(await aprobarCambio(env, id, usuario.email));
                if (que === "reintentar") return responder(await reintentarCambio(env, id, usuario.email));
                if (que === "borrar") return responder(await borrarCambio(env, id));
                if (que === "pausar") return responder(await pausarCambio(env, id, usuario.email));
                if (que === "continuar") return responder(await continuarCambio(env, id, usuario.email));
                const body = await request.json().catch(() => ({}));
                return responder(await rechazarCambio(env, id, String(body.motivo || ""), usuario.email));
            }

            // Prueba de notificaciones push: le manda un aviso a todos los dispositivos activados.
            if (ruta === "/avisos/prueba" && request.method === "POST") {
                return responder(await avisar(env, { titulo: "Avisos de la oficina activados", cuerpo: "Así te avisaré cuando termine una gestión.", etiqueta: "prueba" }));
            }
            if (ruta === "/salud" && request.method === "GET") {
                return responder({ ok: true, usuario: usuario.email, proveedores: Object.keys(PROVEEDORES).filter(p => env[PROVEEDORES[p].clave]) });
            }
            if (ruta === "/modelos/estado" && request.method === "GET") return responder(await estadoModelos(env));
            if (ruta === "/uso" && request.method === "GET") {
                return responder({ fecha: hoy(), uso: await leerUso(env) });
            }
            // Gráficas de «Resumen»: cuánto se usó cada modelo y cuánto llamó cada agente, día por día.
            if (ruta === "/uso/dias" && request.method === "GET") {
                const dias = new URL(request.url).searchParams.get("dias");
                return responder({ fecha: hoy(), dias: await usoPorDias(firestore(env), dias) });
            }
            // Chats, grupos y tareas de equipo: se procesan aquí aunque cierres la página (el cron termina lo que falte).
            const avanzar = async (id) => {
                const trabajo = avanzarPedido(env, id);
                ctx?.waitUntil?.(trabajo.catch(() => {}));   // si se corta la conexión, sigue unos segundos más (máx. ~30 s)
                // Si el navegador se va y la fase no termina a tiempo, se suelta el bloqueo antes de que Cloudflare la corte:
                // el cron la retoma en el siguiente minuto y la termina sin que nadie tenga la página abierta.
                const corte = new Promise(res => {
                    trabajo.then(() => res(null), () => res(null));   // terminó a tiempo: nada que soltar
                    request.signal?.addEventListener?.("abort", () => setTimeout(() => { liberarPedido(env, id).catch(() => {}).then(() => res(null)); }, 26000));
                });
                ctx?.waitUntil?.(corte);
                return Promise.race([trabajo, corte]);
            };
            if (ruta === "/pedidos" && request.method === "POST") {
                const creado = await crearPedido(env, await request.json(), usuario.email);
                return responder({ ...creado, ...(creado.reusado ? {} : await avanzar(creado.id)) });
            }
            const pedido = ruta.match(/^\/pedidos\/([A-Za-z0-9_-]+)\/seguir$/);
            if (pedido && request.method === "POST") return responder(await avanzar(pedido[1]));
            if (ruta === "/chat" && request.method === "POST") {
                const body = await request.json();
                return responder(await chat({ ...body, imagenes: undefined, maxCaracteres: undefined, limiteMs: LIMITE_CHAT_MS }, env));
            }
            return responder({ error: "Ruta no encontrada" }, 404);
        } catch (err) {
            return responder({ error: err.message || String(err), intentos: err.intentos }, err.status || 500);
        }
}

/* ---------- Chat con respaldo ---------- */
/** Para otros módulos del worker (producción): misma cadena de respaldo y límites diarios. */
export async function chatConCadena(env, body) {
    return chat(body, env);
}

async function chat(body, env) {
    let modelos = (body.modelos || []).filter(m => m && typeof m.id === "string" && m.id.includes(":")).slice(0, 8);
    if (!modelos.length) throw conEstado("No se indicó ningún modelo", 400);
    // Que nadie se quede sin responder por cuota: después de los modelos del agente va el resto del catálogo,
    // y los que ya se sabe que están sin cupo se saltan sin gastar tiempo (Oficina/cuotas).
    let fsCuotas = null;
    try { fsCuotas = env.__fsPruebas || (env.FIREBASE_SERVICE_ACCOUNT ? firestore(env) : null); } catch { fsCuotas = null; }
    const { cuotas, catalogo, ahorro, reparto } = await leerEstado(fsCuotas).catch(() => ({ cuotas: {}, catalogo: [], ahorro: null }));
    await frenarPorAhorro(env, body, ahorro, catalogo, fsCuotas);
    if (body.soloEstos !== true) {
        // Con reparto, cada agente gasta primero SU modelo; sin reparto (o en llamadas sin agente) sigue la cadena de siempre.
        if (repartoActivo(reparto) && body.agente) modelos = ordenarConReparto(modelos, catalogo, reparto, String(body.agente), await usoDelDia(fsCuotas).catch(() => ({})));
        else modelos = cadenaCompleta(modelos, catalogo, cuotas);
    }
    // Con imágenes (revisor visual) solo sirven los proveedores a los que sabemos mandárselas: hoy, Gemini.
    const imagenes = (Array.isArray(body.imagenes) ? body.imagenes : []).filter(i => i?.datos && /^image\//.test(i.mime || "")).slice(0, 4);
    if (imagenes.length) modelos = modelos.filter(m => m.id.startsWith("gemini:"));
    if (!modelos.length) throw conEstado("Ninguno de los modelos indicados puede ver imágenes", 400);
    let mensajes = (body.mensajes || [])
        .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-MAX_MENSAJES)
        .map(m => ({ role: m.role, content: m.content.slice(0, Math.min(body.maxCaracteres || MAX_CARACTERES, 250000)) }));   // el desarrollador manda scripts enteros
    if (!mensajes.length || mensajes[mensajes.length - 1].role !== "user") throw conEstado("El último mensaje debe ser del usuario", 400);
    // Si aún así se pasa del tope, se recorta por el MEDIO: el principio (quién es) y el final (formato de salida) se conservan.
    const crudo = String(body.sistema || "");
    const sistema = (crudo.length <= MAX_SISTEMA ? crudo : crudo.slice(0, Math.floor(MAX_SISTEMA * 0.4)) + "\n[…recortado…]\n" + crudo.slice(-Math.floor(MAX_SISTEMA * 0.6) + 20))
        + (body.json ? "\n\nResponde únicamente con JSON válido, sin texto adicional." : "");

    const intentos = [];
    const temporales = [];
    // Tope total opcional (chat del admin): así el navegador siempre recibe respuesta antes de cortar.
    const fin = body.limiteMs ? Date.now() + body.limiteMs : Infinity;
    const queda = () => fin - Date.now();
    const espera = () => Math.max(5000, Math.min(TIMEOUT_MS, queda() - 1500));
    let proximoCupo = null;
    // Tope de llamadas reales a modelos (lo usa el turno del cron): cada intento es una petición más y el worker tiene
    // pocas por ejecución; si se pasa, ni siquiera alcanza a guardar el error y la tarea se queda colgada.
    const maxLlamadas = body.maxLlamadas > 0 ? body.maxLlamadas : Infinity;
    let llamadas = 0;
    const otraLlamada = () => { if (llamadas >= maxLlamadas) return false; llamadas++; return true; };
    for (const { id, limiteDia } of modelos) {
        const agotado = agotadoHasta(cuotas, id);
        if (agotado) {
            intentos.push({ modelo: id, error: `sin cuota hasta las ${horaBogota(agotado)} (lo salté)`, cuota: true });
            if (!proximoCupo || agotado < proximoCupo) proximoCupo = agotado;
            continue;
        }
        if (queda() < 8000) { intentos.push({ modelo: id, error: "sin tiempo para probarlo" }); continue; }
        const [proveedor, ...resto] = id.split(":");
        const modelo = resto.join(":");
        const cfg = PROVEEDORES[proveedor];
        if (!cfg) { intentos.push({ modelo: id, error: "proveedor desconocido" }); continue; }
        if (!env[cfg.clave]) { intentos.push({ modelo: id, error: "sin clave configurada" }); continue; }
        if (limiteDia > 0 && (await usoDe(env, id, fsCuotas)) >= limiteDia) { intentos.push({ modelo: id, error: "límite diario alcanzado", cuota: true }); continue; }
        // Pedido que no se puede recortar (el código que edita Juan) y que ya sabemos que no cabe en este modelo: se salta sin gastar intento.
        if (body.noRecortar === true) {
            const topeAntes = topeTokens(cuotas, id);
            const pesa = (sistema.length + mensajes.reduce((n, m) => n + m.content.length, 0)) / 3.2;
            if (topeAntes && pesa > topeAntes) { intentos.push({ modelo: id, error: `no cabe: el pedido pesa ~${Math.round(pesa)} tokens y este modelo acepta ${topeAntes} (lo salté)` }); continue; }
        }
        if (!otraLlamada()) { intentos.push({ modelo: id, error: `no se probó: ya van ${maxLlamadas} intentos en este turno` }); break; }
        try {
            let texto;
            // Si ya sabemos que este modelo acepta pocos tokens por pedido, se recorta de una vez (sin gastar un intento).
            const tope = topeTokens(cuotas, id);
            const tokens = (sistema.length + mensajes.reduce((n, m) => n + m.content.length, 0)) / 3.2;
            const recortable = body.noRecortar !== true;   // el código que el desarrollador edita no se recorta: va a otro modelo
            const previo = recortable && tope && tokens > tope * 0.8 ? achicar(sistema, mensajes, Math.max(0.15, (tope * 0.8) / tokens)) : { sistema, mensajes };
            try { texto = await llamar(cfg, env[cfg.clave], modelo, previo.sistema, previo.mensajes, !!body.json, espera(), imagenes); }
            catch (err) {
                // «Request too large» (Groq gratis: ~8 000 tokens por minuto por pedido): se recorta el pedido a lo
                // que cabe y se repite UNA vez en ese mismo modelo, en vez de perderlo para todos los chats largos.
                const f = factorParaCaber(err.message);
                const lim0 = String(err.message).match(/Limit\s*:?\s*(\d+)/i);
                if (f && lim0) await anotarTope(fsCuotas, id, +lim0[1]);
                if (!f || !recortable || queda() < 10000 || !otraLlamada()) throw err;
                const chico = achicar(sistema, mensajes, f);
                texto = await llamar(cfg, env[cfg.clave], modelo, chico.sistema, chico.mensajes, !!body.json, espera(), imagenes);
            }
            validarRespuesta(texto, body);
            await sumarUso(env, id, fsCuotas, body.agente);
            return { texto, modelo: id, intentos };
        } catch (err) {
            const sinCupo = clasificarError(id, err.message);
            intentos.push({ modelo: id, error: err.message, cuota: sinCupo.length > 0 });
            if (sinCupo.length) {
                await anotarCuotas(fsCuotas, sinCupo);
                const h = new Date(sinCupo[0].hasta);
                if (!proximoCupo || h < proximoCupo) proximoCupo = h;
                // Solo vale la pena reintentar en esta misma llamada si el límite es de segundos.
                if (h.getTime() - Date.now() <= PAUSA_REINTENTO_MS + 3000) temporales.push({ cfg, id, modelo });
            } else if (ES_TEMPORAL.test(err.message)) temporales.push({ cfg, id, modelo });
        }
    }
    // Saturación pasajera (503, 429 «upstream», tiempo agotado): una segunda vuelta tras una pausa corta.
    if (temporales.length && queda() > PAUSA_REINTENTO_MS + 15000) {
        await new Promise(r => setTimeout(r, PAUSA_REINTENTO_MS));
        for (const { cfg, id, modelo } of temporales) {
            if (queda() < 10000 || !otraLlamada()) break;
            try {
                const texto = await llamar(cfg, env[cfg.clave], modelo, sistema, mensajes, !!body.json, espera(), imagenes);
                validarRespuesta(texto, body);
                await sumarUso(env, id, fsCuotas, body.agente);
                return { texto, modelo: id, intentos };
            } catch (err) {
                intentos.push({ modelo: id + " (2.º intento)", error: err.message });
            }
        }
    }
    const todosSinCupo = intentos.length && intentos.every(i => i.cuota || /sin clave configurada|proveedor desconocido/.test(i.error));
    if (todosSinCupo) {
        const e = conEstado(`Todos los modelos de la oficina están sin cuota en este momento${proximoCupo ? `; el primero vuelve a tener cupo a las ${horaBogota(proximoCupo)} (hora de Colombia)` : ""}. Para no volver a quedarte sin modelos, agrega créditos en OpenRouter o un proveedor de pago en «Modelos».`, 429);
        e.intentos = intentos;
        throw e;
    }
    const sinTiempo = fin !== Infinity && queda() < 10000;
    const e = conEstado((sinTiempo ? `Los modelos están saturados o lentos ahora mismo (se agotaron los ${Math.round(body.limiteMs / 1000)} s). Intenta en un momento. Detalle: ` : "Ningún modelo respondió. ")
        + intentos.map(i => `${i.modelo}: ${i.error}`).join(" · "), sinTiempo ? 504 : 502);
    e.intentos = intentos;
    throw e;
}

/**
 * Lo que se sabe HOY de los modelos del catálogo, para repartirlos: si el proveedor todavía los ofrece, cuánto texto aceptan y
 * cómo le ha ido a cada agente con ellos. Solo consulta listas (no llama a ningún modelo), así que no gasta cuota.
 */
export async function estadoModelos(env, pedirLista = listaDeProveedor) {
    let fs = null;
    try { fs = env.__fsPruebas || (env.FIREBASE_SERVICE_ACCOUNT ? firestore(env) : null); } catch { fs = null; }
    const conClave = Object.keys(PROVEEDORES).filter(p => env[PROVEEDORES[p].clave]);
    const { cuotas, catalogo } = await leerEstado(fs).catch(() => ({ cuotas: {}, catalogo: [] }));
    const listas = Object.fromEntries(await Promise.all(["groq", "gemini"].filter(p => conClave.includes(p)).map(async p => [p, await pedirLista(p, env[PROVEEDORES[p].clave]).catch(() => null)])));
    const info = {};
    for (const { id } of catalogo) {
        const p = id.split(":")[0], lista = listas[p], en = lista?.[id.slice(p.length + 1)], x = {};
        if (lista) { x.existe = !!en; if (en?.contexto) x.contexto = en.contexto; }
        const falla = Object.values(cuotas || {}).find(c => c?.id === id && /no existe/.test(c.motivo || "") && new Date(c.hasta) > new Date());
        if (falla) x.existe = false;
        const tope = topeTokens(cuotas, id);
        if (tope) x.topeTokens = tope;
        if (Object.keys(x).length) info[id] = x;
    }
    const aciertos = {};
    if (fs?.list) {
        const [agentes, hojas] = await Promise.all([fs.list("Agentes", { campos: ["rol", "puesto"] }).catch(() => []), fs.list("OficinaDesempeno").catch(() => [])]);
        for (const a of agentes || []) {
            const h = (hojas || []).find(d => d.id === "p-" + puestoDe(a));
            for (const m of Object.values(h?.modelos || {})) if (m.intentos >= 5) (aciertos[a.id] ||= {})[m.id] = (m.aciertos + 1) / (m.intentos + 2);
        }
    }
    return { conClave, info, aciertos };
}
async function listaDeProveedor(p, clave) {
    const r = p === "groq"
        ? await fetch("https://api.groq.com/openai/v1/models", { headers: { Authorization: "Bearer " + clave }, signal: AbortSignal.timeout(8000) })
        : await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", { headers: { "x-goog-api-key": clave }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const d = await r.json(), l = p === "groq" ? (d.data || []).filter(m => m.active !== false).map(m => [m.id, { contexto: m.context_window || 0 }])
        : (d.models || []).map(m => [String(m.name).replace(/^models\//, ""), { contexto: m.inputTokenLimit || 0 }]);
    return l.length ? Object.fromEntries(l) : null;
}

/** Modo ahorro: antes de gastar una llamada se mira cuánto de la cuota gratuita de hoy ya se usó (ver cuotas.js). */
async function frenarPorAhorro(env, body, ahorro, catalogo, fs) {
    if (!ahorro?.activo) return;
    const agente = String(body.agente || "");
    let usado = 0, capacidad = 0;
    if (body.prioridad && body.prioridad !== "alta") {
        const conLimite = (catalogo || []).filter(m => m?.limiteDia > 0 && PROVEEDORES[String(m.id).split(":")[0]] && env[PROVEEDORES[String(m.id).split(":")[0]].clave]);
        capacidad = conLimite.reduce((n, m) => n + m.limiteDia, 0);
        usado = (await Promise.all(conLimite.map(async m => Math.min(m.limiteDia, await usoDe(env, m.id, fs))))).reduce((n, x) => n + x, 0);
    }
    const usoAgente = agente && ahorro.presupuesto?.[agente] ? await usoDe(env, "agente:" + agente, fs) : 0;
    const motivo = decidirAhorro(ahorro, { prioridad: body.prioridad || "normal", agente, usado, capacidad, usoAgente });
    if (motivo) throw Object.assign(conEstado(`Modo ahorro: ${motivo}.`, 429), { ahorro: true });
}

/** Con json:true, una respuesta que no es un objeto JSON (o que no trae ninguna de las claves esperadas) cuenta como fallo del
 *  modelo: se pasa al siguiente en vez de entregar un «{}» que después se confunde con «no propuso nada». */
export function validarRespuesta(texto, body) {
    if (!body.json) return;
    const limpio = String(texto).replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    let obj;
    try { obj = JSON.parse(limpio); }
    catch {
        const m = limpio.match(/\{[\s\S]*\}/);
        try { obj = m ? JSON.parse(m[0]) : null; } catch { obj = null; }
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj) || !Object.keys(obj).length) throw new Error("respuesta sin JSON válido");
    const claves = Array.isArray(body.claves) ? body.claves : [];
    if (claves.length && !claves.some(k => limpio.includes(`"${k}"`))) throw new Error(`el JSON no trae ${claves.map(k => `«${k}»`).join(" ni ")}`);
}

async function llamar(cfg, clave, modelo, sistema, mensajes, json, timeout = TIMEOUT_MS, imagenes = []) {
    if (cfg.tipo === "openai") {
        const inicio = Date.now();
        // GPT-OSS razona antes de responder: con poco presupuesto gasta todo pensando y devuelve el texto vacío.
        // Se le pide razonar poco y se le da espacio de sobra para el JSON largo de un guion.
        let razonador = /^openai\/gpt-oss/.test(modelo) && cfg.url.includes("groq");
        const enviar = (modoJson, ms) => pedir(ms, cfg.url, {
            Authorization: "Bearer " + clave,
            ...(cfg.url.includes("openrouter") ? { "HTTP-Referer": "https://jdt.technologicsjdt.workers.dev", "X-Title": "JDT Oficina" } : {})
        }, {
            model: modelo,
            messages: [...(sistema ? [{ role: "system", content: sistema }] : []), ...mensajes],
            ...(modoJson ? { response_format: { type: "json_object" } } : {}),
            ...(razonador ? { reasoning_effort: "low", max_completion_tokens: 16384 } : {})
        });
        const contenido = (data) => {
            const c = data?.choices?.[0];
            if (!c?.message?.content?.trim()) throw new Error(`respuesta vacía${c?.finish_reason ? " (fin: " + c.finish_reason + ")" : ""}`);
            return c.message.content;
        };
        try {
            try { return texto(contenido(await enviar(json, timeout))); }
            catch (err) {
                // Si el proveedor no acepta esos parámetros, se repite sin ellos.
                if (!razonador || !/HTTP 400.*(reasoning_effort|max_completion_tokens)/i.test(err.message)) throw err;
                razonador = false;
                return texto(contenido(await enviar(json, timeout - (Date.now() - inicio))));
            }
        } catch (err) {
            // Groq rechaza la respuesta si su propio JSON sale mal formado (HTTP 400 json_validate_failed).
            // Se repite una vez sin modo JSON: el texto se lee luego con leerJSON, que tolera ```json y texto alrededor.
            const resta = timeout - (Date.now() - inicio);
            if (!json || !/HTTP 400.*(json_validate|validate JSON)/i.test(err.message) || resta < 5000) throw err;
            return texto(contenido(await enviar(false, resta)));
        }
    }
    if (cfg.tipo === "gemini") {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelo)}:generateContent`;
        const data = await pedir(timeout, url, { "x-goog-api-key": clave }, {
            ...(sistema ? { systemInstruction: { parts: [{ text: sistema }] } } : {}),
            contents: mensajes.map((m, i) => ({ role: m.role === "assistant" ? "model" : "user",
                parts: [{ text: m.content }, ...(i === mensajes.length - 1 ? imagenes.map(x => ({ inlineData: { mimeType: x.mime, data: x.datos } })) : [])] })),
            ...(json ? { generationConfig: { responseMimeType: "application/json" } } : {})
        });
        return texto(data?.candidates?.[0]?.content?.parts?.map(p => p.text).join(""));
    }
    if (cfg.tipo === "cloudflare") {
        // Workers AI por binding: sin clave ni URL. Se corta por tiempo igual que los demás.
        const salida = await Promise.race([
            clave.run(modelo, { messages: [...(sistema ? [{ role: "system", content: sistema }] : []), ...mensajes], max_tokens: 8192, ...(json ? { response_format: { type: "json_object" } } : {}) }),
            new Promise((_, no) => setTimeout(() => no(new Error("tiempo de espera agotado")), timeout))
        ]);
        const t = typeof salida === "string" ? salida : salida?.response ?? salida?.choices?.[0]?.message?.content;
        return texto(typeof t === "object" ? JSON.stringify(t) : t);
    }
    if (cfg.tipo === "anthropic") {
        const data = await pedir(timeout, "https://api.anthropic.com/v1/messages", {
            "x-api-key": clave, "anthropic-version": "2023-06-01"
        }, { model: modelo, max_tokens: 8192, ...(sistema ? { system: sistema } : {}), messages: mensajes });
        return texto(data?.content?.filter(b => b.type === "text").map(b => b.text).join(""));
    }
    throw new Error("tipo de proveedor no soportado");
}

async function pedir(timeout, url, headers, body) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
        if (!r.ok) {
            const detalle = (await r.text()).replace(/\s+/g, " ").slice(0, 400);
            throw new Error(`HTTP ${r.status}${r.status === 429 ? " (sin cuota)" : ""}: ${detalle}`);
        }
        return await r.json();
    } catch (err) {
        if (err.name === "AbortError") throw new Error("tiempo de espera agotado");
        throw err;
    } finally { clearTimeout(t); }
}

function texto(t) {
    if (!t || !String(t).trim()) throw new Error("respuesta vacía");
    return String(t).trim();
}

/** «Limit 8000, Requested 10234» → fracción del pedido que cabe (con margen), o 0 si el error no es de tamaño. */
export function factorParaCaber(msg) {
    if (!/HTTP 413|too large|context.?length|maximum context|reduce (the length|your message)/i.test(String(msg))) return 0;
    const m = String(msg).match(/Limit\s*:?\s*(\d+)[^\d]+Requested\s*:?\s*(\d+)/i);
    const f = m ? (+m[1] / +m[2]) * 0.8 : 0.5;
    return Math.max(0.15, Math.min(0.9, f));
}

/** Recorta sistema y mensajes al factor dado: guarda el principio y sobre todo el final (lo que pidió el dueño). */
export function achicar(sistema, mensajes, f) {
    const corta = (t, n) => t.length <= n ? t : t.slice(0, Math.floor(n * 0.45)) + "\n[…recortado para caber en el modelo…]\n" + t.slice(-Math.floor(n * 0.55));
    const total = mensajes.reduce((s, m) => s + m.content.length, 0) + sistema.length;
    const meta = Math.floor(total * f);
    // Primero los mensajes viejos se van; luego se recorta el más largo; el sistema se recorta al final.
    let ms = mensajes.slice(-Math.max(1, Math.ceil(mensajes.length * Math.min(1, f + 0.3))));
    if (ms[0]?.role !== "user") ms = ms.slice(1).length ? ms.slice(1) : ms;
    const paraMensajes = Math.max(1500, meta - Math.min(sistema.length, Math.floor(meta * 0.35)));
    const largo = ms.reduce((s, m) => s + m.content.length, 0);
    if (largo > paraMensajes) ms = ms.map(m => ({ ...m, content: corta(m.content, Math.max(400, Math.floor(m.content.length * paraMensajes / largo))) }));
    const resto = Math.max(1200, meta - ms.reduce((s, m) => s + m.content.length, 0));
    return { sistema: corta(sistema, resto), mensajes: ms };
}

const horaBogota = (d) => new Date(new Date(d).getTime() - 5 * 3600 * 1000).toISOString().slice(11, 16);

/* ---------- Uso diario (KV opcional "USO") ---------- */
const hoy = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10); // día de Bogotá
async function usoDe(env, id, fs) {
    if (!env.USO) return usoDeCampo(await usoDelDia(fs), id);
    return parseInt(await env.USO.get(`uso:${hoy()}:${id}`), 10) || 0;
}
async function sumarUso(env, id, fs, agente = "") {
    const ids = [id, agente && "agente:" + agente].filter(Boolean);   // cada llamada cuenta para el modelo y para quien la hizo
    if (!env.USO) return sumarUsoDia(fs, ...ids);
    for (const x of ids) {
        const k = `uso:${hoy()}:${x}`;
        await env.USO.put(k, String((parseInt(await env.USO.get(k), 10) || 0) + 1), { expirationTtl: 3 * 86400 });
    }
}
async function leerUso(env) {
    // Sin KV el uso vive en Firestore (OficinaUso/{día}): antes /uso devolvía vacío aunque sí se contaba.
    if (!env.USO) { try { return env.FIREBASE_SERVICE_ACCOUNT ? await usoDelDia(firestore(env)) : {}; } catch { return {}; } }
    const pref = `uso:${hoy()}:`;
    const lista = await env.USO.list({ prefix: pref });
    const out = {};
    for (const k of lista.keys) out[k.name.slice(pref.length)] = parseInt(await env.USO.get(k.name), 10) || 0;
    return out;
}

/* ---------- Seguridad ---------- */
function corsHeaders(request, env) {
    const origen = request.headers.get("Origin") || "";
    const permitidos = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
    const ok = permitidos.includes(origen);
    return {
        "Access-Control-Allow-Origin": ok ? origen : (permitidos[0] || "null"),
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin"
    };
}

let jwksCache = { claves: null, vence: 0 };
async function verificarFirebase(request, env) {
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) throw conEstado("Falta la sesión", 401);
    const [h64, p64, s64] = token.split(".");
    if (!s64) throw conEstado("Token inválido", 401);
    const header = JSON.parse(b64texto(h64));
    const payload = JSON.parse(b64texto(p64));
    const proyecto = env.FIREBASE_PROJECT_ID;
    const ahora = Math.floor(Date.now() / 1000);
    if (header.alg !== "RS256") throw conEstado("Token inválido", 401);
    if (payload.aud !== proyecto || payload.iss !== `https://securetoken.google.com/${proyecto}`) throw conEstado("Token de otro proyecto", 401);
    if (!payload.exp || payload.exp < ahora || payload.iat > ahora + 60) throw conEstado("Sesión vencida, vuelve a entrar", 401);

    if (!jwksCache.claves || Date.now() > jwksCache.vence) {
        const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com").catch(() => null);
        const claves = r?.ok ? (await r.json().catch(() => ({}))).keys : null;
        if (!Array.isArray(claves)) {
            if (!jwksCache.claves) throw conEstado("No se pudieron leer las claves de Google para revisar tu sesión; intenta en un momento", 503);
        } else {
            const maxAge = parseInt((r.headers.get("Cache-Control") || "").match(/max-age=(\d+)/)?.[1] || "3600", 10);
            jwksCache = { claves, vence: Date.now() + maxAge * 1000 };
        }
    }
    const jwk = jwksCache.claves.find(k => k.kid === header.kid);
    if (!jwk) throw conEstado("Token inválido", 401);
    const clave = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valido = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", clave, b64bytes(s64), new TextEncoder().encode(`${h64}.${p64}`));
    if (!valido) throw conEstado("Token inválido", 401);

    const permitidos = (env.ALLOWED_EMAILS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
    const correo = String(payload.email || "").toLowerCase();
    if (!payload.email_verified && env.REQUIRE_VERIFIED === "true") throw conEstado("Correo sin verificar", 403);
    // Entrar solo por el correo exige que esté verificado: si no, cualquiera que registre ese correo sin verificar entraría.
    // Sin verificar, igual entra si su uid está en Admins (eso no depende del correo).
    if (permitidos.includes(correo) && payload.email_verified === true) return { uid: payload.user_id, email: correo };
    // Mismo criterio que el panel /admin: el usuario debe tener su documento en la colección Admins.
    if (env.FIREBASE_SERVICE_ACCOUNT && await esAdmin(env, payload.user_id)) return { uid: payload.user_id, email: correo };
    throw conEstado(`Este usuario (${correo || payload.user_id}) no tiene acceso a la oficina: no está en la colección Admins`, 403);
}

const adminsCache = new Map();
async function esAdmin(env, uid) {
    const guardado = adminsCache.get(uid);
    if (guardado && guardado.vence > Date.now()) return guardado.ok;
    let doc;
    try {
        doc = await firestore(env).get(`Admins/${uid}`);
    } catch (err) {
        // No se guarda en caché: es un problema de configuración, no de permisos del usuario.
        throw conEstado("No se pudo revisar la colección Admins en Firestore: " + err.message, 500);
    }
    const ok = !!doc && doc.activo !== false;
    adminsCache.set(uid, { ok, vence: Date.now() + 5 * 60 * 1000 });
    return ok;
}

/** Compara dos secretos sin filtrar por el tiempo de respuesta cuántos caracteres coinciden. */
async function iguales(a, b) {
    const h = async (x) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(x))));
    const [x, y] = await Promise.all([h(a), h(b)]);
    let dif = 0;
    for (let i = 0; i < x.length; i++) dif |= x[i] ^ y[i];
    return dif === 0;
}

function b64bytes(s) {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const b64texto = (s) => new TextDecoder().decode(b64bytes(s));
function conEstado(msg, status) { const e = new Error(msg); e.status = status; return e; }
