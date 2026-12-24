/**
 * JDT TECHNOLOGICS — Construye el sitio estático que publica el worker "jdt".
 *
 * Cloudflare no ejecuta .NET, así que este script hace lo mismo que hacía la carpeta
 * "sitio/" a mano: arma cada página uniendo la vista Razor con su layout y copia wwwroot.
 * Corre en Cloudflare (Workers Builds) en cada push y también en tu PC:
 *
 *     cd cloudflare && node build.mjs        -> deja todo en cloudflare/publicado/
 *
 * El código del panel (js/admin.js y lo que importa) se une y minifica con esbuild en un solo archivo.
 * En wwwroot sigue separado y legible: ahí es donde se edita.
 *
 * Solo entiende lo que usan hoy las vistas: el bloque @{ Layout / ViewData["Title"] },
 * @RenderBody(), @RenderSectionAsync(...) y las rutas "~/". Si una vista empieza a usar
 * otra cosa de Razor (@Model, @if, @Html…), el build falla y dice en qué archivo y línea.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const PROYECTO = path.resolve(AQUI, "../JDTTechnologies");
const SALIDA = path.resolve(AQUI, "publicado");

// Páginas que genera el controlador (HomeController). Agrega aquí las nuevas.
const PAGINAS = [
    { vista: "Views/Home/Index.cshtml", salida: "index.html" },
    { vista: "Views/Home/Admin.cshtml", salida: "admin/index.html" }
];

// Encabezados que antes ponía HomeController en /admin
// X-Frame-Options / frame-ancestors: nadie puede meter el panel dentro de otra página (clickjacking sobre «Aprobar»).
const ENCABEZADOS = `/admin
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin
/admin/*
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-store
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: same-origin
`;

const leer = async (rel) => (await fs.readFile(path.join(PROYECTO, rel), "utf8")).replace(/^﻿/, "");

/** Separa el bloque @{ ... } inicial y devuelve { codigo, resto }. */
function bloqueInicial(texto) {
    const m = texto.match(/^\s*@\{/);
    if (!m) return { codigo: "", resto: texto };
    let nivel = 0, i = m[0].length - 1;
    for (; i < texto.length; i++) {
        if (texto[i] === "{") nivel++;
        else if (texto[i] === "}" && --nivel === 0) break;
    }
    return { codigo: texto.slice(m[0].length, i), resto: texto.slice(i + 1).replace(/^\r?\n/, "") };
}

function leerCodigo(codigo) {
    return {
        layout: codigo.match(/Layout\s*=\s*"([^"]+)"/)?.[1],
        titulo: codigo.match(/ViewData\["Title"\]\s*=\s*"([^"]*)"/)?.[1]
    };
}

function rutaLayout(nombre) {
    if (!nombre) return null;
    if (nombre.startsWith("~/")) return nombre.slice(2);
    return `Views/Shared/${nombre.replace(/\.cshtml$/, "")}.cshtml`;
}

function revisar(html, archivo) {
    const raro = /@(Model|model|Html|Url|if|foreach|for\b|while|switch|using|section|inject|ViewBag|ViewData|await|Render|\{|\()/g;
    let m;
    while ((m = raro.exec(html))) {
        const linea = html.slice(0, m.index).split("\n").length;
        throw new Error(`${archivo}: Razor no soportado por build.mjs cerca de la línea ${linea}: "${html.slice(m.index, m.index + 40).split("\n")[0]}"`);
    }
}

async function renderizar({ vista }) {
    const inicio = await leer("Views/_ViewStart.cshtml").catch(() => "");
    const porDefecto = leerCodigo(bloqueInicial(inicio).codigo).layout;
    const { codigo, resto: cuerpo } = bloqueInicial(await leer(vista));
    const { layout, titulo } = leerCodigo(codigo);
    const archivoLayout = rutaLayout(layout ?? porDefecto);

    let html = cuerpo;
    if (archivoLayout) {
        const plantilla = bloqueInicial(await leer(archivoLayout)).resto;
        if (!plantilla.includes("@RenderBody()")) throw new Error(`${archivoLayout}: no tiene @RenderBody()`);
        html = plantilla
            .replace(/@await\s+RenderSectionAsync\([^)]*\)/g, "")
            .replace(/@RenderSection\([^)]*\)/g, "")
            .replace(/@ViewData\["Title"\]/g, titulo ?? "")
            .split("@RenderBody()").join(cuerpo);
    }
    html = html.replace(/(\s(?:href|src|action|content|data-src|poster)=["'])~\//g, "$1/");
    revisar(html.replace(/@@/g, ""), vista);
    return html.replace(/@@/g, "@");
}

async function copiar(origen, destino) {
    await fs.mkdir(destino, { recursive: true });
    for (const e of await fs.readdir(origen, { withFileTypes: true })) {
        const o = path.join(origen, e.name), d = path.join(destino, e.name);
        if (e.isDirectory()) await copiar(o, d);
        else await fs.copyFile(o, d);
    }
}

await fs.rm(SALIDA, { recursive: true, force: true });
await copiar(path.join(PROYECTO, "wwwroot"), SALIDA);
for (const p of PAGINAS) {
    const html = await renderizar(p);
    const destino = path.join(SALIDA, p.salida);
    await fs.mkdir(path.dirname(destino), { recursive: true });
    await fs.writeFile(destino, html, "utf8");
    console.log(`✓ ${p.vista} -> publicado/${p.salida} (${(html.length / 1024).toFixed(0)} KB)`);
}
/** Une el panel en un archivo. Si esbuild no está instalado (p. ej. las pruebas SEO), queda en archivos sueltos y funciona igual. */
async function unirPanel() {
    let esbuild;
    try { esbuild = await import("esbuild"); }
    catch { console.warn("! esbuild no está instalado: js/admin.js queda sin unir (más lento, pero funciona)."); return; }
    const salida = path.join(SALIDA, "js/admin.js");
    await esbuild.build({
        entryPoints: [path.join(PROYECTO, "wwwroot/js/admin.js")], outfile: salida, allowOverwrite: true,
        bundle: true, minify: true, format: "esm", target: "es2022", charset: "utf8", sourcemap: true,
        external: ["https://*"], logLevel: "warning"
    });
    console.log(`✓ Panel unido en js/admin.js (${((await fs.stat(salida)).size / 1024).toFixed(0)} KB)`);
}
await unirPanel();
await fs.writeFile(path.join(SALIDA, "_headers"), ENCABEZADOS, "utf8");
console.log("✓ wwwroot copiado y _headers escrito. Listo para `npx wrangler deploy`.");
