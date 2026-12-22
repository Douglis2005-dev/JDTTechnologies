/**
 * Fila de reintentos: varias piezas en error se retoman una tras otra, sin que haya que volver a pulsar «Reintentar».
 *
 * La oficina arma una pieza a la vez, así que las demás esperan aquí (Oficina/produccion.fila = [ids]). El turno de cada minuto
 * toma la primera cuando el equipo queda libre. Si una vuelve a caerse por cuota, regresa al final de la fila y todo espera un
 * rato (filaEspera), cada vez más largo, hasta que haya cupo. La fila nunca borra una pieza ni publica nada.
 *
 * Orden de prioridad del turno: lo que está en curso, «Producir ahora», tus rechazos, el horario y después la fila.
 */
import { esErrorDeCuota, agotadoHasta, leerEstado } from "./cuotas.js";

export const MAX_VUELTAS_FILA = 8;                  // veces que una pieza vuelve a la fila por cuota (alcanza para pasar al día siguiente)
const ESPERAS_MIN = [20, 40, 80, 160, 180];         // minutos de espera tras cada caída por cuota
const ESTADOS_FILA = ["error", "error_previa"];     // «error_publicar» no: subir al repositorio se vuelve a pedir pieza por pieza
const PAUSA_GITHUB_MS = 2 * 60000;                  // entre piezas que solo van a GitHub, para no lanzar todas a la vez

/** ¿Se puede retomar? Necesita la etapa en la que quedó, o el guion y el banner ya hechos. */
export const puedeIrEnFila = (p) => !!p && p.clase !== "cambio" && ESTADOS_FILA.includes(p.estado) && !p.esperaIT && !!(p.etapa || (p.guion && p.banner));

const marca = (id, datos) => ({ ruta: `Propuestas/${id}`, datos });

/** Pone en la fila estas piezas (en orden, sin repetir). */
export async function ponerEnFila(fs, piezas, quien = "") {
    const prod = (await fs.get("Oficina/produccion")) || {}, fila = [...(prod.fila || [])];
    const nuevas = piezas.filter(p => puedeIrEnFila(p) && !fila.includes(p.id));
    if (!nuevas.length) return { agregadas: 0, total: fila.length };
    fila.push(...nuevas.map(p => p.id));
    await fs.lote([
        ...nuevas.map(p => marca(p.id, { enFila: true, vueltasFila: 0, reintentadaPor: quien })),
        // Si lo pides tú, no se espera la pausa de una caída anterior.
        { ruta: "Oficina/produccion", datos: { fila, filaEspera: null } }
    ]);
    return { agregadas: nuevas.length, total: fila.length };
}

/** «Reintentar todas»: las piezas en error que se pueden retomar, la más vieja primero. */
export async function reintentarTodas(fs, listar, quien = "") {
    const t = (f) => new Date(f || 0).getTime() || 0;
    const piezas = (await listar(ESTADOS_FILA)).filter(puedeIrEnFila).sort((a, b) => t(a.creadaEn) - t(b.creadaEn));
    const r = await ponerEnFila(fs, piezas, quien);
    return { ...r, mensaje: r.agregadas ? `Listo: ${r.agregadas === 1 ? "1 pieza quedó" : r.agregadas + " piezas quedaron"} en la fila. El equipo las retoma una tras otra.` : r.total ? "Las piezas en error ya estaban en la fila." : "No hay piezas en error que se puedan retomar." };
}

/** Saca todo de la fila; las piezas siguen en error, tal como estaban. La que ya está en curso no se toca. */
export async function vaciarFila(fs) {
    const fila = ((await fs.get("Oficina/produccion")) || {}).fila || [];
    const vivas = (await Promise.all(fila.map(id => fs.get(`Propuestas/${id}`).catch(() => null)))).filter(Boolean);
    await fs.lote([...vivas.map(p => marca(p.id, { enFila: false })), { ruta: "Oficina/produccion", datos: { fila: [], filaEspera: null } }]);
    return { sacadas: fila.length, mensaje: "La fila quedó vacía. Las piezas siguen en la bandeja." };
}

/** Cuándo volver a intentar tras una caída por cuota: la pausa crece y, si TODO el catálogo está agotado, espera al primero que vuelva. */
export function esperaDeFila(vueltas, { cuotas = {}, catalogo = [] } = {}, ahora = Date.now()) {
    const pausa = ahora + ESPERAS_MIN[Math.min(Math.max(vueltas, 1), ESPERAS_MIN.length) - 1] * 60000;
    const agotados = catalogo.map(m => agotadoHasta(cuotas, m.id));
    if (!agotados.length || agotados.some(x => !x)) return new Date(pausa);
    const primero = Math.min(...agotados.map(x => x.getTime()));
    return new Date(Math.min(Math.max(primero + 60000, ahora + 5 * 60000), ahora + 12 * 3600000));
}

/** Una pieza que venía de la fila se cayó. Por cuota: vuelve al final y la fila espera. Por otra cosa: se queda en error para que la veas. */
export async function devolverAFila(fs, p, error) {
    if (!p?.deFila) return null;
    const vueltas = (p.vueltasFila || 0) + 1, prod = (await fs.get("Oficina/produccion")) || {};
    if (!esErrorDeCuota(error) || vueltas > MAX_VUELTAS_FILA) {
        await fs.set(`Propuestas/${p.id}`, { deFila: false, enFila: false });
        return { fuera: true };
    }
    const espera = esperaDeFila(vueltas, await leerEstado(fs).catch(() => ({})));
    await fs.lote([
        marca(p.id, { enFila: true, deFila: false, vueltasFila: vueltas }),
        { ruta: "Oficina/produccion", datos: { fila: [...(prod.fila || []).filter(id => id !== p.id), p.id], filaEspera: espera } }
    ]);
    return { vuelta: vueltas, hasta: espera };
}

/** El equipo está libre: retoma la primera de la fila. `reintentar(id)` es el mismo «Reintentar» del botón. */
export async function tomarDeFila(fs, prod, reintentar) {
    const fila = [...(prod?.fila || [])];
    if (!fila.length) return null;
    if (prod.filaEspera && new Date(prod.filaEspera).getTime() > Date.now()) return { esperando: prod.filaEspera };
    let p = null;
    while (fila.length && !p) {                      // las que ya borraste, aprobaste o rechazaste se saltan
        const x = await fs.get(`Propuestas/${fila.shift()}`).catch(() => null);
        if (puedeIrEnFila(x) && x.enFila) p = x;
    }
    if (!p) { await fs.set("Oficina/produccion", { fila, filaEspera: null }); return { nada: true }; }
    // Primero se saca de la fila y después se retoma: si algo falla en medio, la pieza queda en error y no se repite sin fin.
    await fs.lote([marca(p.id, { enFila: false, deFila: true }), { ruta: "Oficina/produccion", datos: { fila, filaEspera: null } }]);
    try {
        const r = await reintentar(p.id);
        if (r?.estado !== "produciendo" && fila.length) await fs.set("Oficina/produccion", { filaEspera: new Date(Date.now() + PAUSA_GITHUB_MS) });
        return { tomada: p.id, quedan: fila.length, estado: r?.estado };
    } catch (err) {
        await fs.set(`Propuestas/${p.id}`, { deFila: false });
        return { error: err.message, pieza: p.id };
    }
}
