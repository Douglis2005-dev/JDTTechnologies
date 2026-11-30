/**
 * JDT TECHNOLOGICS — Worker "jdt": publica la página y atiende la API de la oficina.
 *
 *   /api/oficina/*  -> enrutador de modelos (oficina.js), con las claves como secretos del worker
 *   todo lo demás   -> los archivos estáticos del sitio (binding ASSETS), igual que hoy
 *   cron            -> la oficina produce propuestas de Reel + banner (produccion.js)
 *   cron cada minuto -> avanza una etapa de la producción, atiende "Producir ahora" y vigila lo colgado
 */
import { manejarOficina } from "./oficina.js";
import { producir, atender } from "./produccion.js";

const PREFIJO_OFICINA = "/api/oficina";
const CRON_VIGILANTE = "* * * * *";

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === PREFIJO_OFICINA || url.pathname.startsWith(PREFIJO_OFICINA + "/")) {
            return manejarOficina(request, env, PREFIJO_OFICINA);
        }
        return env.ASSETS.fetch(request);
    },

    // Cron (wrangler.toml [triggers]): el equipo produce una propuesta si hay cupo en la bandeja.
    async scheduled(evento, env, ctx) {
        // "* * * * *": una etapa por turno + solicitudes de "Producir ahora" + vigilante. El resto: abre la producción programada.
        const tarea = evento.cron === CRON_VIGILANTE
            ? atender(env).then(r => console.log("[oficina] turno:", JSON.stringify(r)))
            : producir(env, { motivo: "cron " + evento.cron }).then(r => console.log("[oficina] producción:", JSON.stringify(r)));
        ctx.waitUntil(tarea.catch(e => console.error("[oficina] cron falló:", e.message)));
    }
};
