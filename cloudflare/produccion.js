/**
 * JDT TECHNOLOGICS — Producción autónoma de la Oficina de agentes.
 *
 * Cada pocas horas (cron del worker) el equipo arma UNA propuesta de Reel + banner sin el dueño:
 *   Leo (investigador)  -> busca tendencias y temas propios sin usar
 *   Dana (jefa)         -> elige tema, tipo de pieza (mezcla 70/20/10) y tema del banner, y da el brief
 *   Sofi (guionista)    -> guion del Reel en el formato de render_video.py + caption
 *   Mateo (diseñador)   -> banner (consejo guardable) + caption del banner
 *   Tomás (revisor)     -> nota de 1 a 10; si es baja, Sofi/Mateo corrigen (máx. 2 vueltas)
 * Luego GitHub Actions la valida con las reglas reales de los scripts (oficina-validar); si hay
 * errores el equipo los corrige solo. Validada -> Actions genera voz, video y banner como VISTA PREVIA
 * en la rama oficina-previas (oficina-previa) y queda "pendiente" en la bandeja con el video para verlo.
 * El dueño aprueba -> Actions pasa esos mismos archivos a main de jdt-contenido (oficina-aprobada).
 *
 * Firestore: Propuestas/{id}, OficinaLecciones/{id}, Oficina/produccion (contador del día).
 */
import { chatConCadena } from "./oficina.js";
import { firestore } from "./firestore.js";

const REPO_CONTENIDO = "Douglis2005-dev/jdt-contenido";
const RAW = `https://raw.githubusercontent.com/${REPO_CONTENIDO}/main/`;
const MAX_REPARACIONES = 3;

const MODELOS_RESPALDO = [
    "gemini:gemini-3.8-flash",
    "openrouter:nvidia/nemotron-3-ultra-550b-a55b:free",
    "groq:openai/gpt-oss-120b"
];

const MEZCLA = {
    util: { meta: 0.7, que: "Contenido que se GUARDA: lista de pasos, señales de alerta, errores comunes o antes/después que el dueño de un negocio aplica hoy. El valor va primero y completo; JDT y UN servicio aparecen al cierre como el atajo. El caption invita a guardar." },
    detras: { meta: 0.2, que: "Cómo trabaja JDT: proceso Analizamos/Desarrollamos/Entregamos, qué preguntamos en la primera reunión, cómo decidimos entre web, app o automatización. Sin inventar clientes, casos ni cifras." },
    venta: { meta: 0.1, que: "Oferta directa de UN servicio para un dolor concreto, con llamado a la acción fuerte." }
};

const ICONOS = ["alerta", "bolsa", "bombilla", "caja", "calendario", "camion", "campana", "candado", "carpeta", "carrito", "casa", "chat", "check", "chispa", "ciclo", "codigo", "cohete", "corazon", "correo", "crecimiento", "datos", "documento", "engranaje", "enlace", "equipo", "equis", "escudo", "estrella", "flecha", "grafica", "lupa", "megafono", "moneda", "nube", "objetivo", "ojo", "pantalla", "papeles", "persona-feliz", "persona-pensando", "persona-sorpresa", "persona-triste", "pin", "pregunta", "rayo", "red", "reloj", "robot", "tabla", "tarjeta", "telefono", "tienda", "usuario", "wifi"];

const FORMATO_GUION = `FORMATO DEL GUION (JSON que lee render_video.py; cualquier campo inventado da error):
{"formato": "nombre del formato narrativo", "concepto": "la idea en una frase", "produccion": "decisión de look en una línea",
 "escenas": [ ... de 4 a 6 escenas, la última SIEMPRE {"tipo":"cierre","texto":"Hablemos de tu proyecto","subtexto":"@technologicsjdt","voz":"..."} ]}
Cada escena lleva "voz" (lo que dice la locución en esa escena, sin etiquetas entre corchetes). La locución completa (todas las "voz" unidas) debe tener ENTRE 220 Y 340 caracteres. Español de Colombia, cercano, frases cortas, exclamaciones, que duela o dé risa; nada de folleto.
"texto" (opcional en libre/palabras/terminal/notificaciones/contador/dividida/marquesina): máx. 8 palabras, 1-3 palabras clave entre *asteriscos*.
Tipos de escena:
- {"tipo":"palabras","frases":["Copiar.","Pegar.","*Repetir.*"]}  2 a 6 frases de máx. 5 palabras y 30 caracteres.
- {"tipo":"titular","texto":"..."}  (máx. una por video)
- {"tipo":"terminal","titulo":"ventas@negocio","lineas":["> abrir pedido","pedido abierto"]}  2-6 líneas de máx. 34 caracteres.
- {"tipo":"notificaciones","etiquetas":["Pedido nuevo","Pago recibido"],"detalles":["Mesa 4","Transferencia"],"iconos":["campana","moneda"]}  2-5 títulos de máx. 24 caracteres.
- {"tipo":"contador","valor":"24/7","unidad":"atención","etiqueta":"Sin que *nadie* se desvele"}  valor máx. 8 caracteres; NUNCA cifras inventadas (solo "24/7", "1 solo", "3"...).
- {"tipo":"dividida","etiquetas":["Lo de antes","Lo *nuevo*"],"iconos":["papeles","robot"],"rotulos":["ANTES","AHORA"]}  exactamente 2 etiquetas de máx. 40 caracteres.
- {"tipo":"marquesina","palabras":["COPIAR","PEGAR","REPETIR"]}  2-5 palabras de máx. 14 caracteres.
- Prefabricadas (máx. UNA por video, con "texto" y "etiquetas" de máx. 22 caracteres): caos, reloj, comparar (4 etiquetas), flujo (3), conexion (con "centro" de máx. 12 caracteres), chat (3-4 mensajes), panel, lista, telefono, web, documento, pasos.
- {"tipo":"libre","texto":"(opcional)","elementos":[...]}  de 3 a 8 elementos; x de 4 a 96, y de 36 a 88 si hay "texto" (si no, desde 16). Elementos:
  {"el":"icono","nombre":"engranaje","x":50,"y":60,"tam":30,"color":"amarillo"}  (tam 24-36 el protagonista, 10-16 los secundarios)
  {"el":"texto","texto":"Todo en *un lugar*","x":50,"y":75,"tam":"l"}  (tam xl|l|m|s)
  {"el":"forma","forma":"circulo|anillo|rect|pildora|triangulo","x":50,"y":50,"ancho":30,"alto":30}
  {"el":"linea","x":20,"y":50,"a":[80,50],"estilo":"solida|punteada|flecha","pulso":true}
  {"el":"tarjeta","texto":"Pedido recibido","icono":"check","x":50,"y":60}
  {"el":"burbuja","texto":"¿Ya salió mi pedido?","x":40,"y":45,"cola":"izq|der|ninguna"}
  {"el":"barra","x":50,"y":60,"ancho":60,"valor":80}
  Opcionales: "color", "entra" (aparece|sube|baja|izquierda|derecha|pop|gira|dibuja), "mueve" (flota|late|gira|tiembla|balancea|orbita), "t" y "sale" (0 a 1), "a":[x,y], "giro", "opacidad".
- {"tipo":"cierre","texto":"Hablemos de tu proyecto","subtexto":"@technologicsjdt"}  SIEMPRE la última.
PRODUCCIÓN (obligatorio en AL MENOS 4 escenas): tipos terminal/notificaciones/contador/dividida/marquesina, o "look":"amarillo"|"azul" (solo en libre, palabras, contador, marquesina, terminal, notificaciones), o "fx":[glitch|vibra|destello|pulso|grano|escaneo|vineta], o "transicion": fundido|barrido|desliza-izq|desliza-arriba|zoom|persiana|circulo|destello|glitch|giro, o "camara": acerca|aleja|empuja|paneo|paneo-der|latido|giro-lento. Al menos UNA escena con look amarillo o azul. Al menos 3 escenas libre o palabras diseñadas para ESTE tema. Efectos fuertes (glitch, vibra) solo en UN momento.
COLORES: solo amarillo, dorado, blanco, gris, azul, superficie, borde, fondo.
ICONOS válidos: ${ICONOS.join(", ")}.
PROHIBIDO: cifras inventadas, marcas de terceros (salvo Excel, correo, WhatsApp), nombrar GitHub o herramientas de la fuente.`;

const FORMATO_BANNER = `FORMATO DEL BANNER (JSON, post 1080x1350, CONSEJO GUARDABLE):
{"titulo": "máx. 10 palabras, gancho práctico, 1-3 palabras clave entre *asteriscos*",
 "subtitulo": "opcional, máx. 14 palabras",
 "puntos": ["2 o 3 consejos accionables de máx. 32 caracteres cada uno (no beneficios de JDT)"],
 "cta": "Hablemos de tu proyecto", "icono": "uno de la lista (opcional)", "etiqueta": "CONSEJO (1-2 palabras en mayúsculas, sin cifras, opcional)"}
ICONOS válidos: ${ICONOS.join(", ")}.`;

const REGLAS_CAPTION = `CAPTION de Instagram: máx. 600 caracteres; gancho, 2-3 frases de valor, llamado a la acción, @technologicsjdt y entre 3 y 5 hashtags (NUNCA más de 5): específicos del servicio o del nicho (#SoftwareAMedida, #InventarioPyme, #AppsParaRestaurantes...), al menos uno local (#Bogota o #SoftwareBogota) y ninguno genérico (#TransformacionDigital, #Tecnologia, #Reels, #Viral, #IA...).`;

/* ============================================
   API
   ============================================ */
export async function producir(env, { motivo = "cron", forzar = false } = {}) {
    const fs = firestore(env);
    const hoy = diaBogota();
    const config = (await fs.get("Oficina/config")) || {};
    const prod = { activa: true, maxPendientes: 6, maxPorDia: 6, ...(config.produccion || {}) };
    const contador = (await fs.get("Oficina/produccion")) || {};
    const hechasHoy = contador.dia === hoy ? (contador.hechas || 0) : 0;

    // Candado: nunca dos producciones a la vez (evita agentes "en bucle").
    if (contador.enCurso && minutosDesde(contador.enCursoDesde) < MIN_COLGADA_PRODUCIENDO)
        return { saltado: "ya hay una producción en curso" };
    if (!forzar) {
        if (!prod.activa) return { saltado: "producción pausada en Oficina/config.produccion.activa" };
        if (hechasHoy >= prod.maxPorDia) return { saltado: `ya se hicieron ${hechasHoy} hoy (máximo ${prod.maxPorDia})` };
        const enCola = (await fs.where("Propuestas", "estado", "pendiente", prod.maxPendientes + 1)).length;
        if (enCola >= prod.maxPendientes) return { saltado: `hay ${enCola} propuestas esperando tu aprobación` };
    }
    await fs.set("Oficina/produccion", { dia: hoy, hechas: hechasHoy + 1, ultima: new Date(), motivo });

    const equipo = await cargarEquipo(fs);
    const estado = (rol, e, burbuja) => equipo[rol] ? { ruta: `Agentes/${equipo[rol].id}`, datos: { estado: e, burbuja, actualizadoEn: new Date() } } : null;
    // Progreso visible en la bandeja: cada paso de cada agente, con modelo, tiempos y resultado.
    let id = null;
    const progreso = [];
    const ultimoModelo = {};
    const empieza = (rol, paso, burbuja) => {
        progreso.push({ rol, agente: equipo[rol]?.nombre || rol, agenteId: equipo[rol]?.id || "", paso, estado: "trabajando", inicio: new Date().toISOString() });
        return estado(rol, "trabajando", burbuja || paso + "…");
    };
    const termina = (rol, detalle, burbuja, e = "libre") => {
        const x = [...progreso].reverse().find(q => q.rol === rol && q.estado === "trabajando");
        if (x) Object.assign(x, { estado: "hecho", fin: new Date().toISOString(), modelo: ultimoModelo[rol] || "", detalle: recortar(detalle, 600) });
        return estado(rol, e, burbuja);
    };
    const mover = (...cambios) => fs.lote([...cambios.filter(Boolean), ...(id ? [{ ruta: `Propuestas/${id}`, datos: { progreso, actualizadaEn: new Date() } }] : [])]).catch(() => {});
    const usados = {};
    const llamar = async (rol, sistemaExtra, pedido, json = true) => {
        const ag = equipo[rol];
        const r = await chatConCadena(env, {
            modelos: cadena(ag).map(id => ({ id, limiteDia: limiteDe(config, id) })),
            sistema: `${ag?.prompt || ""}\n\n${sistemaExtra}\n\nSolo produces texto/JSON: no subes, publicas ni envías nada, y no tienes acceso a Google Drive ni a otros sistemas.`.trim(),
            mensajes: [{ role: "user", content: pedido }],
            json
        });
        usados[rol] = `${ag?.nombre || rol} · ${r.modelo}`;
        ultimoModelo[rol] = r.modelo + (r.intentos?.length ? ` (tras ${r.intentos.length} fallido${r.intentos.length > 1 ? "s" : ""})` : "");
        return json ? leerJSON(r.texto) : r.texto;
    };

    id = await fs.add("Propuestas", { estado: "produciendo", creadaEn: new Date(), dia: hoy, motivo, progreso: [] });
    await fs.set("Oficina/produccion", { enCurso: id, enCursoDesde: new Date() });
    try {
        // 1) Contexto: temas, historial, mezcla, lecciones y tendencias
        await mover(empieza("investigador", "Buscar tendencias y temas"));
        const ctx = await contexto(fs);

        // 2) Leo propone candidatos
        const candidatos = await llamar("investigador", "Respondes SOLO JSON.", `Eres el investigador de contenido de JDT TECHNOLOGICS (software a medida, web, apps móviles y automatizaciones en Bogotá).
Elige 3 temas para un Reel que consiga clientes para JDT: mezcla tendencias de hoy (si alguna conecta con un dolor real de una pyme colombiana) y temas propios de JDT sin usar.

Tendencias de hoy:
${ctx.tendencias.map(t => `- ${t.titulo} (${t.url})`).join("\n") || "- (no hubo)"}

Temas propios de JDT, del menos usado al más usado:
${ctx.temas.slice(0, 10).map(t => `- ${t.titulo} · servicio: ${t.servicio} · ${t.url}`).join("\n")}

Temas en cola (no repetir): ${ctx.enCola.join(" | ") || "ninguno"}

Devuelve {"candidatos":[{"titulo":"...","url":"jdt:slug o https://...","servicio":"servicio de JDT que lo resuelve","angulo":"por qué le duele a un dueño de negocio"}]}`);
        const lista = (candidatos.candidatos || []).map(c => c.titulo).filter(Boolean);
        await mover(termina("investigador", lista.length ? "Propuso: " + lista.join(" · ") : "Entregó candidatos", "Listo: temas"), empieza("jefe", "Elegir tema, tipo y brief"));

        // 3) Dana decide
        const tipo = tipoDeHoy(ctx.mezcla);
        const plan = await llamar("jefe", "Respondes SOLO JSON.", `Hoy toca una pieza de tipo "${tipo}": ${MEZCLA[tipo].que}
Candidatos de Leo: ${JSON.stringify(candidatos.candidatos || candidatos).slice(0, 2500)}
Temas propios para el BANNER (debe ser un tema DISTINTO al del Reel): ${ctx.temas.slice(0, 8).map(t => `${t.titulo} (${t.url})`).join(" | ")}
Lecciones del dueño (cúmplelas): ${ctx.lecciones || "ninguna aún"}

Devuelve {"tema":{"titulo":"...","url":"...","servicio":"..."},"slug":"3-5 palabras en minúsculas con guiones","banner_tema":{"titulo":"...","url":"jdt:..."},"brief_guion":"instrucciones concretas para la guionista: ángulo, gancho de los primeros 2 segundos, formato narrativo, metáfora visual","brief_banner":"instrucciones para el diseñador"}`);
        await mover(termina("jefe", `Tema: ${plan.tema?.titulo || "?"} · tipo ${tipo} · banner: ${plan.banner_tema?.titulo || "?"}. Brief: ${plan.brief_guion || ""}`, `Tema: ${recortar(plan.tema?.titulo, 30)}`),
            empieza("guionista", "Escribir guion y caption"), empieza("disenador", "Diseñar banner y caption"),
            { ruta: `Propuestas/${id}`, datos: { tema: plan.tema || {}, tipo, banner_tema: plan.banner_tema || {} } });   // la bandeja ya muestra el título

        // 4) Sofi y Mateo
        let guion = await llamar("guionista", `${FORMATO_GUION}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`, `Tema: ${plan.tema?.titulo} · Servicio: ${plan.tema?.servicio} · Tipo: ${tipo} (${MEZCLA[tipo].que})
Brief de Dana: ${plan.brief_guion}
Lecciones del dueño: ${ctx.lecciones || "ninguna aún"}
Devuelve {"guion": {...formato de arriba...}, "caption": "..."}`);
        let banner = await llamar("disenador", `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`, `Tema del banner: ${plan.banner_tema?.titulo}
Brief de Dana: ${plan.brief_banner}
Devuelve {"banner": {...formato de arriba...}, "caption_banner": "..."}`);
        const g0 = guion.guion || guion, b0 = banner.banner || banner;
        await mover(termina("guionista", `${(g0.escenas || []).length} escenas · ${g0.concepto || g0.formato || ""}`, "Guion entregado"),
            termina("disenador", `Banner: ${b0.titulo || "?"}`, "Banner entregado"), empieza("revisor", "Calificar la pieza"));

        // 5) Tomás califica; si la nota es baja, corrigen (máx. 2 vueltas)
        let revision = { nota: 0 };
        for (let vuelta = 0; vuelta < 3; vuelta++) {
            revision = await llamar("revisor", "Respondes SOLO JSON.", `Califica de 1 a 10 esta pieza para Instagram de JDT TECHNOLOGICS (objetivo: conseguir clientes). Criterios: gancho en 2 s, claridad, valor real para un dueño de negocio, tipo "${tipo}" bien cumplido, JDT como solución al final, sobrio y creativo (no recargado), sin cifras inventadas ni marcas de terceros, español natural de Colombia.
Lecciones del dueño: ${ctx.lecciones || "ninguna"}
REEL: ${JSON.stringify(guion).slice(0, 5000)}
BANNER: ${JSON.stringify(banner).slice(0, 1500)}
Devuelve {"nota": 1-10, "fuertes": ["..."], "correcciones_guion": ["máx. 3, concretas"], "correcciones_banner": ["máx. 2"]}`);
            const notaTxt = `Nota ${revision.nota}/10` + (revision.correcciones_guion?.length ? ` · pide: ${revision.correcciones_guion.join(" | ")}` : "") + (revision.fuertes?.length ? ` · bien: ${revision.fuertes.join(" | ")}` : "");
            if ((revision.nota || 0) >= 8 || vuelta === 2) { termina("revisor", notaTxt, `Nota ${revision.nota}/10`); break; }
            await mover(termina("revisor", notaTxt, `Nota ${revision.nota}: a corregir`, "esperando"),
                revision.correcciones_guion?.length ? empieza("guionista", `Corregir el guion (vuelta ${vuelta + 1})`) : null,
                revision.correcciones_banner?.length ? empieza("disenador", `Corregir el banner (vuelta ${vuelta + 1})`) : null);
            if (revision.correcciones_guion?.length) guion = await llamar("guionista", `${FORMATO_GUION}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
                `Corrige esta pieza según el revisor y devuelve el JSON completo {"guion": {...}, "caption": "..."}.\nCorrecciones: ${revision.correcciones_guion.join(" | ")}\nPieza actual: ${JSON.stringify(guion)}`);
            if (revision.correcciones_banner?.length) banner = await llamar("disenador", `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
                `Corrige el banner según el revisor y devuelve {"banner": {...}, "caption_banner": "..."}.\nCorrecciones: ${revision.correcciones_banner.join(" | ")}\nBanner actual: ${JSON.stringify(banner)}`);
            await mover(revision.correcciones_guion?.length ? termina("guionista", "Aplicó: " + revision.correcciones_guion.join(" | "), "Corregido") : null,
                revision.correcciones_banner?.length ? termina("disenador", "Aplicó: " + revision.correcciones_banner.join(" | "), "Corregido") : null,
                empieza("revisor", "Volver a calificar"));
        }

        const propuesta = {
            estado: "validando", tipo, slug: plan.slug || slug(plan.tema?.titulo || "contenido"),
            tema: plan.tema || {}, banner_tema: plan.banner_tema || {},
            guion: guion.guion || guion, caption: guion.caption || "",
            banner: banner.banner || banner, caption_banner: banner.caption_banner || "",
            nota: Number(revision.nota) || 0, revision, agentes: usados, reparaciones: 0, actualizadaEn: new Date()
        };
        progreso.push({ rol: "scripts", agente: "GitHub", paso: "Validar con las reglas de los scripts", estado: "trabajando", inicio: new Date().toISOString() });
        await fs.set(`Propuestas/${id}`, { ...propuesta, progreso });
        await despachar(env, "oficina-validar", { id, ...propuesta });
        await mover(estado("revisor", "libre", `Nota ${propuesta.nota}/10`), estado("jefe", "esperando", "Validando con los scripts…"));
        await fs.set("Oficina/produccion", { enCurso: "" }).catch(() => {});
        return { id, nota: propuesta.nota, tema: propuesta.tema.titulo };
    } catch (err) {
        for (const x of progreso) if (x.estado === "trabajando") Object.assign(x, { estado: "error", fin: new Date().toISOString(), detalle: recortar(err.message || String(err), 600) });
        await fs.set(`Propuestas/${id}`, { estado: "error", error: String(err.message || err).slice(0, 1500), agentes: usados, progreso, actualizadaEn: new Date() });
        await mover(...["investigador", "jefe", "guionista", "disenador", "revisor"].map(r => estado(r, "libre", "")), estado("jefe", "error", "La producción falló"));
        await fs.set("Oficina/produccion", { enCurso: "" }).catch(() => {});
        throw err;
    }
}

/** GitHub Actions avisa el resultado de la validación. Si hay errores, el equipo los corrige solo. */
export async function validado(env, { id, ok, errores = [] }) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (ok) {
        const progreso = avance(p, { cerrar: { rol: "scripts", estado: "hecho", detalle: "Pasó todas las reglas de los scripts" }, agregar: [GITHUB("render", "Generar el video y el banner de muestra")] });
        await fs.set(`Propuestas/${id}`, { estado: "previsualizando", errores: [], progreso, actualizadaEn: new Date() });
        await despachar(env, "oficina-previa", { ...p, id });
        await moverEquipo(fs, "jefe", "trabajando", "Generando el video de muestra…");
        return { estado: "previsualizando" };
    }
    if ((p.reparaciones || 0) >= MAX_REPARACIONES) {
        const progreso = avance(p, { cerrar: { rol: "scripts", estado: "error", detalle: errores.join(" · ") } });
        await fs.set(`Propuestas/${id}`, { estado: "descartada", errores, progreso, actualizadaEn: new Date() });
        await moverEquipo(fs, "jefe", "error", "Una propuesta no pasó la validación");
        return { estado: "descartada" };
    }
    const reparada = await reparar(env, fs, p, errores);
    const progreso = avance(p, { cerrar: { rol: "scripts", estado: "error", detalle: errores.join(" · ") }, agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
    await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", errores, progreso, reparaciones: (p.reparaciones || 0) + 1, actualizadaEn: new Date() });
    await despachar(env, "oficina-validar", { ...p, ...reparada, id });
    return { estado: "validando", reparaciones: (p.reparaciones || 0) + 1 };
}

/** El dueño aprueba lo que vio en la vista previa: se pasa a main tal cual. */
export async function aprobar(env, id, quien) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    if (p.estado !== "pendiente" && p.estado !== "error_publicar") throw conEstado(`La propuesta está en estado "${p.estado}"`, 409);
    if (!p.previa?.base) throw conEstado("La propuesta no tiene vista previa", 409);
    await despachar(env, "oficina-aprobada", { ...p, id });
    const abierto = (p.progreso || []).some(x => x.rol === "dueño" && x.estado === "trabajando");
    const progreso = avance(p, abierto
        ? { cerrar: { rol: "dueño", estado: "hecho", detalle: `Aprobada por ${quien || "el dueño"}` }, agregar: [GITHUB("publicar", "Subir los archivos a main")] }
        : { agregar: [{ rol: "dueño", agente: "Tú", paso: "Reintentar la subida", estado: "hecho" }, GITHUB("publicar", "Subir los archivos a main")] });
    await fs.set(`Propuestas/${id}`, { estado: "publicando", aprobadaPor: quien, aprobadaEn: new Date(), progreso, actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "trabajando", "Subiendo al repositorio…");
    return { estado: "publicando" };
}

/** El dueño rechaza con un motivo: queda como lección para las siguientes. */
export async function rechazar(env, id, motivo, quien) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) throw conEstado("La propuesta no existe", 404);
    const progreso = avance(p, { cerrar: { rol: "dueño", estado: "error", detalle: "Rechazada" + (motivo?.trim() ? ": " + motivo.trim() : "") } });
    await fs.set(`Propuestas/${id}`, { estado: "rechazada", motivo: motivo || "", rechazadaPor: quien, rechazadaEn: new Date(), progreso, actualizadaEn: new Date() });
    if (motivo?.trim()) await fs.add("OficinaLecciones", { texto: motivo.trim().slice(0, 500), propuesta: id, tema: p.tema?.titulo || "", fecha: new Date() });
    return { estado: "rechazada" };
}

/** GitHub Actions avisa que la vista previa está lista (o que falló el render). */
export async function previaLista(env, { id, ok, resultado, commit, error, ejecucion }) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (ok) {
        const raw = (rel) => `https://raw.githubusercontent.com/${REPO_CONTENIDO}/oficina-previas/previas/${id}/${rel}`;
        const voz = resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : "voz local";
        const progreso = avance(p, { cerrar: { rol: "render", estado: "hecho", detalle: `Video de ${Math.round(resultado.duracion_s || 0)} s con ${voz}; banner estilo ${resultado.estilo_banner || "por defecto"}` },
            agregar: [{ rol: "dueño", agente: "Tú", paso: "Ver la muestra y aprobar o rechazar", estado: "trabajando" }] });
        await fs.set(`Propuestas/${id}`, {
            estado: "pendiente", ejecucion, errores: [], progreso, actualizadaEn: new Date(),
            previa: {
                base: resultado.base, commit,
                video: raw(resultado.video), banner: raw(resultado.banner), guion: raw(resultado.guion),
                voz: resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : "voz local",
                duracion: resultado.duracion_s || null, estiloBanner: resultado.estilo_banner || ""
            },
            listaEn: new Date()
        });
        await moverEquipo(fs, "jefe", "esperando", "Propuesta lista para tu aprobación");
        return { estado: "pendiente" };
    }
    if ((p.renderReparaciones || 0) < 2) {
        const errores = [String(error || "").slice(-1200)];
        const reparada = await reparar(env, fs, p, errores);
        const progreso = avance(p, { cerrar: { rol: "render", estado: "error", detalle: errores[0] }, agregar: [...pasosReparacion(reparada, errores), GITHUB("scripts", "Validar de nuevo con los scripts")] });
        await fs.set(`Propuestas/${id}`, { ...reparada, estado: "validando", ejecucion, errores, progreso, renderReparaciones: (p.renderReparaciones || 0) + 1, actualizadaEn: new Date() });
        await despachar(env, "oficina-validar", { ...p, ...reparada, id });
        return { estado: "validando", reintento: true };
    }
    await fs.set(`Propuestas/${id}`, { estado: "error_previa", error: String(error || "").slice(-1500), ejecucion, progreso: avance(p, { cerrar: { rol: "render", estado: "error", detalle: String(error || "").slice(-600) } }), actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "error", "No se pudo generar el video de muestra");
    return { estado: "error_previa" };
}

/** GitHub Actions avisa que pasó a main lo aprobado (o que falló la subida). */
export async function renderListo(env, { id, ok, resultado, commit, error, ejecucion }) {
    const fs = firestore(env);
    const p = await fs.get(`Propuestas/${id}`);
    if (!p) return { error: "no existe" };
    if (ok) {
        const archivo = (ruta) => `https://github.com/${REPO_CONTENIDO}/blob/main/${ruta}`;
        await fs.set(`Propuestas/${id}`, {
            estado: "publicada", publicadaEn: new Date(), commit, ejecucion, actualizadaEn: new Date(),
            progreso: avance(p, { cerrar: { rol: "publicar", estado: "hecho", detalle: `En main de jdt-contenido (commit ${String(commit || "").slice(0, 7)})` } }),
            archivos: { video: archivo(resultado.video), banner: archivo(resultado.banner), guion: archivo(resultado.guion) },
            voz: resultado.voz?.motor === "elevenlabs" ? `ElevenLabs (${resultado.voz.voz})` : "voz local"
        });
        await moverEquipo(fs, "jefe", "libre", "¡Publicada en el repositorio!");
        return { estado: "publicada" };
    }
    await fs.set(`Propuestas/${id}`, { estado: "error_publicar", error: String(error || "").slice(-1500), ejecucion, progreso: avance(p, { cerrar: { rol: "publicar", estado: "error", detalle: String(error || "").slice(-600) } }), actualizadaEn: new Date() });
    await moverEquipo(fs, "jefe", "error", "No se pudo subir al repositorio");
    return { estado: "error_publicar" };
}

/* ============================================
   Cola y vigilante (cron cada 5 minutos)
   ============================================ */
const MIN_COLGADA_PRODUCIENDO = 15;   // el equipo redactando
const MIN_COLGADA_GITHUB = 45;        // validando / previsualizando / publicando en Actions

/** "Producir ahora": solo deja la solicitud; el turno de 5 minutos la atiende en segundo plano. */
export async function solicitarProduccion(env, quien) {
    const fs = firestore(env);
    const actual = (await fs.get("Oficina/produccion")) || {};
    if (actual.enCurso && minutosDesde(actual.enCursoDesde) < MIN_COLGADA_PRODUCIENDO)
        return { encolado: false, enCurso: actual.enCurso, mensaje: "El equipo ya está trabajando en una propuesta. Mira su progreso en la bandeja." };
    await fs.set("Oficina/produccion", { solicitud: { por: quien || "", en: new Date() } });
    return { encolado: true, mensaje: "Listo: el equipo empieza en menos de 5 minutos. Verás el progreso de cada agente en la bandeja." };
}

/** Turno de 5 minutos: libera lo que quedó colgado y atiende la solicitud manual si la hay. */
export async function atender(env) {
    const fs = firestore(env);
    const resumen = { colgadas: [], agentesLiberados: 0 };
    const ahora = new Date();

    // 1) Vigilante: propuestas que no avanzan.
    const limites = { produciendo: MIN_COLGADA_PRODUCIENDO, validando: MIN_COLGADA_GITHUB, previsualizando: MIN_COLGADA_GITHUB, publicando: MIN_COLGADA_GITHUB };
    for (const [est, min] of Object.entries(limites)) {
        const lista = await fs.where("Propuestas", "estado", est, 20).catch(() => []);
        for (const p of lista) {
            if (minutosDesde(p.actualizadaEn || p.creadaEn) < min) continue;
            const motivo = est === "produciendo"
                ? `El equipo no avanzó en ${min} minutos (probablemente se agotó el tiempo del worker o la cuota de los modelos).`
                : `GitHub Actions no respondió en ${min} minutos. Revisa la pestaña Actions de jdt-contenido y que OFICINA_SECRETO sea igual en GitHub y Cloudflare.`;
            const progreso = (Array.isArray(p.progreso) ? p.progreso : []).map(x => x.estado === "trabajando" ? { ...x, estado: "error", fin: ahora.toISOString(), detalle: motivo } : x);
            const nuevo = est === "publicando" ? "error_publicar" : est === "previsualizando" ? "error_previa" : "error";
            await fs.set(`Propuestas/${p.id}`, { estado: nuevo, error: motivo, progreso, actualizadaEn: ahora }).catch(() => {});
            resumen.colgadas.push(p.id);
        }
    }

    // 2) Agentes que se quedaron "trabajando" sin una producción viva, o con un error de hace más de 30 minutos.
    const prod = (await fs.get("Oficina/produccion")) || {};
    const viva = prod.enCurso && minutosDesde(prod.enCursoDesde) < MIN_COLGADA_PRODUCIENDO;
    if (prod.enCurso && !viva) await fs.set("Oficina/produccion", { enCurso: "" }).catch(() => {});
    if (!viva) {
        const agentes = await fs.list("Agentes").catch(() => []);
        const cambios = agentes
            .filter(a => (a.estado === "trabajando" && minutosDesde(a.actualizadoEn) >= 10) || (a.estado === "error" && minutosDesde(a.actualizadoEn) >= 30))
            .map(a => ({ ruta: `Agentes/${a.id}`, datos: { estado: "libre", burbuja: "", actualizadoEn: ahora } }));
        if (cambios.length) { await fs.lote(cambios).catch(() => {}); resumen.agentesLiberados = cambios.length; }
    }

    // 3) Solicitud manual pendiente.
    if (prod.solicitud?.en && !viva) {
        await fs.set("Oficina/produccion", { solicitud: null });
        resumen.produccion = await producir(env, { forzar: true, motivo: `manual: ${prod.solicitud.por || "admin"}` });
    }
    return resumen;
}

/* ============================================
   Internos
   ============================================ */
/** Cierra el paso externo abierto (GitHub) y agrega los nuevos. Devuelve el arreglo de progreso actualizado. */
function avance(p, { cerrar, agregar = [] }) {
    const lista = Array.isArray(p.progreso) ? p.progreso.map(x => ({ ...x })) : [];
    const ahora = new Date().toISOString();
    if (cerrar) {
        const x = [...lista].reverse().find(q => q.estado === "trabajando" && (!cerrar.rol || q.rol === cerrar.rol));
        if (x) Object.assign(x, { estado: cerrar.estado, fin: ahora, detalle: recortar(cerrar.detalle || "", 800) });
    }
    for (const n of agregar) lista.push({ inicio: ahora, ...n, ...(n.estado && n.estado !== "trabajando" ? { fin: ahora } : { estado: "trabajando" }) });
    return lista.slice(-40);
}
const GITHUB = (rol, paso) => ({ rol, agente: "GitHub", paso });
async function reparar(env, fs, p, errores) {
    const equipo = await cargarEquipo(fs);
    const config = (await fs.get("Oficina/config")) || {};
    const lista = errores.map(e => `- ${e}`).join("\n");
    const delBanner = errores.some(e => /^(banner|caption_banner)/.test(e));
    const delGuion = errores.some(e => !/^(banner|caption_banner)/.test(e));
    const salida = { _modelos: {} };
    const llamar = async (rol, sistema, pedido) => {
        const ag = equipo[rol];
        salida._agentes = { ...(salida._agentes || {}), [rol]: ag?.nombre || rol };
        const r = await chatConCadena(env, {
            modelos: cadena(ag).map(id => ({ id, limiteDia: limiteDe(config, id) })),
            sistema: `${ag?.prompt || ""}\n\n${sistema}`.trim(), mensajes: [{ role: "user", content: pedido }], json: true
        });
        salida._modelos[rol] = r.modelo;
        return leerJSON(r.texto);
    };
    if (delGuion) {
        await moverEquipo(fs, "guionista", "trabajando", "Corrigiendo errores del render…");
        const r = await llamar("guionista", `${FORMATO_GUION}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
            `Los scripts de render rechazaron esta pieza. Corrige SOLO lo necesario y devuelve el JSON completo {"guion": {...}, "caption": "..."}.\nErrores:\n${lista}\n\nPieza actual: ${JSON.stringify({ guion: p.guion, caption: p.caption })}`);
        salida.guion = r.guion || r; if (r.caption) salida.caption = r.caption;
        await moverEquipo(fs, "guionista", "libre", "Errores corregidos");
    }
    if (delBanner) {
        await moverEquipo(fs, "disenador", "trabajando", "Corrigiendo el banner…");
        const r = await llamar("disenador", `${FORMATO_BANNER}\n\n${REGLAS_CAPTION}\nRespondes SOLO JSON.`,
            `El script rechazó este banner. Corrige SOLO lo necesario y devuelve {"banner": {...}, "caption_banner": "..."}.\nErrores:\n${lista}\n\nBanner actual: ${JSON.stringify({ banner: p.banner, caption_banner: p.caption_banner })}`);
        salida.banner = r.banner || r; if (r.caption_banner) salida.caption_banner = r.caption_banner;
        await moverEquipo(fs, "disenador", "libre", "Banner corregido");
    }
    return salida;
}

/** Pasos de progreso de una reparación (y quita los campos internos de la salida). */
function pasosReparacion(reparada, errores) {
    const modelos = reparada._modelos || {}, nombres = reparada._agentes || {};
    delete reparada._modelos; delete reparada._agentes;
    return Object.keys(modelos).map(rol => ({
        rol, agente: nombres[rol] || rol, estado: "hecho", modelo: modelos[rol],
        paso: rol === "disenador" ? "Corregir el banner según los scripts" : "Corregir el guion según los scripts",
        detalle: recortar(errores.join(" · "), 500)
    }));
}

async function cargarEquipo(fs) {
    const agentes = (await fs.list("Agentes").catch(() => [])).filter(a => a.activo !== false);
    const por = (id, rol) => agentes.find(a => a.id === id) || agentes.find(a => (a.rol || "").toLowerCase().includes(rol));
    return {
        jefe: agentes.find(a => a.esJefe) || por("jefe", "jef"),
        investigador: por("investigador", "investig"),
        guionista: por("guionista", "guion"),
        disenador: por("disenador", "diseñ"),
        revisor: por("revisor", "revis")
    };
}

async function moverEquipo(fs, rol, estado, burbuja) {
    const equipo = await cargarEquipo(fs);
    if (equipo[rol]) await fs.set(`Agentes/${equipo[rol].id}`, { estado, burbuja, actualizadoEn: new Date() }).catch(() => {});
}

async function contexto(fs) {
    const texto = (r) => r.ok ? r.text() : "";
    const [temas, historial, mezcla, leccionesRepo, hn, devto, lecciones, cola] = await Promise.all([
        fetch(RAW + "oficina/temas_jdt.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "historial.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "mezcla_estado.json").then(r => r.ok ? r.json() : []).catch(() => []),
        fetch(RAW + "lecciones.md").then(texto).catch(() => ""),
        fetch("https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=20").then(r => r.json()).catch(() => ({ hits: [] })),
        fetch("https://dev.to/api/articles?top=1&per_page=12", { headers: { "User-Agent": "jdt-oficina" } }).then(r => r.json()).catch(() => []),
        fs.list("OficinaLecciones", { orden: "fecha desc", limite: 8 }).catch(() => []),
        fs.where("Propuestas", "estado", "pendiente", 10).catch(() => [])
    ]);
    const ultimaVez = Object.fromEntries((historial || []).map(h => [h.url, h.fecha || ""]));
    const enCola = cola.map(p => p.tema?.url).filter(Boolean);
    return {
        temas: (temas || []).filter(t => !enCola.includes(t.url)).sort((a, b) => (ultimaVez[a.url] || "").localeCompare(ultimaVez[b.url] || "")),
        mezcla: Array.isArray(mezcla) ? mezcla : [],
        enCola: cola.map(p => p.tema?.titulo).filter(Boolean),
        tendencias: [
            ...(hn.hits || []).map(h => ({ titulo: h.title, url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}` })),
            ...(Array.isArray(devto) ? devto : []).map(a => ({ titulo: a.title, url: a.url }))
        ].slice(0, 25),
        lecciones: [
            ...lecciones.map(l => `«${l.texto}»`),
            ...String(leccionesRepo).split("\n").filter(l => /^\s*-\s/.test(l)).slice(-6).map(l => l.replace(/^\s*-\s*/, ""))
        ].join(" · ").slice(0, 2500)
    };
}

export function tipoDeHoy(registros) {
    const recientes = (registros || []).slice(-10);
    const total = recientes.length + 1;
    let mejor = "util", deficit = -Infinity;
    for (const [tipo, { meta }] of Object.entries(MEZCLA)) {
        const d = meta * total - recientes.filter(r => r.tipo === tipo).length;
        if (d > deficit) { deficit = d; mejor = tipo; }
    }
    return mejor;
}

async function despachar(env, evento, propuesta) {
    if (!env.GITHUB_TOKEN) throw new Error("Falta el secreto GITHUB_TOKEN en el worker (permiso Contents: read/write en jdt-contenido)");
    const limpia = JSON.parse(JSON.stringify(propuesta, (k, v) => (["revision", "errores", "creadaEn", "actualizadaEn", "aprobadaEn", "listaEn", "error"].includes(k) ? undefined : v)));
    const r = await fetch(`https://api.github.com/repos/${REPO_CONTENIDO}/dispatches`, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "jdt-oficina", "Content-Type": "application/json" },
        body: JSON.stringify({ event_type: evento, client_payload: { propuesta: limpia } })
    });
    if (!r.ok) throw new Error(`GitHub no aceptó el envío (${r.status}): ${(await r.text()).slice(0, 200)}`);
}

export function leerJSON(texto) {
    const limpio = String(texto).replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { return JSON.parse(limpio); } catch { /* buscar el primer objeto */ }
    const m = limpio.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("El modelo no devolvió JSON");
    return JSON.parse(m[0]);
}

/** La cadena del agente y, al final, los respaldos de otros proveedores que no tenga (máx. 6). */
function cadena(ag) {
    const propia = ag?.modelos?.length ? ag.modelos : [];
    return [...new Set([...propia, ...MODELOS_RESPALDO])].slice(0, 6);
}

function limiteDe(config, id) {
    return (config.modelos || []).find(m => m.id === id)?.limiteDia || 0;
}
const diaBogota = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const minutosDesde = (f) => { const t = f ? new Date(f).getTime() : NaN; return Number.isFinite(t) ? (Date.now() - t) / 60000 : Infinity; };
const recortar = (t, n) => { t = String(t || ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const slug = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
function conEstado(msg, status) { const e = new Error(msg); e.status = status; return e; }
