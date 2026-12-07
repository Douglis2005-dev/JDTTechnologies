/**
 * Repositorios a los que el dueño le da acceso a los agentes desde la página (Oficina/config.repositorios).
 * Es código puro (sin red) para poder probarlo: valida lo que escribe el dueño y decide qué archivos se pueden tocar.
 *
 * Cada repositorio: { id, repo: "dueño/nombre", rama: "main", agentes: ["id", …], rutas: ["src/", "README.md"],
 *                     instrucciones: "…", activo: true }
 * Los agentes NUNCA escriben en la rama principal: trabajan en una rama aparte y el dueño aprueba el merge.
 */
export const REPO_VALIDO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const RAMA_VALIDA = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,100}$/;

/** Lo que ningún agente puede tocar, aunque el dueño lo permita: secretos, flujos de GitHub, binarios y dependencias. */
const BLOQUEADO = [
    /^\.github\//i, /^\.git\//i, /(^|\/)node_modules\//i, /(^|\/)(bin|obj|dist|build|\.next|\.venv|venv|__pycache__)\//i,
    /(^|\/)\.env(\.|$)/i, /(^|\/)(secrets?|credentials?)(\.|\/|$)/i, /\.(pem|key|p12|pfx|jks|keystore|crt|cer)$/i, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/i,
    /(^|\/)(appsettings\.(production|prod)\.json|service-?account.*\.json|firebase-adminsdk.*\.json)$/i,
    /\.(png|jpe?g|gif|webp|ico|bmp|svg|mp3|mp4|wav|mov|avi|zip|gz|tar|7z|rar|pdf|docx?|xlsx?|pptx?|exe|dll|so|dylib|woff2?|ttf|otf|eot|jar|class|apk|ipa|db|sqlite)$/i,
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i
];

export function rutaSegura(ruta) {
    const r = String(ruta || "");
    return !!r && r.length <= 300 && !r.startsWith("/") && !r.includes("\\") && !r.split("/").some(p => p === ".." || p === "." || p === "") && !/[\u0000-\u001f]/.test(r);
}
export const bloqueada = (ruta) => BLOQUEADO.some(re => re.test(ruta));

/** Limpia lo que llega de la página: nunca se confía en el formato. */
export function normalizarRepos(config) {
    const lista = Array.isArray(config?.repositorios) ? config.repositorios : [];
    const vistos = new Set(), salida = [];
    for (const x of lista.slice(0, 20)) {
        const repo = String(x?.repo || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
        if (!REPO_VALIDO.test(repo)) continue;
        const id = String(x.id || repo.split("/")[1]).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "repo";
        if (vistos.has(id)) continue;
        vistos.add(id);
        const rama = RAMA_VALIDA.test(String(x.rama || "").trim()) ? String(x.rama).trim() : "main";
        const rutas = [...new Set((Array.isArray(x.rutas) ? x.rutas : String(x.rutas || "").split(/\r?\n/)).map(r => String(r).trim().replace(/^\.?\//, "")).filter(r => r && rutaSegura(r.replace(/\/$/, ""))))].slice(0, 50);
        const agentes = [...new Set((Array.isArray(x.agentes) ? x.agentes : []).map(String).filter(Boolean))].slice(0, 30);
        salida.push({ id, repo, rama, rutas, agentes, instrucciones: String(x.instrucciones || "").trim().slice(0, 2000), activo: x.activo !== false });
    }
    return salida;
}

export const repoPorId = (config, id) => normalizarRepos(config).find(r => r.id === id) || null;
/** Repositorios activos a los que este agente tiene acceso. */
export const reposDelAgente = (config, agenteId) => normalizarRepos(config).filter(r => r.activo && r.agentes.includes(agenteId));

/** ¿Este archivo se puede leer y tocar en ese repositorio? (rutas vacías = todo lo no bloqueado) */
export function rutaPermitida(cfg, ruta) {
    if (!rutaSegura(ruta) || bloqueada(ruta)) return false;
    if (!cfg?.rutas?.length) return true;
    return cfg.rutas.some(p => p.endsWith("/") ? ruta.startsWith(p) : ruta === p || ruta.startsWith(p + "/"));
}
