/**
 * JDT TECHNOLOGICS — Avisos (notificaciones push) de la oficina.
 *
 * El botón «🔔 Avisos» pide permiso, registra /firebase-messaging-sw.js y guarda el token de
 * este dispositivo en Firestore Oficina/avisos.tokens. El worker (cloudflare/avisos.js) manda
 * el aviso cuando termina una gestión, aunque la página esté cerrada.
 *
 * iPhone/iPad: solo funciona desde iOS 16.4 y con el panel agregado a la pantalla de inicio
 * (Compartir → Agregar a inicio), abriéndolo desde ese ícono.
 */
import { getApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getMessaging, getToken, isSupported } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js";
import { doc, setDoc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { api } from "./admin-oficina-bandeja.js";

const CLAVE_LOCAL = "jdt-avisos-clave";
const esIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const instalada = () => window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
const nombreDispositivo = () => esIOS() ? "iPhone/iPad" : /Android/.test(navigator.userAgent) ? "Android" : "Computador";

function claveLocal() {
    try {
        let k = localStorage.getItem(CLAVE_LOCAL);
        if (!k) { k = "d" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36); localStorage.setItem(CLAVE_LOCAL, k); }
        return k;
    } catch { return "d" + Date.now().toString(36); }
}

export function iniciarAvisos(ctx) {
    const btn = ctx.$("oficinaAvisosBtn");
    if (!btn) return;
    const pintar = (texto, activo) => { btn.textContent = texto; btn.classList.toggle("of-avisos-on", !!activo); };

    const revisar = async () => {
        if (esIOS() && !instalada()) return pintar("🔔 Avisos", false);
        if (!("Notification" in window) || !(await isSupported().catch(() => false))) { btn.hidden = true; return; }
        const k = claveLocal();
        const d = (await getDoc(doc(ctx.db, "Oficina", "avisos")).catch(() => null))?.data();
        pintar(Notification.permission === "granted" && d?.tokens?.[k] ? "🔔 Avisos activos" : "🔔 Avisos", Notification.permission === "granted" && d?.tokens?.[k]);
    };

    btn.addEventListener("click", async () => {
        if (esIOS() && !instalada()) {
            return ctx.setMsg(ctx.$("oficinaMsg"), "En iPhone los avisos solo funcionan con el panel en la pantalla de inicio: toca Compartir → «Agregar a inicio», ábrelo desde ese ícono y vuelve a tocar 🔔 Avisos (necesita iOS 16.4 o más).", "");
        }
        if (btn.classList.contains("of-avisos-on")) return probar(ctx);
        btn.disabled = true;
        try {
            if (!(await isSupported().catch(() => false))) throw new Error("este navegador no admite notificaciones push");
            const permiso = await Notification.requestPermission();
            if (permiso !== "granted") throw new Error(permiso === "denied" ? "bloqueaste las notificaciones; actívalas en los ajustes del navegador para este sitio" : "no diste permiso");
            const reg = await navigator.serviceWorker.register("/firebase-messaging-sw.js");
            await navigator.serviceWorker.ready;
            const token = await getToken(getMessaging(getApp()), { serviceWorkerRegistration: reg });
            if (!token) throw new Error("Firebase no entregó el token del dispositivo");
            await setDoc(doc(ctx.db, "Oficina", "avisos"), {
                tokens: { [claveLocal()]: { token, dispositivo: nombreDispositivo(), email: ctx.currentUser?.email || "", en: new Date() } }
            }, { merge: true });
            pintar("🔔 Avisos activos", true);
            await probar(ctx);
        } catch (err) {
            ctx.setMsg(ctx.$("oficinaMsg"), "No pude activar los avisos: " + err.message, "error");
        } finally { btn.disabled = false; }
    });

    revisar();
}

async function probar(ctx) {
    try {
        const r = await api(ctx, "/avisos/prueba", {});
        ctx.setMsg(ctx.$("oficinaMsg"), r.enviados
            ? `Avisos activos. Mandé una prueba a ${r.enviados} dispositivo${r.enviados === 1 ? "" : "s"} (si la página está a la vista, puede que no aparezca).`
            : "Avisos guardados, pero la prueba no salió" + (r.error ? ": " + r.error : "."), r.enviados ? "success" : "error");
    } catch (err) {
        ctx.setMsg(ctx.$("oficinaMsg"), "Avisos guardados; la prueba falló: " + err.message, "error");
    }
}
