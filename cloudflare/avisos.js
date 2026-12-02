/**
 * JDT TECHNOLOGICS — Notificaciones push de la oficina (Firebase Cloud Messaging, API HTTP v1).
 *
 * Cada dispositivo que activa «Avisos» en la oficina guarda su token en Firestore Oficina/avisos
 * ({ tokens: { <clave>: { token, dispositivo, email, en } } }). Cuando termina una gestión, el worker
 * manda la notificación a todos esos tokens con la misma cuenta de servicio de Firebase.
 * Si la página está abierta y visible, el navegador no la muestra (ya ves el cambio en vivo).
 * Un token que Google da por vencido se borra solo.
 *
 * Nunca rompe el flujo que la llama: si algo falla, lo registra y sigue.
 */
import { firestore, tokenGoogle } from "./firestore.js";

const SITIO = "https://jdt.technologicsjdt.workers.dev";
const ENLACE = "/admin/#oficina";
const recortar = (t, n) => { t = String(t || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

/** { titulo, cuerpo, etiqueta? } — etiqueta agrupa avisos del mismo tema (el nuevo reemplaza al anterior). */
export async function avisar(env, { titulo, cuerpo = "", etiqueta = "" }, fs = firestore(env)) {
    try {
        const d = (await fs.get("Oficina/avisos")) || {};
        const lista = Object.entries(d.tokens || {}).filter(([, v]) => v?.token);
        if (!lista.length) return { enviados: 0 };
        const acceso = await tokenGoogle(env, "https://www.googleapis.com/auth/firebase.messaging");
        const url = `https://fcm.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/messages:send`;
        const vencidos = [];
        let enviados = 0, error = "";
        await Promise.all(lista.slice(0, 10).map(async ([clave, v]) => {
            const r = await fetch(url, {
                method: "POST",
                headers: { Authorization: "Bearer " + acceso, "Content-Type": "application/json" },
                body: JSON.stringify({ message: {
                    token: v.token,
                    webpush: {
                        notification: { title: recortar(titulo, 80), body: recortar(cuerpo, 180), icon: SITIO + "/images/icono-192.png", badge: SITIO + "/images/icono-192.png", ...(etiqueta ? { tag: etiqueta } : {}) },
                        fcm_options: { link: SITIO + ENLACE }
                    }
                } })
            }).catch(err => ({ ok: false, status: 0, json: async () => ({ error: { message: err.message } }) }));
            if (r.ok) { enviados++; return; }
            const e = await r.json().catch(() => ({}));
            const estado = e.error?.details?.find?.(x => x.errorCode)?.errorCode || e.error?.status || "";
            if (r.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(estado)) vencidos.push(clave);
            else error = `${r.status} ${e.error?.message || ""}`.trim();
        }));
        if (vencidos.length) {
            const tokens = { ...(d.tokens || {}) };
            vencidos.forEach(k => delete tokens[k]);
            await fs.set("Oficina/avisos", { tokens }).catch(() => {});
        }
        if (error) console.warn("[avisos]", error);
        return { enviados, vencidos: vencidos.length, error };
    } catch (err) {
        console.warn("[avisos] no se pudo avisar:", err.message);
        return { enviados: 0, error: err.message };
    }
}
