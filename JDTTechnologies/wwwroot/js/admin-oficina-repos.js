/* ============================================
   JDT TECHNOLOGICS — Acceso de los agentes a repositorios (botón «Repositorios» de la oficina)
   Archivo: wwwroot/js/admin-oficina-repos.js (módulo ES, lo carga admin-oficina.js)

   Todo se guarda en Oficina/config.repositorios (sin tocar código):
     [{ id, repo: "dueño/nombre", rama, agentes: [idAgente], rutas: ["src/"], instrucciones, activo }]
   El worker (cloudflare/desarrollo.js) lee esa lista antes de cada paso: quitar o desactivar un repositorio
   corta el acceso de inmediato. Los agentes nunca escriben en la rama principal: trabajan en una rama aparte
   y tú apruebas el cambio en «Tareas del equipo».
   El token que toca GitHub (GITHUB_TOKEN) NO se escribe aquí: vive como secreto del worker en Cloudflare.
   ============================================ */
import { api } from "./admin-oficina-bandeja.js";

export const REPO_VALIDO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const RAMA_VALIDA = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,100}$/;

/** «https://github.com/dueño/nombre.git» → «dueño/nombre» */
export const limpiarRepo = (t) => String(t || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "repo";

/** Valida y deja la lista lista para guardar. Devuelve { lista } o { error }. */
export function prepararLista(filas) {
    const usados = new Set(), lista = [];
    for (const [i, f] of filas.entries()) {
        const repo = limpiarRepo(f.repo), n = `Repositorio ${i + 1}`;
        if (!REPO_VALIDO.test(repo)) return { error: `${n}: escríbelo como dueño/nombre (por ejemplo Douglis2005-dev/mi-repo) o pega su dirección de GitHub.` };
        const rama = String(f.rama || "").trim() || "main";
        if (!RAMA_VALIDA.test(rama)) return { error: `${n}: el nombre de la rama no es válido.` };
        let id = f.id || slug(repo.split("/")[1]);
        while (usados.has(id)) id += "-2";
        usados.add(id);
        const rutas = [...new Set(String(Array.isArray(f.rutas) ? f.rutas.join("\n") : f.rutas || "").split(/\r?\n/).map(r => r.trim().replace(/^\.?\//, "")).filter(Boolean))];
        if (rutas.some(r => r.includes("..") || r.includes("\\"))) return { error: `${n}: las rutas permitidas no pueden llevar «..» ni «\\».` };
        lista.push({ id, repo, rama, agentes: [...new Set(f.agentes || [])], rutas, instrucciones: String(f.instrucciones || "").trim().slice(0, 2000), activo: f.activo !== false });
    }
    return { lista };
}

export function iniciarRepos(ctx, guardarConfig) {
    const $ = ctx.$, dlg = $("oficinaReposDialog");
    if (!dlg) return;
    const abrir = () => {
        ctx.reposEdit = (Array.isArray(ctx.config.repositorios) ? ctx.config.repositorios : []).map(r => ({ ...r, agentes: [...(r.agentes || [])], rutas: [...(r.rutas || [])] }));
        pintar();
        pintarPedir();
        ctx.setMsg($("ofrpMsg"), "");
        ctx.setMsg($("ofrpPedirMsg"), "");
        dlg.showModal();
    };
    const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

    function pintar() {
        const ul = $("ofrpLista");
        ul.innerHTML = "";
        if (!ctx.reposEdit.length) ul.appendChild(el("li", "adm-muted", "Todavía no hay repositorios. Agrega uno para que un agente pueda trabajar en él."));
        ctx.reposEdit.forEach((r, i) => {
            const li = el("li", "of-repo-fila");
            li.innerHTML = `<div class="of-repo-linea">
                    <label class="of-chip"><input type="checkbox" data-k="activo"><span>Activo</span></label>
                    <label class="adm-field"><span>Repositorio</span><input type="text" data-k="repo" maxlength="200" placeholder="dueño/nombre o https://github.com/dueño/nombre" autocomplete="off"></label>
                    <label class="adm-field of-repo-rama"><span>Rama principal</span><input type="text" data-k="rama" maxlength="100" placeholder="main" autocomplete="off"></label>
                </div>
                <fieldset class="adm-field of-asignables"><legend>Agentes con acceso</legend><div class="of-repo-agentes"></div></fieldset>
                <label class="adm-field"><span>Rutas permitidas <small>(una por línea; termina en / para una carpeta. Vacío = todo menos secretos, flujos de GitHub e imágenes)</small></span><textarea data-k="rutas" rows="2" placeholder="src/&#10;README.md"></textarea></label>
                <label class="adm-field"><span>Instrucciones para este repositorio <small>(las leen los agentes cada vez que lo tocan)</small></span><textarea data-k="instrucciones" rows="2" maxlength="2000" placeholder="Ej.: Usamos TypeScript y comillas simples. No toques la carpeta migrations."></textarea></label>
                <div class="of-repo-acciones">
                    <button type="button" class="adm-btn adm-btn-ghost" data-k="probar">Probar acceso</button>
                    <span class="adm-msg" data-k="msg" role="status"></span>
                    <button type="button" class="adm-link of-peligro" data-k="quitar">Quitar</button>
                </div>`;
            const q = (k) => li.querySelector(`[data-k="${k}"]`);
            q("activo").checked = r.activo !== false;
            q("repo").value = r.repo || "";
            q("rama").value = r.rama || "main";
            q("rutas").value = (r.rutas || []).join("\n");
            q("instrucciones").value = r.instrucciones || "";
            q("activo").addEventListener("change", () => { r.activo = q("activo").checked; });
            q("repo").addEventListener("input", () => { r.repo = q("repo").value; });
            q("rama").addEventListener("input", () => { r.rama = q("rama").value; });
            q("rutas").addEventListener("input", () => { r.rutas = q("rutas").value.split(/\r?\n/); });
            q("instrucciones").addEventListener("input", () => { r.instrucciones = q("instrucciones").value; });
            const caja = li.querySelector(".of-repo-agentes");
            (ctx.agentes || []).forEach(a => {
                const l = el("label", "of-chip");
                const c = document.createElement("input"); c.type = "checkbox"; c.checked = (r.agentes || []).includes(a.id);
                c.addEventListener("change", () => { r.agentes = c.checked ? [...new Set([...(r.agentes || []), a.id])] : (r.agentes || []).filter(x => x !== a.id); pintarPedir(); });
                l.append(c, el("span", "", `${a.nombre} · ${a.rol}`));
                caja.appendChild(l);
            });
            q("quitar").addEventListener("click", () => {
                if (!confirm(`¿Quitar el acceso a ${limpiarRepo(r.repo) || "este repositorio"}? Los cambios que estén en marcha se detienen.`)) return;
                ctx.reposEdit.splice(i, 1); pintar(); pintarPedir();
            });
            q("probar").addEventListener("click", async () => {
                const repo = limpiarRepo(r.repo), msg = q("msg");
                if (!REPO_VALIDO.test(repo)) { ctx.setMsg(msg, "Escribe primero el repositorio como dueño/nombre.", "error"); return; }
                q("probar").disabled = true; ctx.setMsg(msg, "Probando…");
                try {
                    const d = await api(ctx, "/repos/probar", { repo, rama: (r.rama || "main").trim() || "main" });
                    ctx.setMsg(msg, d.mensaje || (d.ok ? "Acceso correcto." : "No se pudo comprobar."), d.ok ? "" : "error");
                } catch (err) { ctx.setMsg(msg, err.message, "error"); }
                finally { q("probar").disabled = false; }
            });
            ul.appendChild(li);
        });
    }

    /** «Pedir un cambio ahora»: elige repositorio y agente, y crea la tarea (queda en «Tareas del equipo»). */
    function pintarPedir() {
        const guardados = (Array.isArray(ctx.config.repositorios) ? ctx.config.repositorios : []).filter(r => r.activo !== false && (r.agentes || []).length);
        const sel = $("ofrpPedirRepo"), selA = $("ofrpPedirAgente");
        const antes = sel.value;
        sel.innerHTML = "";
        guardados.forEach(r => { const o = document.createElement("option"); o.value = r.id; o.textContent = `${r.repo} (${r.rama})`; sel.appendChild(o); });
        if (guardados.some(r => r.id === antes)) sel.value = antes;
        const cambiaAgente = () => {
            const r = guardados.find(x => x.id === sel.value);
            selA.innerHTML = "";
            (ctx.agentes || []).filter(a => (r?.agentes || []).includes(a.id)).forEach(a => { const o = document.createElement("option"); o.value = a.id; o.textContent = `${a.nombre} · ${a.rol}`; selA.appendChild(o); });
        };
        sel.onchange = cambiaAgente; cambiaAgente();
        $("ofrpPedirBox").hidden = !guardados.length;
        $("ofrpPedirVacio").hidden = !!guardados.length;
    }

    async function pedir() {
        const msg = $("ofrpPedirMsg"), texto = $("ofrpPedirTexto").value.trim();
        if (!texto) { ctx.setMsg(msg, "Escribe qué quieres que haga.", "error"); return; }
        $("ofrpPedirBtn").disabled = true; ctx.setMsg(msg, "Enviando…");
        try {
            const d = await api(ctx, "/cambios", { pedido: texto, origen: "manual", repoId: $("ofrpPedirRepo").value, agenteId: $("ofrpPedirAgente").value });
            if (d.omitido) ctx.setMsg(msg, d.omitido, "error");
            else { $("ofrpPedirTexto").value = ""; ctx.setMsg(msg, d.mensaje || "Listo: lo ves avanzar en «Tareas del equipo»."); }
        } catch (err) { ctx.setMsg(msg, err.message, "error"); }
        finally { $("ofrpPedirBtn").disabled = false; }
    }

    async function guardar() {
        const r = prepararLista(ctx.reposEdit);
        if (r.error) { ctx.setMsg($("ofrpMsg"), r.error, "error"); return; }
        try {
            await guardarConfig({ ...ctx.config, repositorios: r.lista });
            dlg.close();
        } catch (err) { ctx.setMsg($("ofrpMsg"), "No se pudo guardar: " + (err.code || err.message), "error"); }
    }

    $("oficinaReposBtn").hidden = !ctx.canEdit;
    $("oficinaReposBtn").addEventListener("click", abrir);
    $("ofrpForm").addEventListener("submit", (e) => { e.preventDefault(); guardar(); });
    $("ofrpAgregar").addEventListener("click", () => { ctx.reposEdit.push({ id: "", repo: "", rama: "main", agentes: [], rutas: [], instrucciones: "", activo: true }); pintar(); });
    $("ofrpCerrar").addEventListener("click", () => dlg.close());
    $("ofrpCancelar").addEventListener("click", () => dlg.close());
    $("ofrpPedirBtn").addEventListener("click", pedir);
}
