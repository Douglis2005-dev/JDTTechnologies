/**
 * JDT TECHNOLOGICS — Prueba de una rama oficina/seo-<id> (la corre .github/workflows/oficina-seo.yml).
 *
 *   node probar-seo.mjs [base]        (desde la raíz del repo; base = origin/main)
 *
 * 1) Solo cambió lo que el área de IT puede tocar (seo-reglas.mjs) y sin meter scripts, formularios ni Razor.
 * 2) La página se arma igual que en Cloudflare (cloudflare/build.mjs).
 * 3) Cada página pública cumple lo básico de SEO; el sitemap y robots.txt son válidos.
 * Escribe anotaciones ::error:: / ::warning:: (el worker las lee) y sale con 1 si hay errores.
 */
import { execFileSync } from "node:child_process";
import { promises as fs, existsSync } from "node:fs";
import path from "node:path";
import { archivoSeoPermitido, revisarLineasSeo, diferencias, auditarHtml, auditarSitemap } from "./seo-reglas.mjs";

const base = process.argv[2] || "origin/main";
const RAIZ = process.cwd();
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 50 * 1024 * 1024 });
const errores = [], avisos = [];

// 1) Archivos cambiados frente a main
const cambios = git("diff", "--name-status", "--no-renames", `${base}...HEAD`).split("\n").filter(Boolean).map(l => l.split("\t"));
if (!cambios.length) errores.push("La rama no cambia nada frente a main.");
for (const [estado, ruta] of cambios) {
    if (!archivoSeoPermitido(ruta)) { errores.push(`${ruta}: el área de IT solo puede tocar archivos de SEO.`); continue; }
    if (estado === "D") { errores.push(`${ruta}: no se pueden borrar páginas.`); continue; }
    let antes = "";
    try { antes = git("show", `${base}:${ruta}`); } catch { /* archivo nuevo */ }
    const despues = await fs.readFile(path.join(RAIZ, ruta), "utf8");
    const { agregadas, quitadas } = diferencias(antes, despues);
    errores.push(...revisarLineasSeo(ruta, agregadas, quitadas));
}

// 2) Armar la página como Cloudflare
const CF = path.join(RAIZ, "cloudflare");
try {
    console.log(execFileSync("node", ["build.mjs"], { cwd: CF, encoding: "utf8" }));
} catch (err) {
    errores.push("La página no se pudo armar (build.mjs): " + String(err.stderr || err.message).split("\n").filter(Boolean).slice(-3).join(" "));
}

// 3) Auditoría de lo publicado
const PUB = path.join(CF, "publicado");
if (existsSync(path.join(PUB, "index.html"))) {
    const paginas = ["index.html"];
    for (const e of await fs.readdir(PUB, { withFileTypes: true })) {
        if (e.isDirectory() && e.name !== "admin" && existsSync(path.join(PUB, e.name, "index.html"))) paginas.push(`${e.name}/index.html`);
    }
    const vistos = new Map();
    for (const p of paginas) {
        const url = "/" + p.replace(/index\.html$/, "");
        const r = auditarHtml(await fs.readFile(path.join(PUB, p), "utf8"), url);
        errores.push(...r.errores); avisos.push(...r.avisos);
        // Títulos o descripciones repetidos entre páginas compiten entre sí en Google
        for (const [que, valor] of [["title", r.titulo], ["description", r.descripcion]]) {
            if (!valor) continue;
            const k = que + "|" + valor.toLowerCase();
            if (vistos.has(k)) avisos.push(`${url}: tiene el mismo ${que} que ${vistos.get(k)}.`); else vistos.set(k, url);
        }
    }
    const sm = auditarSitemap(await fs.readFile(path.join(PUB, "sitemap.xml"), "utf8").catch(() => ""));
    errores.push(...sm.errores);
    for (const p of paginas.filter(x => x !== "index.html")) {
        const url = "/" + p.replace(/index\.html$/, "");
        if (!sm.locs.some(l => l.endsWith(url))) avisos.push(`sitemap.xml: falta ${url}.`);
    }
    const robots = await fs.readFile(path.join(PUB, "robots.txt"), "utf8").catch(() => "");
    if (!/^Sitemap:\s*https:\/\//mi.test(robots)) errores.push("robots.txt: falta la línea Sitemap: https://…");
    if (/^Disallow:\s*\/\s*$/mi.test(robots)) errores.push("robots.txt: bloquea todo el sitio (Disallow: /).");
    console.log(`Páginas revisadas: ${paginas.length}`);
}

const limpio = (t) => String(t).replace(/[\r\n]+/g, " ").replace(/::/g, ":");
for (const e of errores) console.log(`::error::${limpio(e)}`);
for (const a of avisos) console.log(`::warning::${limpio(a)}`);
const resumen = [`## Prueba SEO`, `Archivos: ${cambios.map(c => c[1]).join(", ") || "ninguno"}`, "",
    errores.length ? `### ❌ Errores (${errores.length})\n${errores.map(e => "- " + e).join("\n")}` : "### ✅ Sin errores",
    avisos.length ? `\n### Avisos (${avisos.length})\n${avisos.map(a => "- " + a).join("\n")}` : ""].join("\n");
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, resumen + "\n");
console.log(resumen);
process.exit(errores.length ? 1 : 0);

