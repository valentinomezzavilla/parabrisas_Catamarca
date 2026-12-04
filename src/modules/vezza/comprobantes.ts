import { z } from "zod";

// Comprobantes de pago que VEZZA (quien hizo y mantiene el sistema) le emite al negocio. VEZZA es la fuente: acá se guarda
// una copia por número, tal como llegó. Reglas puras (sin base ni red); el guardado vive en `comprobantes.service.ts`.

/** Todos los comprobantes de VEZZA llevan el punto de venta 0001. Un número con otra forma no se guarda. */
export const NUMERO_COMPROBANTE = /^0001-\d{8}$/;

/** Un comprobante tal como lo manda `GET /api/sistema-comprobantes`. */
export interface ComprobanteRecibido {
  numero: string;
  emitidoEn: string;
  anulado: boolean;
  anuladoEn: string | null;
  motivoAnulacion: string | null;
  actualizadoEn: string;
  datos: Record<string, unknown>;
}

/** Lo que ya está guardado de un comprobante, para decidir qué puede cambiar. */
export interface ComprobanteGuardado {
  anulado: boolean;
  anuladoEn: string | null;
  motivoAnulacion: string | null;
}

const comoTexto = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * Valida un comprobante que llegó de VEZZA. Devuelve `null` si no tiene el número esperado o si le falta su contenido:
 * se descarta ese solo, el resto de la página se sigue guardando.
 */
export function leerComprobante(crudo: unknown): ComprobanteRecibido | null {
  if (typeof crudo !== "object" || crudo === null) return null;
  const c = crudo as Record<string, unknown>;
  if (typeof c.numero !== "string" || !NUMERO_COMPROBANTE.test(c.numero)) return null;
  if (typeof c.datos !== "object" || c.datos === null || Array.isArray(c.datos)) return null;
  return {
    numero: c.numero,
    emitidoEn: String(c.emitido_en ?? ""),
    anulado: Boolean(c.anulado),
    anuladoEn: comoTexto(c.anulado_en),
    motivoAnulacion: comoTexto(c.motivo_anulacion),
    actualizadoEn: String(c.actualizado_en ?? ""),
    datos: c.datos as Record<string, unknown>,
  };
}

/**
 * Qué cambia cuando VEZZA manda de nuevo un comprobante que ya se tiene: **solo puede pasar a anulado**. Un anulado nunca vuelve
 * a vigente (aunque llegue un aviso viejo) y el contenido (`datos`) no se toca nunca: es la foto del momento de emitirlo.
 */
export function fusionar(actual: ComprobanteGuardado, nuevo: ComprobanteRecibido) {
  return {
    anulado: actual.anulado || nuevo.anulado,
    anuladoEn: actual.anuladoEn ?? nuevo.anuladoEn,
    motivoAnulacion: actual.motivoAnulacion ?? nuevo.motivoAnulacion,
    actualizadoEn: nuevo.actualizadoEn,
  };
}

/** La foto del contenido. Todo opcional: se muestra lo que haya y un dato raro no rompe la página. */
const datosSchema = z.object({
  fecha: z.string().nullish(),
  concepto: z.string().nullish(),
  monto: z.union([z.string(), z.number()]).nullish(),
  moneda: z.string().nullish(),
  medio: z.string().nullish(),
  cliente: z.object({ nombre: z.string().nullish() }).nullish(),
  emisor: z.object({ nombre: z.string().nullish(), cuit: z.string().nullish(), contacto: z.string().nullish() }).nullish(),
  periodo: z.object({ desde: z.string(), hasta: z.string() }).nullish(),
  leyenda: z.string().nullish(),
});

export interface FilaComprobante {
  numero: string;
  anulado: boolean;
  anuladoEn: string | null;
  motivoAnulacion: string | null;
  datos: unknown;
}

/** Una línea de la lista de comprobantes. */
export interface ResumenComprobante {
  numero: string;
  fecha: string | null;
  concepto: string;
  monto: string;
  moneda: string;
  anulado: boolean;
  motivoAnulacion: string | null;
}

/** El comprobante completo, para mostrarlo e imprimirlo. */
export interface DetalleComprobante extends ResumenComprobante {
  anuladoEn: string | null;
  cliente: string | null;
  medio: string | null;
  periodo: { desde: string; hasta: string } | null;
  emisor: { nombre: string; cuit: string | null; contacto: string | null };
  leyenda: string;
}

export const LEYENDA_COMPROBANTE = "Comprobante no válido como factura";

function leerDatos(datos: unknown) {
  const r = datosSchema.safeParse(datos);
  return r.success ? r.data : {};
}

export function resumirComprobante(f: FilaComprobante): ResumenComprobante {
  const d = leerDatos(f.datos);
  return {
    numero: f.numero,
    fecha: d.fecha ?? null,
    concepto: d.concepto ?? "",
    monto: d.monto === undefined || d.monto === null ? "" : String(d.monto),
    moneda: d.moneda ?? "ARS",
    anulado: f.anulado,
    motivoAnulacion: f.motivoAnulacion,
  };
}

export function detallarComprobante(f: FilaComprobante): DetalleComprobante {
  const d = leerDatos(f.datos);
  return {
    ...resumirComprobante(f),
    anuladoEn: f.anuladoEn,
    cliente: d.cliente?.nombre ?? null,
    medio: d.medio ?? null,
    periodo: d.periodo ?? null,
    emisor: { nombre: d.emisor?.nombre ?? "VEZZA", cuit: d.emisor?.cuit ?? null, contacto: d.emisor?.contacto ?? null },
    leyenda: d.leyenda ?? LEYENDA_COMPROBANTE,
  };
}
