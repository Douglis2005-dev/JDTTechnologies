/* JDT Estudio: la receta con la que Lia arma el Reel sin escribir código. Lia llena una ficha por escena (personajes, un
 * componente del KIT o los dos) y jdt-contenido (estudio.py) arregla lo mecánico, dibuja, mueve las bocas y pone sonidos.
 * Guía completa: jdt-contenido/hyperframes/ESTUDIO.md. El catálogo es copia de jdt-contenido/hyperframes/catalogo.json.
 * Funciones puras: el worker las usa y se prueban sin red. */

/** componente: [para qué sirve, datos de ejemplo (JSON)] */
export const CATALOGO = {
    "telefono": ["celular con una lista; una fila se toca y cambia de estado", "{\"app\":\"Pedidos\",\"filas\":[[\"Pedido de Ana\",\"Pendiente\"],[\"Pedido de Luis\",\"Pendiente\"],[\"Pedido de Sara\",\"ok:Entregado\"]],\"toca\":1,\"queda\":\"Entregado\"}"],
    "chat": ["alguien pregunta y el sistema contesta", "{\"pregunta\":\"¿En qué va mi pedido?\",\"respuesta\":[\"Va en camino.\",\"Llega hoy en la tarde.\"]}"],
    "buscador": ["se escribe una búsqueda y sale el resultado", "{\"consulta\":\"¿Quién me debe?\",\"resultado\":\"Clientes *pendientes*\"}"],
    "notificacion": ["aviso que llega al celular", "{\"titulo\":\"Pago recibido\",\"texto\":\"Ana ya pagó su pedido\"}"],
    "tareas": ["se pide algo y el sistema arma el plan y lo va marcando", "{\"pedido\":\"Organiza mis entregas\",\"titulo\":\"Entregas de *hoy*\",\"items\":[\"Revisar pedidos\",\"Asignar ruta\",\"Avisar al cliente\"]}"],
    "progreso": ["barra que avanza y tacha tareas", "{\"titulo\":\"Manos a la *obra*\",\"items\":[\"Pedidos al día\",\"Facturas listas\",\"Clientes avisados\"]}"],
    "segmentos": ["pasos de un proceso que se encienden", "{\"pasos\":[\"Pedido\",\"En camino\",\"Entregado\"]}"],
    "flujo": ["sistemas conectados que se pasan información", "{\"nodos\":[[\"Formulario\",\"documento\"],[\"IA\",\"engranaje\"],[\"WhatsApp\",\"chat\"]],\"cubo\":\"JDT\"}"],
    "kanban": ["tablero de ventas: una tarjeta avanza de columna", "{\"cubo\":\"CRM\",\"columnas\":[[\"Nuevos\",[[\"Café Norte\",\"\"],[\"Ana Paredes\",\"\"]]],[\"En charla\",[[\"Grupo Andes\",\"\"]]],[\"Vendido\",[[\"Lucía Méndez\",\"\"]]]]}"],
    "documentos": ["facturas, inventario y registros unidos en un ERP", "{\"cubo\":\"ERP\"}"],
    "pantallas": ["la app y la página web, juntas", "{\"app\":\"Tu app\",\"web\":\"Tu página\"}"],
    "confirmado": ["tarjeta de un cliente con su check", "{\"nombre\":\"Ana Paredes\",\"texto\":\"Venta confirmada\"}"],
    "cubo": ["un sistema (CRM, ERP, APP) como cubo 3D", "{\"texto\":\"APP\",\"tono\":\"oro\",\"entrada\":\"gira\"}"],
    "anillo": ["panel con un anillo que se llena, barras y check", "{\"etiqueta\":\"Todo al día\"}"],
    "carrusel": ["funciones que pasan una por una", "{\"items\":[[\"Pagos\",\"moneda\"],[\"Reportes\",\"documento\"],[\"Clientes\",\"usuario\"]]}"],
    "menu3d": ["menú de opciones en 3D", "{\"items\":[[\"Pedidos\",\"carrito\"],[\"Reportes\",\"grafica\"],[\"Clientes\",\"usuario\"]],\"titulo\":\"Tu *app*\"}"],
    "terminal": ["el sistema trabajando solo (procesos)", "{\"comando\":\"ordenar pedidos\",\"logs\":[\"Leyendo mensajes\",\"Creando pedidos\",\"Avisando al cliente\"]}"],
    "teclado": ["alguien escribe un mensaje", "{\"texto\":\"Pedido listo\"}"],
    "descarga": ["algo se instala o se carga y queda listo", "{\"etiqueta\":\"Instalando\",\"listo\":\"¡Lista!\",\"boton\":\"Abrir\"}"],
    "despiece": ["las capas de un sistema que se separan", "{\"capas\":[[\"Datos\",\"datos\"],[\"Lógica\",\"engranaje\"],[\"Tu *app*\",\"telefono\"]]}"],
    "planos": ["algo que se diseña a la medida (planos con cotas)", "{\"texto\":\"Tu *app*\",\"ic\":\"telefono\"}"],
    "notas": ["desorden: papeles y notas volando", "{\"palabras\":[\"Debe\",\"¿Pagó?\",\"Fiado\",\"Llamar\",\"Pendiente\"]}"],
    "caen": ["cosas que caen y quedan guardadas en un solo lugar", "{\"items\":[\"documento\",\"moneda\",\"chat\"],\"etiqueta\":\"Pedido\"}"],
    "mapa": ["ruta hasta el cliente en una ciudad", "{\"destino\":\"Tu *cliente*\",\"detalle\":\"En camino\"}"],
    "repartidor": ["domicilio en moto", "{\"texto\":\"A *domicilio*\"}"],
    "pines": ["varias sedes o locales en el mapa", "{\"lugares\":[[\"Sede Norte\",\"\"],[\"Sede Sur\",\"\"]]}"],
    "globo": ["conexión con cualquier lugar", "{}"],
    "radial": ["todo lo que hace el sistema, alrededor de un centro", "{\"palabras\":[\"vende\",\"cobra\",\"agenda\",\"avisa\"]}"],
    "orbitas": ["verbos que giran alrededor del logo", "{\"anillos\":[[\"imagina\",\"diseña\"],[\"construye\",\"prueba\"]]}"],
    "bombilla": ["nace una idea", "{\"texto\":\"De la *idea* a la realidad\"}"],
    "boton": ["un botón que alguien presiona", "{\"texto\":\"Pídela ya\"}"],
    "diana": ["un toque y listo", "{\"palabra\":\"TOCA\",\"despues\":\"LISTO\",\"ic\":\"telefono\"}"],
    "edificios": ["barras que crecen (solo cifras que diga la voz)", "{\"valores\":[12,25,41],\"etiquetas\":[\"Ene\",\"Feb\",\"Mar\"]}"],
    "contador": ["un número grande que sube (solo si lo dice la voz)", "{\"hasta\":24,\"sufijo\":\" horas\"}"],
    "frase": ["una frase grande como único elemento", "{\"texto\":\"¿Y si pudieras *imaginarlo*?\"}"],
    "gigante": ["una palabra gigante y otra encima", "{\"fondoTexto\":\"Imagínalo\",\"encima\":\"nosotros lo *construimos*\"}"],
    "heroe": ["palabras gigantes con un celular en medio", "{\"palabras\":[\"TU\",\"APP\",\"A\",\"MEDIDA\"]}"],
    "revelado": ["el logo aparece con luz", "{\"texto\":\"JDT *TECHNOLOGICS*\"}"]
};
export const COMPONENTES_ESTUDIO = Object.keys(CATALOGO);
export const PERSONAJES = ["leo", "dani", "vale", "nico"];
const plano = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const NOMBRES = { personajes: "personajes", kit: "componentes del KIT", ambos: "personajes con componentes del KIT" };

/** Nombre del componente de una ficha: acepta "chat", {"componente":"chat"} o {"chat":{...}}. */
export function componenteDe(ficha) {
    let k = ficha?.kit;
    if (Array.isArray(k)) k = k[0];
    if (!k) return "";
    const crudo = typeof k === "string" ? k : k.componente || k.nombre || (Object.keys(k).length === 1 ? Object.keys(k)[0] : "");
    const n = plano(crudo).replace(/^kit\./, "");
    return COMPONENTES_ESTUDIO.find(c => c.toLowerCase() === n) || n;
}
const gente = (ficha) => (Array.isArray(ficha?.personajes) ? ficha.personajes : ficha?.personajes ? [ficha.personajes] : []);
const quien = (p) => plano(typeof p === "string" ? p : p?.quien || p?.nombre || p?.personaje);

/** Lee {"estudio":{"escenas":[...]}} (o {"escenas":[...]}). Lo mecánico lo arregla jdt-contenido: aquí solo se pide lo que falta. */
export function normalizarReceta(r, guion) {
    let e = r?.estudio ?? r;
    if (Array.isArray(e)) e = { escenas: e };
    const originales = Array.isArray(guion?.escenas) ? guion.escenas : [];
    const n = originales.filter(x => x?.tipo !== "cierre").length;
    let fichas = Array.isArray(e?.escenas) ? e.escenas.filter(x => x && typeof x === "object") : [];
    if (!fichas.length) return { error: 'falta la receta: devuelve {"estudio": {"escenas": [una ficha por escena]}}' };
    if (fichas.length > n) fichas = fichas.slice(0, n);          // casi siempre es la ficha del cierre, que lo pone el sistema
    if (fichas.length < n) return { error: `la receta trae ${fichas.length} fichas y el guion tiene ${n} escenas antes del cierre: escribe una ficha por cada una, en el mismo orden` };
    const vacia = fichas.findIndex(f => !gente(f).length && !componenteDe(f));
    if (vacia >= 0) return { error: `la ficha ${vacia + 1} no muestra nada: ponle "personajes", "kit" o los dos` };
    const raro = fichas.map(componenteDe).find(c => c && !CATALOGO[c]);
    if (raro) return { error: `el componente «${raro}» no existe; usa uno de: ${COMPONENTES_ESTUDIO.join(", ")}` };
    return { escenas: originales.map(o => (o?.tipo === "cierre" ? o : { ...o, tipo: "hyperframes" })), estudio: { escenas: fichas } };
}

/** personajes, kit o ambos: qué usa el video en total. */
export function modoReceta(estudio) {
    const es = estudio?.escenas || [];
    const p = es.some(f => gente(f).length), k = es.some(f => componenteDe(f));
    return p && k ? "ambos" : k ? "kit" : "personajes";
}
/** Lo que se guarda de este video para que los próximos sean distintos. */
export function huellaReceta(estudio) {
    const es = estudio?.escenas || [];
    return {
        componentes: [...new Set(es.map(componenteDe).filter(Boolean))],
        transiciones: es.map(f => plano(f.corte)).filter(Boolean),
        claro: es.some(f => ["flujo", "kanban", "documentos", "pantallas", "confirmado", "cubo"].includes(componenteDe(f)) && !gente(f).length),
        modo: modoReceta(estudio),
        protagonista: quien(es.flatMap(gente)[0]) || ""
    };
}
/** Sugerencias de variedad: qué componentes llevan más tiempo sin salir y cuáles acaban de salir. No obliga a usar el KIT. */
export function directivaReceta(sel, recientes = []) {
    if (!sel) return "";
    const enCatalogo = (l) => (l || []).filter(c => CATALOGO[c]);
    const previos = recientes.filter(r => r?.modo), ultimo = previos.at(-1);
    const repetido = previos.length > 1 && previos.at(-2).modo === ultimo.modo ? ultimo.modo : "";
    const si = enCatalogo(sel.obligatorios), no = enCatalogo(sel.prohibidos);
    return `
PARA QUE ESTE VIDEO SEA DISTINTO A LOS ÚLTIMOS:
${si.length ? `- Si usas "kit", empieza por estos, que llevan tiempo sin salir: ${si.join(", ")}.\n` : ""}${no.length ? `- No uses (acaban de salir): ${no.join(", ")}.\n` : ""}${ultimo?.protagonista ? `- El último video lo protagonizó ${ultimo.protagonista}: si llevas personajes, abre con otro.\n` : ""}${repetido ? `- Los dos últimos videos fueron de ${NOMBRES[repetido]}: si el tema lo permite, cuenta este de otra manera.\n` : ""}`.trimEnd();
}
export function revisarReceta(estudio, sel) {
    const usados = (estudio?.escenas || []).map(componenteDe).filter(Boolean), errores = [];
    const malos = [...new Set(usados.filter(c => sel?.prohibidos?.includes(c)))];
    if (malos.length) errores.push(`${malos.join(", ")} salió en los últimos videos: cámbialo por otro componente o cuenta esa escena con un personaje`);
    const doble = usados.find((c, i) => usados.indexOf(c) !== i);
    for (const c of copiaDelEjemplo(estudio)) errores.push(`en «${c}» dejaste los datos del ejemplo: escribe los de esta pieza, con palabras de la voz de esa escena`);
    if (doble) errores.push(`«${doble}» sale en dos escenas: cada componente va una sola vez`);
    return errores;
}

/** Componentes cuyos datos son los del ejemplo, sin cambiar nada: el video mostraría textos de otra pieza («Tu cliente · En camino»). */
export function copiaDelEjemplo(estudio) {
    const orden = (v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, orden(v[k])])) : Array.isArray(v) ? v.map(orden) : v);
    return (estudio?.escenas || []).map(f => [componenteDe(f), f?.kit?.datos]).filter(([c, d]) => CATALOGO[c] && d && Object.keys(d).length && JSON.stringify(orden(d)) === JSON.stringify(orden(JSON.parse(CATALOGO[c][1])))).map(([c]) => c);
}

/**
 * Al jefe que revisa una receta: lo que ya comprobó el código no se devuelve. En la primera pieza la rechazó porque «repartidor no
 * está en el catálogo» (sí está) y porque personaje y componente «se superponen» (es el modo de los dos juntos).
 */
export function pedidosValidosReceta(pedidos) {
    const validas = [], descartadas = [];
    for (const p of pedidos || []) {
        const t = plano(p), nombra = COMPONENTES_ESTUDIO.some(c => new RegExp(`\\b${c.toLowerCase()}\\b`).test(t));
        const falso = /super?pos|encim|solap|colision|coordenad|\btop\b|\bpx\b|contraste|legibilidad|tamano de (la )?(letra|fuente)|tipografi/.test(t) ? "la posición, los tamaños y los colores los pone el sistema"
            : nombra && /no (esta|existe|es valid|figura|aparece)|inexistente|invalid|por uno valido|catalogo/.test(t) ? "ese componente sí está en el catálogo" : "";
        if (falso) descartadas.push(`«${String(p).slice(0, 80)}» (${falso})`); else validas.push(p);
    }
    return { validas, descartadas };
}
export const PARA_EL_JEFE = `ESTA ENTREGA ES UNA RECETA DE JDT ESTUDIO Y EL CÓDIGO YA LA COMPROBÓ: todos sus componentes existen, los datos están completos y nada se encima (cuando hay personaje y componente en la misma ficha, el sistema pone el componente arriba y el personaje abajo). NO la devuelvas por eso ni por tamaños, colores o posiciones. Juzga solo la historia: ¿lo que se ve en cada escena corresponde a lo que dice su voz?, ¿el problema se entiende al empezar?, ¿al final se ve la solución o el alivio?`;

export const DEVUELVE_RECETA = `Devuelve {"estudio": {"escenas": [una ficha por escena del guion, sin contar el cierre, en el mismo orden]}}.`;

export const SIS_ANIMADOR_ESTUDIO = `Eres Lia, la animadora de JDT, y diriges el Reel en JDT Estudio. NO escribes código (si en otra parte te hablan de HTML o GSAP, manda esto): llenas una ficha por escena y el Estudio dibuja, mueve las bocas con la voz, pone sonidos, la marca y el cierre.

PASO 1. Lee la voz de cada escena y decide QUÉ se debe ver:
- A una persona (el problema, el estrés, el alivio, una entrega) → "personajes".
- El sistema trabajando (pedidos, cobros, avisos, datos) → "kit".
- Alguien enseñando el sistema → "personajes" y "kit" en la misma ficha: el componente sale arriba y el personaje abajo, señalándolo.
Puedes hacer todo el video con personajes, todo con KIT o mezclar. Elige lo que mejor cuente ESTA pieza, no lo más vistoso.

PASO 2. Llena la ficha. Solo es obligatorio "titulo" y "personajes" o "kit" (o los dos); el resto es opcional:
- "titulo": 2 a 5 palabras, con la clave entre *asteriscos*.
- "corte": cómo entra la escena: iris, barrido, persiana, boton. Úsalo en 2 o 3 escenas, distinto cada vez.
- "sonido": un sonido real de lo que se ve, EN INGLÉS y en 1 a 4 palabras ("cash register", "page turning", "packing tape"). Úsalo en 1 o 2 escenas, solo si el objeto o la acción sale en pantalla. Cortes, globos, avisos, teléfono, teclado y logo ya suenan solos.
Con personajes:
- "personajes": 1 a 3 (con "kit", 1 o 2): {"quien", "acciones": [1 a 4 en orden], "donde": izquierda|centro|derecha, "entra": izquierda|derecha, "habla": false si no mueve la boca}
  Quién: leo (joven, buzo negro), dani (barba, camisa negra), vale (moño y chaqueta crema), nico (buzo amarillo y gorra).
  Acciones: quieto habla saluda presenta contesta contesta_agobio celular celular_feliz agobio celebra señala teclea empaca lleva_caja entrega recibe piensa idea pulgar paz cruza cafe camina enojo sorpresa. "entrega" y "recibe" van juntas, una en cada personaje.
- "lugar": tienda, oficina, bodega, calle · "plano": entero, medio, cerca (la cara) · "camara": acerca, aleja, sigue, fija, tension · "hora": mañana, dia, tarde, noche
- "objetos" sobre la mesa: [{"que": telefono|portatil|taza|caja|planta, "donde", "suena": true}] · "globos": lo que dicen los clientes, hasta 6 frases de máximo 28 letras
- "pantalla": el personaje junto a un celular grande: {"titulo", "pregunta", "respuesta": [...], "pasos": [...]}
Con KIT:
- "kit": {"componente": "nombre", "datos": {...}}. Copia los datos de ejemplo del catálogo y cambia los textos por los de la pieza. Cada componente, una sola vez por video.
- "aviso": {"titulo", "texto"}: un aviso que llega (solo en escenas de KIT sin personajes).

CATÁLOGO DEL KIT (componente: para qué → datos de ejemplo)
${Object.entries(CATALOGO).map(([n, [para, datos]]) => `${n}: ${para} → ${datos}`).join("\n")}
Iconos: moneda grafica campana documento check alerta candado usuario chat rayo nube engranaje escudo reloj carrito calendario lupa tabla telefono datos correo.

PASO 3. Antes de entregar, comprueba:
- La escena 1 muestra el PROBLEMA desde el primer segundo, y al final se ve el alivio o el sistema funcionando.
- Lo que se ve en cada escena es lo que dice SU voz (si habla de datos perdidos, no pongas un mapa de entregas). Los textos del ejemplo se cambian siempre.
- Si abriste con un personaje, que vuelva al final, ya tranquilo o celebrando.
- Cada escena se ve distinta: cambia de personaje, lugar, plano o componente. El protagonista no hace siempre lo mismo.
- En pantalla no hay cifras que la voz no diga, ni promesas de resultado, ni marcas de terceros (salvo Excel, correo y WhatsApp).
- Hay una ficha por escena; el cierre NO lleva ficha.
Si algo queda mal escrito o no cabe, el sistema lo acomoda: concéntrate en que la historia se entienda sin sonido.

EJEMPLO (solo la forma; tu historia sale del guion):
{"estudio": {"escenas": [
{"titulo": "*Llamadas* sin parar", "lugar": "tienda", "hora": "tarde", "camara": "acerca", "personajes": [{"quien": "vale", "acciones": ["empaca", "contesta", "contesta_agobio"]}], "objetos": [{"que": "telefono", "donde": "derecha", "suena": true}], "globos": ["¿En qué va mi pedido?", "¿Ya salió?"]},
{"titulo": "Todo *conectado*", "corte": "iris", "kit": {"componente": "flujo", "datos": {"nodos": [["Pedido", "carrito"], ["IA", "engranaje"], ["WhatsApp", "chat"]], "cubo": "JDT"}}},
{"titulo": "Tu *app* lo muestra", "corte": "barrido", "personajes": [{"quien": "nico", "acciones": ["presenta", "habla"]}], "kit": {"componente": "telefono", "datos": {"app": "Pedidos", "filas": [["Pedido de Ana", "Pendiente"], ["Pedido de Luis", "ok:Entregado"]], "toca": 1, "queda": "Entregado"}}}
]}}
Respondes SOLO JSON: {"estudio": {"escenas": [...]}}.`;
