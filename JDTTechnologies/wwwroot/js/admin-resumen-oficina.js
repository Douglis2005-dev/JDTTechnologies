/* ============================================
   JDT TECHNOLOGICS — Resumen → Agentes y modelos
   Archivo: wwwroot/js/admin-resumen-oficina.js (módulo ES, lo carga admin-oficina.js)

   Quién trabaja más, cuánta cuota lleva cada modelo hoy y cómo se ha usado día por día. De dónde sale cada dato:
   - Trabajos, tiempo y errores: los pasos que cada agente deja en las piezas y cambios (Propuestas.progreso) y en las
     tareas de equipo (OficinaTareas.plan). Se leen por REST pidiendo solo esos campos, sin bajar guiones ni archivos.
   - Llamadas por modelo y por agente: GET /api/oficina/uso/dias (el worker las cuenta en OficinaUso/{día}).
   - Límites: el catálogo (⚙ → Modelos). Modelos sin cupo ahora: Oficina/cuotas.
   ============================================ */
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import * as calc from "./admin-resumen-calculos.js";

const MEDIDAS = {
    trabajos: { titulo: "Trabajos", valor: (f) => f.trabajos, texto: (n) => calc.numero(n), nota: "Pasos que terminó: ideas, guiones, diseños, revisiones y cambios de código." },
    tiempo: { titulo: "Tiempo", valor: (f) => f.ms, texto: calc.duracion, nota: "Tiempo que pasó trabajando en sus pasos (sin contar pausas largas)." },
    llamadas: { titulo: "Llamadas", valor: (f) => f.llamadas, texto: (n) => calc.numero(n), nota: "Veces que un modelo le respondió." }
};

export function iniciarResumenOficina(ctx, { nombreArea, areaDe }) {
    const $ = ctx.$, raiz = $("resOficina");
    if (!raiz) return { pintar() {}, agentesListos() {} };
    let dias = 14, medida = "trabajos", datos = null, turno = 0;
    const crear = (tag, clase, texto) => { const e = document.createElement(tag); if (clase) e.className = clase; if (texto != null) e.textContent = texto; return e; };

    /* ---------- Lectura ---------- */
    const token = () => ctx.currentUser.getIdToken();
    async function consulta(coleccion, campoFecha, campos, desde) {
        const proyecto = ctx.db.app.options.projectId;
        const filtro = desde ? { where: { fieldFilter: { field: { fieldPath: campoFecha }, op: "GREATER_THAN_OR_EQUAL", value: { timestampValue: new Date(desde).toISOString() } } } } : {};
        const r = await fetch(`https://firestore.googleapis.com/v1/projects/${proyecto}/databases/default/documents:runQuery`, {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + await token() }, signal: AbortSignal.timeout(20000),
            body: JSON.stringify({ structuredQuery: {
                select: { fields: [...campos, campoFecha].map(fieldPath => ({ fieldPath })) }, from: [{ collectionId: coleccion }], ...filtro,
                orderBy: [{ field: { fieldPath: campoFecha }, direction: "DESCENDING" }], limit: 300
            } })
        });
        if (!r.ok) throw new Error(`${coleccion}: HTTP ${r.status}`);
        return (await r.json()).filter(x => x.document).map(x => calc.desdeFirestore(x.document));
    }
    async function usoPorDias(n) {
        const r = await fetch(ctx.config.endpoint.replace(/\/$/, "") + "/uso/dias?dias=" + (n || 300), { headers: { Authorization: "Bearer " + await token() }, signal: AbortSignal.timeout(20000) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "HTTP " + r.status);
        return d;
    }
    async function leer(n) {
        const desde = n ? calc.inicioDia(Date.now()) - (n - 1) * calc.DIA : 0;
        const fallas = [];
        const o = (nombre, promesa, base) => promesa.catch(err => { console.warn("[resumen]", nombre, err.message); fallas.push(nombre); return base; });
        const [propuestas, tareas, uso, cuotas] = await Promise.all([
            // Una pieza creada días antes pudo seguir trabajándose dentro del rango: se pide con margen y luego se filtra por paso.
            o("los trabajos", consulta("Propuestas", "creadaEn", ["progreso", "estado", "clase"], desde && desde - 5 * calc.DIA).catch(err => {
                if (!ctx.propuestas) throw err;
                return [...ctx.propuestas, ...(ctx.cambios || [])];
            }), []),
            o("las tareas de equipo", consulta("OficinaTareas", "creadoEn", ["plan", "estado"], desde), []),
            o("el uso de los modelos", usoPorDias(n), null),
            o("los modelos sin cupo", getDoc(doc(ctx.db, "Oficina", "cuotas")).then(s => s.exists() ? s.data() : {}), {})
        ]);
        return { propuestas, tareas, uso, cuotas, desde, dias: n, fallas };
    }

    /* ---------- Globo de detalle (ratón, toque y teclado) ---------- */
    const globo = crear("div", "ro-globo"); globo.hidden = true; globo.setAttribute("role", "status"); document.body.appendChild(globo);
    const cerrarGlobo = () => { globo.hidden = true; };
    function detalle(nodo, titulo, lineas) {
        const abrir = () => {
            globo.replaceChildren(crear("strong", "", titulo));
            for (const [k, v, color] of lineas()) {
                const f = crear("div", "ro-globo-fila"), izq = crear("span", "", k);
                if (color) { const p = crear("i", "ro-punto"); p.style.background = color; izq.prepend(p); }
                f.append(izq, crear("b", "", v)); globo.appendChild(f);
            }
            globo.hidden = false;
            const r = nodo.getBoundingClientRect(), g = globo.getBoundingClientRect();
            globo.style.left = Math.max(8, Math.min(innerWidth - g.width - 8, r.left + r.width / 2 - g.width / 2)) + "px";
            globo.style.top = (r.top - g.height - 8 > 8 ? r.top - g.height - 8 : Math.min(innerHeight - g.height - 8, r.bottom + 8)) + "px";
        };
        nodo.tabIndex = 0;
        nodo.addEventListener("pointerenter", abrir); nodo.addEventListener("focus", abrir); nodo.addEventListener("click", abrir);
        nodo.addEventListener("pointerleave", cerrarGlobo); nodo.addEventListener("blur", cerrarGlobo);
    }
    addEventListener("scroll", cerrarGlobo, { passive: true });

    /* ---------- Pintado ---------- */
    const kpi = (id, valor, pie) => { $(id).textContent = valor; $(id + "Pie").textContent = pie; };
    const vacio = (caja, texto) => caja.replaceChildren(crear("p", "ro-vacio", texto));

    function pintarTodo() {
        if (!datos) return;
        const v = calc.resumen(datos, { agentes: ctx.agentes, catalogo: ctx.config.modelos || [] });
        const rango = dias ? `en ${dias} días` : "en todo el histórico";

        const lider = v.agentes.find(f => f.trabajos > 0);
        kpi("roLider", lider ? lider.nombre : "—", lider ? `${calc.numero(lider.trabajos)} trabajos ${rango}` : `Sin trabajos ${rango}`);
        kpi("roHoy", datos.uso ? calc.numero(v.hoy.usadas) : "—", !datos.uso ? "Sin dato por ahora" : v.hoy.cupo ? `${v.hoy.pct}% del cupo de hoy (${calc.numero(v.hoy.cupo)})` : "Sin límites en el catálogo");
        kpi("roSinCupo", String(v.sinCupo.length), v.sinCupo.length ? `Vuelve primero: ${calc.hora(v.sinCupo[0].sinCupoHasta)}` : `Los ${v.modelos.length} del catálogo tienen cupo`);
        kpi("roPiezas", calc.numero(v.piezas.publicadas), `de ${calc.numero(v.piezas.total)} empezadas ${rango}`);

        pintarAgentes(v); pintarCuotas(v); pintarDias(v); pintarTabla(v);
        const aviso = $("roAviso");
        aviso.hidden = !datos.fallas.length;
        aviso.textContent = datos.fallas.length ? `No pude leer ${datos.fallas.join(" ni ")}. Pulsa «Actualizar» para intentar de nuevo.` : "";
    }

    function pintarAgentes(v) {
        const m = MEDIDAS[medida], caja = $("roAgentes");
        $("roAgentesNota").textContent = m.nota + (medida === "llamadas" && v.llamadasDesde ? ` Se cuentan desde el ${calc.diaLargo(v.llamadasDesde)}.` : "");
        document.querySelectorAll("#roMedida button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.medida === medida)));
        const filas = [...v.agentes].sort((a, b) => m.valor(b) - m.valor(a) || a.nombre.localeCompare(b.nombre));
        const max = Math.max(1, ...filas.map(m.valor));
        if (!filas.some(f => m.valor(f) > 0)) {
            vacio(caja, medida === "llamadas" ? "Todavía no hay llamadas contadas por agente. Empiezan a sumar con el próximo trabajo." : "Nadie registró trabajos en este rango."); return;
        }
        const lista = crear("ul", "ro-barras");
        for (const f of filas) {
            const li = crear("li"), n = m.valor(f), nombre = crear("span", "ro-nombre", f.nombre), pista = crear("span", "ro-pista");
            if (n > 0) { const b = crear("i"); b.style.width = Math.max(1.5, n / max * 100) + "%"; pista.appendChild(b); }
            li.append(nombre, pista, crear("b", "", m.texto(n)));
            detalle(li, `${f.nombre} · ${f.rol || "Agente"}`, () => [["Trabajos", calc.numero(f.trabajos)], ["Tiempo", calc.duracion(f.ms)], ["Con error", calc.numero(f.errores)], ["Llamadas a modelos", calc.numero(f.llamadas)]]);
            lista.appendChild(li);
        }
        caja.replaceChildren(lista);
    }

    function filaCuota(m) {
        const li = crear("li", "ro-cuota" + (m.nivel ? " es-" + m.nivel : "")), cab = crear("div", "ro-cuota-cab");
        cab.append(crear("span", "ro-nombre", m.nombre), crear("b", "", m.limite ? `${calc.numero(m.usadas)} / ${calc.numero(m.limite)}` : `${calc.numero(m.usadas)} · sin límite`));
        li.appendChild(cab);
        if (m.limite) { const p = crear("span", "ro-pista"), b = crear("i"); b.style.width = Math.min(100, m.usadas ? Math.max(1.5, m.pct) : 0) + "%"; p.appendChild(b); li.appendChild(p); }
        const estado = m.sinCupoHasta ? `Sin cupo hasta las ${calc.hora(m.sinCupoHasta)}${m.motivo ? ` (${m.motivo})` : ""}` : m.nivel === "lleno" ? "Llegó a su límite de hoy" : m.nivel === "alto" ? "Cerca del límite" : "";
        if (estado) li.appendChild(crear("small", "ro-estado", estado));
        detalle(li, m.nombre, () => [["Proveedor", m.proveedor], ["Usadas hoy", calc.numero(m.usadas)], ["Límite diario", m.limite ? calc.numero(m.limite) : "Sin límite"], ...(m.limite ? [["Le quedan", calc.numero(Math.max(0, m.limite - m.usadas))]] : []), ...(m.dueno ? [["Modelo propio de", m.dueno]] : [])]);
        return li;
    }
    function pintarCuotas(v) {
        const caja = $("roCuotas");
        if (!datos.uso) { vacio(caja, "No pude leer el uso de hoy."); return; }
        const usados = v.modelos.filter(m => m.usadas > 0 || m.sinCupoHasta), quietos = v.modelos.filter(m => !usados.includes(m));
        const partes = [];
        if (v.bolsas.length) { const l = crear("ul", "ro-cuotas ro-bolsas"); v.bolsas.forEach(b => l.appendChild(filaCuota(b))); partes.push(l); }
        const l = crear("ul", "ro-cuotas"); usados.forEach(m => l.appendChild(filaCuota(m)));
        partes.push(usados.length ? l : crear("p", "ro-vacio", "Hoy todavía no se ha usado ningún modelo."));
        if (quietos.length) {
            const d = crear("details", "ro-mas"), q = crear("ul", "ro-cuotas");
            d.appendChild(crear("summary", "", `Sin usar hoy (${quietos.length})`)); quietos.forEach(m => q.appendChild(filaCuota(m))); d.appendChild(q); partes.push(d);
        }
        caja.replaceChildren(...partes);
    }

    function pintarDias(v) {
        const caja = $("roDias"), leyenda = $("roLeyenda"), s = v.serie;
        leyenda.replaceChildren();
        if (!s.columnas.some(c => c.total)) { vacio(caja, "No hay llamadas registradas en este rango."); $("roDiasTabla").replaceChildren(); return; }
        for (const p of s.proveedores) { const li = crear("li"), i = crear("i", "ro-punto"); i.style.background = p.color; li.append(i, p.nombre); leyenda.appendChild(li); }
        const { tope, marcas } = calc.escala(Math.max(...s.columnas.map(c => c.total)));
        const graf = crear("div", "ro-graf"), eje = crear("div", "ro-eje"), plano = crear("div", "ro-plano"), abajo = crear("div", "ro-fechas");
        for (const x of marcas) {
            const y = (1 - x / tope) * 100, t = crear("span", "", calc.numero(x)), g = crear("i", "ro-linea");
            t.style.top = g.style.top = y + "%"; eje.appendChild(t); plano.appendChild(g);
        }
        const cols = crear("div", "ro-cols");
        const cada = Math.ceil(s.columnas.length / 7);
        s.columnas.forEach((c, i) => {
            const zona = crear("div", "ro-col"), pila = crear("div", "ro-pila");
            pila.style.height = c.total / tope * 100 + "%";
            for (const p of [...s.proveedores].reverse()) if (c.por[p.id]) { const b = crear("i"); b.style.flexGrow = c.por[p.id]; b.style.background = p.color; pila.appendChild(b); }
            zona.appendChild(pila);
            detalle(zona, c.etiquetaLarga, () => [...s.proveedores.filter(p => c.por[p.id]).map(p => [p.nombre, calc.numero(c.por[p.id]), p.color]), ["Total", calc.numero(c.total)]]);
            cols.appendChild(zona);
            abajo.appendChild(crear("span", "", (s.columnas.length - 1 - i) % cada === 0 ? c.etiqueta : ""));
        });
        plano.appendChild(cols); graf.append(eje, plano, abajo); caja.replaceChildren(graf);
        const tabla = crear("table", "ro-tabla"), h = crear("tr");
        [s.semanal ? "Semana del" : "Día", ...s.proveedores.map(p => p.nombre), "Total"].forEach(x => h.appendChild(crear("th", "", x)));
        const cuerpo = crear("tbody"), cabeza = crear("thead"); cabeza.appendChild(h);
        for (const c of [...s.columnas].reverse()) { const f = crear("tr"); f.appendChild(crear("td", "", c.etiqueta)); s.proveedores.forEach(p => f.appendChild(crear("td", "", calc.numero(c.por[p.id] || 0)))); f.appendChild(crear("td", "", calc.numero(c.total))); cuerpo.appendChild(f); }
        tabla.append(cabeza, cuerpo); $("roDiasTabla").replaceChildren(tabla);
    }

    function pintarTabla(v) {
        const cuerpo = $("roTabla"); cuerpo.replaceChildren();
        for (const f of [...v.agentes].sort((a, b) => b.trabajos - a.trabajos || a.nombre.localeCompare(b.nombre))) {
            const tr = crear("tr"), quien = crear("td"), caja = crear("div", "ro-quien");
            caja.append(crear("strong", "", f.nombre), crear("small", "", [f.rol, f.agente && nombreArea(areaDe(f.agente))].filter(Boolean).join(" · ")));
            quien.appendChild(caja); tr.appendChild(quien);
            for (const x of [calc.numero(f.trabajos), calc.duracion(f.ms), calc.numero(f.errores), calc.numero(f.llamadas)]) tr.appendChild(crear("td", "ro-num", x));
            tr.append(crear("td", "", f.resultado || "—"), crear("td", "", f.modelo || "—"));
            cuerpo.appendChild(tr);
        }
    }

    /* ---------- Controles ---------- */
    document.querySelectorAll("#roMedida button").forEach(b => b.addEventListener("click", () => { medida = b.dataset.medida; if (datos) pintarTodo(); }));

    async function pintar(n = dias, { forzar = false } = {}) {
        dias = n;
        if (datos && !forzar && datos.dias === n && Date.now() - datos.leido < 60000) { pintarTodo(); return; }
        const este = ++turno;
        raiz.classList.add("esta-cargando"); raiz.setAttribute("aria-busy", "true");
        const d = await leer(n);
        if (este !== turno) return;      // cambió el rango mientras cargaba
        datos = { ...d, leido: Date.now() };
        raiz.classList.remove("esta-cargando"); raiz.removeAttribute("aria-busy");
        pintarTodo();
    }
    return { pintar, agentesListos: () => { if (datos && !raiz.hidden && !$("tabResumen").hidden) pintarTodo(); } };
}
