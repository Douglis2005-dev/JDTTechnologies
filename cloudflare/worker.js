/**
 * JDT TECHNOLOGICS — Worker "jdt": publica la página y atiende la API de la oficina.
 *
 *   /api/oficina/*  -> enrutador de modelos (oficina.js), con las claves como secretos del worker
 *   todo lo demás   -> los archivos estáticos del sitio (binding ASSETS), igual que hoy
 *   cron cada minuto -> la oficina produce propuestas de Reel + banner por etapas según el horario
 *                       de Oficina/config.produccion, atiende "Producir ahora" y vigila lo colgado (produccion.js)
 */
import { manejarOficina } from "./oficina.js";
import { atender } from "./produccion.js";

const PREFIJO_OFICINA = "/api/oficina";

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === PREFIJO_OFICINA || url.pathname.startsWith(PREFIJO_OFICINA + "/")) {
            return manejarOficina(request, env, PREFIJO_OFICINA, ctx);
        }
        return env.ASSETS.fetch(request);
    },

    // Cron (wrangler.toml [triggers]): el equipo produce una propuesta si hay cupo en la bandeja.
    async scheduled(evento, env, ctx) {
        // Un solo cron, cada minuto: avanza una etapa, atiende "Producir ahora", arranca al equipo cuando
        // el horario (Oficina/config.produccion, editable en la oficina) lo indica y vigila lo colgado.
        ctx.waitUntil(atender(env)
            .then(r => console.log("[oficina] turno:", JSON.stringify(r)))
            .catch(e => console.error("[oficina] cron falló:", e.message)));
    }

};
