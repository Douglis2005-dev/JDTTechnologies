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
 *   GET  /uso    -> { fecha, uso: { "proveedor:modelo": n } }   (requiere KV "USO")
 *   POST /avisos/prueba -> manda una notificación push de prueba (avisos.js)
 *   POST /pedidos, /pedidos/:id/seguir -> chats, grupos y tareas de equipo procesados aquí (conversaciones.js)
 *   POST /chat   -> { texto, modelo, intentos }
 *        body: { modelos: [{ id: "groq:llama-3.3-70b-versatile", limiteDia: 500 }], sistema, mensajes: [{ role, content }], json }
 */

import { validado, aprobar, rechazar, renderListo, previaLista, solicitarProduccion, reintentarPropuesta } from "./produccion.js";
import { pedirCambio, aprobarCambio, rechazarCambio, reintentarCambio, borrarCambio, pedirMuestra, cambioProbado, cambioAplicado } from "./desarrollo.js";
import { firestore } from "./firestore.js";
import { crearPedido, avanzarPedido } from "./conversaciones.js";
import { avisar } from "./avisos.js";

const PROVEEDORES = {
    openrouter: { clave: "OPENROUTER_API_KEY", tipo: "openai", url: "https://openrouter.ai/api/v1/chat/completions" },
    groq: { clave: "GROQ_API_KEY", tipo: "openai", url: "https://api.groq.com/openai/v1/chat/completions" },
    openai: { clave: "OPENAI_API_KEY", tipo: "openai", url: "https://api.openai.com/v1/chat/completions" },
    gemini: { clave: "GEMINI_API_KEY", tipo: "gemini" },
    anthropic: { clave: "ANTHROPIC_API_KEY", tipo: "anthropic" }
};
const TIMEOUT_MS = 90000;          // los modelos grandes gratis (Nemotron 3 Ultra) pueden tardar
const PAUSA_REINTENTO_MS = 6000;
const LIMITE_CHAT_MS = 75000;      // el chat del admin nunca espera más que esto
const ES_TEMPORAL = /HTTP (429|500|502|503|504)|tiempo de espera|high demand|overloaded|rate-limited/i;
const MAX_MENSAJES = 20;
const MAX_CARACTERES = 24000;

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
                if (!env.OFICINA_SECRETO || request.headers.get("X-Oficina-Secreto") !== env.OFICINA_SECRETO) throw conEstado("Secreto inválido", 401);
                return responder(await avisos[ruta](env, await request.json()));
            }

            const usuario = await verificarFirebase(request, env);

            if (ruta === "/producir" && request.method === "POST") {
                // No se produce aquí: el navegador no espera. El turno de cada 5 min la atiende (worker.js).
                return responder(await solicitarProduccion(env, usuario.email));
            }
            const accion = ruta.match(/^\/propuestas\/([A-Za-z0-9_-]+)\/(aprobar|rechazar|reintentar)$/);
            if (accion && request.method === "POST") {
                const [, id, que] = accion;
                if (que === "aprobar") return responder(await aprobar(env, id, usuario.email));
                if (que === "reintentar") return responder(await reintentarPropuesta(env, id, usuario.email));
                const body = await request.json().catch(() => ({}));
                return responder(await rechazar(env, id, String(body.motivo || ""), usuario.email));
            }

            // Cambios de código: jdt-contenido (desarrollador) o la página (SEO, destino "web"); pedir, aprobar, rechazar…
            if (ruta === "/cambios" && request.method === "POST") {
                const body = await request.json().catch(() => ({}));
                if (body.tipo === "muestra") return responder(await pedirMuestra(env, { pedido: body.pedido, voz: body.voz, propuestaId: body.propuestaId, quien: usuario.email }));
                return responder(await pedirCambio(env, { pedido: body.pedido, origen: body.origen === "chat" ? "chat" : "manual", contexto: body.contexto, quien: usuario.email, destino: body.destino === "web" ? "web" : "contenido" }));
            }
            const cambio = ruta.match(/^\/cambios\/([A-Za-z0-9_-]+)\/(aprobar|rechazar|reintentar|borrar)$/);
            if (cambio && request.method === "POST") {
                const [, id, que] = cambio;
                if (que === "aprobar") return responder(await aprobarCambio(env, id, usuario.email));
                if (que === "reintentar") return responder(await reintentarCambio(env, id, usuario.email));
                if (que === "borrar") return responder(await borrarCambio(env, id));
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
            if (ruta === "/uso" && request.method === "GET") {
                return responder({ fecha: hoy(), uso: await leerUso(env) });
            }
            // Chats, grupos y tareas de equipo: se procesan aquí aunque cierres la página (el cron termina lo que falte).
            const avanzar = async (id) => {
                const trabajo = avanzarPedido(env, id);
                ctx?.waitUntil?.(trabajo.catch(() => {}));   // si se corta la conexión, sigue unos segundos más
                return trabajo;
            };
            if (ruta === "/pedidos" && request.method === "POST") {
                const creado = await crearPedido(env, await request.json(), usuario.email);
                return responder({ ...creado, ...(creado.reusado ? {} : await avanzar(creado.id)) });
            }
            const pedido = ruta.match(/^\/pedidos\/([A-Za-z0-9_-]+)\/seguir$/);
            if (pedido && request.method === "POST") return responder(await avanzar(pedido[1]));
            if (ruta === "/chat" && request.method === "POST") {
                const body = await request.json();
                return responder(await chat({ ...body, maxCaracteres: undefined, limiteMs: LIMITE_CHAT_MS }, env));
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
    const modelos = (body.modelos || []).filter(m => m && typeof m.id === "string" && m.id.includes(":")).slice(0, 8);
    if (!modelos.length) throw conEstado("No se indicó ningún modelo", 400);
    let mensajes = (body.mensajes || [])
        .filter(m => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .slice(-MAX_MENSAJES)
        .map(m => ({ role: m.role, content: m.content.slice(0, Math.min(body.maxCaracteres || MAX_CARACTERES, 250000)) }));   // el desarrollador manda scripts enteros
    if (!mensajes.length || mensajes[mensajes.length - 1].role !== "user") throw conEstado("El último mensaje debe ser del usuario", 400);
    const sistema = String(body.sistema || "").slice(0, 12000) + (body.json ? "\n\nResponde únicamente con JSON válido, sin texto adicional." : "");

    const intentos = [];
    const temporales = [];
    // Tope total opcional (chat del admin): así el navegador siempre recibe respuesta antes de cortar.
    const fin = body.limiteMs ? Date.now() + body.limiteMs : Infinity;
    const queda = () => fin - Date.now();
    const espera = () => Math.max(5000, Math.min(TIMEOUT_MS, queda() - 1500));
    for (const { id, limiteDia } of modelos) {
        if (queda() < 8000) { intentos.push({ modelo: id, error: "sin tiempo para probarlo" }); continue; }
        const [proveedor, ...resto] = id.split(":");
        const modelo = resto.join(":");
        const cfg = PROVEEDORES[proveedor];
        if (!cfg) { intentos.push({ modelo: id, error: "proveedor desconocido" }); continue; }
        if (!env[cfg.clave]) { intentos.push({ modelo: id, error: "sin clave configurada" }); continue; }
        if (limiteDia > 0 && (await usoDe(env, id)) >= limiteDia) { intentos.push({ modelo: id, error: "límite diario alcanzado" }); continue; }
        try {
            const texto = await llamar(cfg, env[cfg.clave], modelo, sistema, mensajes, !!body.json, espera());
            await sumarUso(env, id);
            return { texto, modelo: id, intentos };
        } catch (err) {
            intentos.push({ modelo: id, error: err.message });
            if (ES_TEMPORAL.test(err.message)) temporales.push({ cfg, id, modelo });
        }
    }
    // Saturación pasajera (503, 429 «upstream», tiempo agotado): una segunda vuelta tras una pausa corta.
    if (temporales.length && queda() > PAUSA_REINTENTO_MS + 15000) {
        await new Promise(r => setTimeout(r, PAUSA_REINTENTO_MS));
        for (const { cfg, id, modelo } of temporales) {
            if (queda() < 10000) break;
            try {
                const texto = await llamar(cfg, env[cfg.clave], modelo, sistema, mensajes, !!body.json, espera());
                await sumarUso(env, id);
                return { texto, modelo: id, intentos };
            } catch (err) {
                intentos.push({ modelo: id + " (2.º intento)", error: err.message });
            }
        }
    }
    const sinTiempo = fin !== Infinity && queda() < 10000;
    const e = conEstado((sinTiempo ? `Los modelos están saturados o lentos ahora mismo (se agotaron los ${Math.round(body.limiteMs / 1000)} s). Intenta en un momento. Detalle: ` : "Ningún modelo respondió. ")
        + intentos.map(i => `${i.modelo}: ${i.error}`).join(" · "), sinTiempo ? 504 : 502);
    e.intentos = intentos;
    throw e;
}

async function llamar(cfg, clave, modelo, sistema, mensajes, json, timeout = TIMEOUT_MS) {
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
            ...(razonador ? { reasoning_effort: "low", max_completion_tokens: 8192 } : {})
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
            contents: mensajes.map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
            ...(json ? { generationConfig: { responseMimeType: "application/json" } } : {})
        });
        return texto(data?.candidates?.[0]?.content?.parts?.map(p => p.text).join(""));
    }
    if (cfg.tipo === "anthropic") {
        const data = await pedir(timeout, "https://api.anthropic.com/v1/messages", {
            "x-api-key": clave, "anthropic-version": "2023-06-01"
        }, { model: modelo, max_tokens: 2048, ...(sistema ? { system: sistema } : {}), messages: mensajes });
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
            const detalle = (await r.text()).slice(0, 160).replace(/\s+/g, " ");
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

/* ---------- Uso diario (KV opcional "USO") ---------- */
const hoy = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10); // día de Bogotá
async function usoDe(env, id) {
    if (!env.USO) return 0;
    return parseInt(await env.USO.get(`uso:${hoy()}:${id}`), 10) || 0;
}
async function sumarUso(env, id) {
    if (!env.USO) return;
    const k = `uso:${hoy()}:${id}`;
    await env.USO.put(k, String((parseInt(await env.USO.get(k), 10) || 0) + 1), { expirationTtl: 3 * 86400 });
}
async function leerUso(env) {
    if (!env.USO) return {};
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
        const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
        const maxAge = parseInt((r.headers.get("Cache-Control") || "").match(/max-age=(\d+)/)?.[1] || "3600", 10);
        jwksCache = { claves: (await r.json()).keys, vence: Date.now() + maxAge * 1000 };
    }
    const jwk = jwksCache.claves.find(k => k.kid === header.kid);
    if (!jwk) throw conEstado("Token inválido", 401);
    const clave = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valido = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", clave, b64bytes(s64), new TextEncoder().encode(`${h64}.${p64}`));
    if (!valido) throw conEstado("Token inválido", 401);

    const permitidos = (env.ALLOWED_EMAILS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
    const correo = String(payload.email || "").toLowerCase();
    if (!payload.email_verified && env.REQUIRE_VERIFIED === "true") throw conEstado("Correo sin verificar", 403);
    if (permitidos.includes(correo)) return { uid: payload.user_id, email: correo };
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

function b64bytes(s) {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const b64texto = (s) => new TextDecoder().decode(b64bytes(s));
function conEstado(msg, status) { const e = new Error(msg); e.status = status; return e; }
