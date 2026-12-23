/**
 * Cliente mínimo de Firestore (REST) para el worker, con una cuenta de servicio de Firebase.
 *
 * Secreto del worker: FIREBASE_SERVICE_ACCOUNT = el JSON completo de la clave de la cuenta de servicio
 * (Firebase → Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada).
 * Variables: FIREBASE_PROJECT_ID (jdttechnologics) y FIRESTORE_DB (default).
 */

const tokens = {};   // un token de acceso por permiso (scope), cacheado hasta que vence

/** Token de acceso de Google con la cuenta de servicio (Firestore, Cloud Messaging…). */
export async function tokenGoogle(env, scope) {
    const c = tokens[scope];
    if (c?.valor && Date.now() < c.vence - 60000) return c.valor;
    if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Falta el secreto FIREBASE_SERVICE_ACCOUNT en el worker");
    let cuenta;
    try { cuenta = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); }
    catch { throw new Error("el secreto FIREBASE_SERVICE_ACCOUNT no es un JSON válido (pega el archivo completo, de { a })"); }
    if (!cuenta.client_email || !cuenta.private_key) throw new Error("FIREBASE_SERVICE_ACCOUNT no trae client_email o private_key");
    const ahora = Math.floor(Date.now() / 1000);
    const jwt = await firmarJWT({ iss: cuenta.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat: ahora, exp: ahora + 3600 }, cuenta.private_key);
    const r = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=${encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer")}&assertion=${jwt}`
    });
    const d = await r.json();
    if (!r.ok) throw new Error("Google: no se pudo obtener el token (" + (d.error_description || d.error || r.status) + ")");
    tokens[scope] = { valor: d.access_token, vence: Date.now() + d.expires_in * 1000 };
    return d.access_token;
}

// Memoria del reloj: Oficina/config casi nunca cambia y se leía varias veces por minuto. Solo la usa el turno del cron
// (firestore(env, { memoConfig: ms })): las pantallas y los endpoints siempre leen lo último. Cualquier set en este
// mismo isolate la invalida; un cambio hecho desde la página se ve en el reloj en menos de `memoConfig` ms.
const memoCfg = { t: 0, valor: undefined };
export function firestore(env, { memoConfig = 0 } = {}) {
    const proyecto = env.FIREBASE_PROJECT_ID;
    const db = env.FIRESTORE_DB || "(default)";
    const raiz = `projects/${proyecto}/databases/${db}/documents`;
    const base = `https://firestore.googleapis.com/v1/${raiz}`;

    const token = () => tokenGoogle(env, "https://www.googleapis.com/auth/datastore");

    // Fallos pasajeros (429, 5xx, red caída un instante) se reintentan hasta 3 veces con pausa corta. Crear un documento con
    // id automático (POST) no se repite si la respuesta se perdió, para no duplicarlo; los demás pedidos son idempotentes.
    const TRANSITORIOS = new Set([408, 429, 500, 502, 503, 504]);
    const pausa = (ms) => new Promise(r => setTimeout(r, ms));
    async function pedir(url, { sinReintentoRed = false, ...opciones } = {}) {
        const metodo = opciones.method || "GET";
        const cuerpoExplicito = opciones.headers;
        let ultimo;
        for (let intento = 0; intento < 3; intento++) {
            if (intento) await pausa(intento === 1 ? 350 : 1100);
            const clave = await token();   // un error de configuración (falta el secreto) no se reintenta
            let r;
            try {
                r = await fetch(url, { ...opciones, headers: { Authorization: "Bearer " + clave, "Content-Type": "application/json", ...(cuerpoExplicito || {}) } });
            } catch (err) {
                ultimo = new Error(`Firestore sin conexión: ${err.message}`);
                if (sinReintentoRed) throw ultimo;
                continue;
            }
            if (r.status === 404 && metodo === "GET") return null;
            const d = await r.json().catch(() => ({}));
            if (r.ok) return d;
            ultimo = new Error(`Firestore ${r.status}: ${d.error?.message || "error"}`);
            if (!TRANSITORIOS.has(r.status)) throw ultimo;
        }
        throw ultimo;
    }

    return {
        /** Lee un documento: devuelve objeto JS o null. ruta: "Agentes/jefe" */
        async get(ruta) {
            const memo = memoConfig > 0 && ruta === "Oficina/config";
            if (memo && memoCfg.valor !== undefined && Date.now() - memoCfg.t < memoConfig) return memoCfg.valor ? structuredClone(memoCfg.valor) : null;
            const d = await pedir(`${base}/${ruta}`);
            const valor = d ? { id: d.name.split("/").pop(), ...desdeCampos(d.fields || {}) } : null;
            // Hora de la última escritura, para candados (setSiNoCambio). No enumerable: no se copia al guardar con {...doc}.
            if (valor && d.updateTime) Object.defineProperty(valor, "_actualizado", { value: d.updateTime, enumerable: false });
            if (memo) { memoCfg.t = Date.now(); memoCfg.valor = valor; }
            return valor;
        },
        /** Varios valores de un campo en UNA consulta (campo IN [...]); cuenta como una sola lectura si no hay nada. */
        async whereIn(coleccion, campo, valores, limite = 50, campos = null) {
            const d = await pedir(`${base}:runQuery`, {
                method: "POST",
                body: JSON.stringify({ structuredQuery: {
                    ...(campos?.length ? { select: { fields: campos.map(fieldPath => ({ fieldPath })) } } : {}),
                    from: [{ collectionId: coleccion }],
                    where: { fieldFilter: { field: { fieldPath: campo }, op: "IN", value: aValor(valores) } },
                    limit: limite
                } })
            });
            return (d || []).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...desdeCampos(x.document.fields || {}) }));
        },
        /** Lista una colección (hasta 300 docs). */
        async list(coleccion, { orden, limite = 300, campos = null } = {}) {
            // Esta base de Firestore no acepta orderBy en el listado simple («order by is not supported»):
            // con orden se usa runQuery, que sí lo admite (antes el error se tragaba y el chat no veía mensajes).
            if (orden) {
                const [campo, dir] = String(orden).trim().split(/\s+/);
                const partes = coleccion.split("/");
                const id = partes.pop(), padre = partes.join("/");
                const desc = /^desc/i.test(dir || "");
                const consulta = (conOrden) => pedir(`${base}${padre ? "/" + padre : ""}:runQuery`, {
                    method: "POST",
                    body: JSON.stringify({ structuredQuery: {
                        ...(campos?.length ? { select: { fields: [...new Set([...campos, campo])].map(fieldPath => ({ fieldPath })) } } : {}),
                        from: [{ collectionId: id }],
                        ...(conOrden ? { orderBy: [{ field: { fieldPath: campo }, direction: desc ? "DESCENDING" : "ASCENDING" }], limit: limite } : { limit: 500 })
                    } })
                });
                // Si la base tampoco ordena en runQuery, se traen hasta 500 y se ordenan aquí.
                const d = await consulta(true).catch(err => /\b400\b/.test(err.message) ? consulta(false).then(r => ({ sinOrden: r })) : Promise.reject(err));
                const filas = (d?.sinOrden || d || []).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...desdeCampos(x.document.fields || {}) }));
                if (!d?.sinOrden) return filas;
                const t = (v) => { const n = new Date(v).getTime(); return isNaN(n) ? (typeof v === "number" ? v : 0) : n; };
                return filas.sort((a, b) => (t(a[campo]) - t(b[campo])) * (desc ? -1 : 1)).slice(0, limite);
            }
            const q = new URLSearchParams({ pageSize: String(limite) });
            // Solo los campos pedidos: las propuestas traen progreso, trazas y guiones enteros, y leerlos completos
            // gasta el poco CPU del plan gratis del worker (los chats se cortaban sin responder).
            for (const c of campos || []) q.append("mask.fieldPaths", c);
            const d = await pedir(`${base}/${coleccion}?${q}`);
            return (d?.documents || []).map(x => ({ id: x.name.split("/").pop(), ...desdeCampos(x.fields || {}) }));
        },
        /** Documentos cuyo id va de «desde» en adelante (p. ej. los días de OficinaUso, que se llaman por su fecha). */
        async desdeId(coleccion, desde, limite = 300) {
            const d = await pedir(`${base}:runQuery`, {
                method: "POST",
                body: JSON.stringify({ structuredQuery: {
                    from: [{ collectionId: coleccion }],
                    where: { fieldFilter: { field: { fieldPath: "__name__" }, op: "GREATER_THAN_OR_EQUAL", value: { referenceValue: `${raiz}/${coleccion}/${desde}` } } },
                    limit: limite
                } })
            });
            return (d || []).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...desdeCampos(x.document.fields || {}) }));
        },
        /** Consulta simple: campo == valor. */
        async where(coleccion, campo, valor, limite = 50, campos = null) {
            const d = await pedir(`${base}:runQuery`, {
                method: "POST",
                body: JSON.stringify({ structuredQuery: {
                    ...(campos?.length ? { select: { fields: campos.map(fieldPath => ({ fieldPath })) } } : {}),
                    from: [{ collectionId: coleccion }],
                    where: { fieldFilter: { field: { fieldPath: campo }, op: "EQUAL", value: aValor(valor) } },
                    limit: limite
                } })
            });
            return (d || []).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...desdeCampos(x.document.fields || {}) }));
        },
        /** Crea un documento con id automático; devuelve el id. */
        async add(coleccion, datos) {
            const d = await pedir(`${base}/${coleccion}`, { method: "POST", sinReintentoRed: true, body: JSON.stringify({ fields: aCampos(datos) }) });
            return d.name.split("/").pop();
        },
        /** Actualiza solo los campos dados (merge). */
        async set(ruta, datos) {
            if (ruta === "Oficina/config") memoCfg.valor = undefined;
            const mask = Object.keys(datos).map(k => "updateMask.fieldPaths=" + encodeURIComponent("`" + k.replace(/`/g, "\\`") + "`")).join("&");
            await pedir(`${base}/${ruta}?${mask}`, { method: "PATCH", body: JSON.stringify({ fields: aCampos(datos) }) });
        },
        /** Borra un documento (si no existe, no pasa nada). */
        async borrar(ruta) {
            const r = await fetch(`${base}/${ruta}`, { method: "DELETE", headers: { Authorization: "Bearer " + await token() } });
            if (!r.ok && r.status !== 404) throw new Error(`Firestore ${r.status}: no se pudo borrar ${ruta}`);
        },
        /** Suma n a un campo numérico en el servidor (atómico: dos ejecuciones a la vez no se pisan). Crea el documento si no existe. */
        async incrementar(ruta, campo, n = 1) {
            return this.incrementarVarios(ruta, { [campo]: n });
        },
        /** Lo mismo con varios campos del documento en UNA sola petición (el worker tiene pocas por ejecución). */
        async incrementarVarios(ruta, sumas) {
            await pedir(`https://firestore.googleapis.com/v1/projects/${proyecto}/databases/${db}/documents:commit`, {
                method: "POST",
                body: JSON.stringify({ writes: [{ transform: { document: `${raiz}/${ruta}`,
                    fieldTransforms: Object.entries(sumas).map(([campo, n]) => ({ fieldPath: "`" + campo.replace(/`/g, "\\`") + "`", increment: { integerValue: String(n) } })) } }] })
            });
        },
        /** Toma un candado solo si el documento no cambió desde que se leyó (precondición updateTime). Devuelve false si otro se adelantó. */
        async setSiNoCambio(ruta, datos, actualizado) {
            if (!actualizado) { await this.set(ruta, datos); return true; }
            const mask = Object.keys(datos).map(k => "updateMask.fieldPaths=" + encodeURIComponent("`" + k.replace(/`/g, "\\`") + "`")).join("&");
            try {
                await pedir(`${base}/${ruta}?${mask}&currentDocument.updateTime=${encodeURIComponent(actualizado)}`, { method: "PATCH", body: JSON.stringify({ fields: aCampos(datos) }) });
                return true;
            } catch (err) {
                if (/Firestore (400|409|412)/.test(err.message) && /precondition|FAILED_PRECONDITION|does not match|update time/i.test(err.message)) return false;
                throw err;
            }
        },
        /** Varias actualizaciones en una sola petición: [{ ruta, datos }] */
        async lote(cambios) {
            if (!cambios.length) return;
            if (cambios.some(c => c.ruta === "Oficina/config")) memoCfg.valor = undefined;
            await pedir(`https://firestore.googleapis.com/v1/projects/${proyecto}/databases/${db}/documents:commit`, {
                method: "POST",
                body: JSON.stringify({ writes: cambios.map(({ ruta, datos }) => ({
                    update: { name: `${raiz}/${ruta}`, fields: aCampos(datos) },
                    updateMask: { fieldPaths: Object.keys(datos).map(k => "`" + k + "`") }
                })) })
            });
        }
    };
}

/* ---------- Conversión JS <-> valores de Firestore ---------- */
function aValor(v) {
    if (v === null || v === undefined) return { nullValue: null };
    if (v instanceof Date) return { timestampValue: v.toISOString() };
    if (Array.isArray(v)) return { arrayValue: { values: v.map(aValor) } };
    if (typeof v === "boolean") return { booleanValue: v };
    if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === "object") return { mapValue: { fields: aCampos(v) } };
    return { stringValue: String(v) };
}
function aCampos(obj) {
    const f = {};
    for (const [k, v] of Object.entries(obj)) if (v !== undefined) f[k] = aValor(v);
    return f;
}
function desdeValor(v) {
    if ("stringValue" in v) return v.stringValue;
    if ("integerValue" in v) return Number(v.integerValue);
    if ("doubleValue" in v) return v.doubleValue;
    if ("booleanValue" in v) return v.booleanValue;
    if ("timestampValue" in v) return v.timestampValue;
    if ("nullValue" in v) return null;
    if ("arrayValue" in v) return (v.arrayValue.values || []).map(desdeValor);
    if ("mapValue" in v) return desdeCampos(v.mapValue.fields || {});
    return null;
}
function desdeCampos(f) {
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, desdeValor(v)]));
}

/* ---------- JWT RS256 con WebCrypto ---------- */
async function firmarJWT(payload, pem) {
    const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const texto = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const datos = `${texto({ alg: "RS256", typ: "JWT" })}.${texto(payload)}`;
    const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), c => c.charCodeAt(0));
    const clave = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    const firma = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", clave, new TextEncoder().encode(datos));
    return `${datos}.${b64url(firma)}`;
}

export const _pruebas = { aCampos, desdeCampos, firmarJWT };
