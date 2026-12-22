/* Informe de inspección de una pieza renderizada (lo genera inspeccion.py en jdt-contenido y llega en meta.json).
 * Aquí solo se sanea lo que llega de GitHub y se convierte en texto para los agentes. Funciones puras. */

const txt = (v, n) => String(v ?? "").slice(0, n);
const lista = (v, n, m) => (Array.isArray(v) ? v : []).slice(0, n).map(x => txt(x, m)).filter(Boolean);

/** Datos seguros para guardar en Firestore y mostrar en la página (nunca confía en lo que llega). */
export function normalizarInforme(inf, raw = () => "") {
    if (!inf || typeof inf !== "object") return null;
    const a = inf.audio && typeof inf.audio === "object" ? inf.audio : {};
    const num = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
    return {
        resumen: txt(inf.resumen, 3500),
        graves: lista(inf.graves, 8, 300),
        avisos: lista(inf.avisos, 12, 300),
        hoja: /^borradores\/[\w.-]+\.hoja\.jpg$/.test(String(inf.hoja || "")) ? raw(inf.hoja) : "",
        revision: /^borradores\/[\w.-]+\.revision\.jpg$/.test(String(inf.revision || "")) ? raw(inf.revision) : "",
        coincide: num(inf.coincide_con_guion),
        audio: { duracion: num(a.duracion_s), palabrasPorMin: num(a.palabras_por_min), pausas: num(a.pausas), pausaMayor: num(a.pausa_mas_larga_s),
            tonoSt: num(a.tono?.variacion_st) }
    };
}

/** Lo que se les pasa a Tomás, Sofi o el desarrollador cuando trabajan sobre una pieza ya renderizada. */
export function textoInforme(inf) {
    if (!inf?.resumen) return "";
    return inf.resumen;
}

/** ¿Hay fallos objetivos (sin audio, voz cortada, voz que no dice el guion)? Los avisos solo informan. */
export const tieneGraves = (inf) => !!inf?.graves?.length;
