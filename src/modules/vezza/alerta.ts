import type { CuentaVezza } from "@/lib/vezza";

// Aviso en el inicio cuando se acerca el vencimiento del pago a VEZZA. Reglas puras (sin red); la lectura de la cuenta con su
// caché vive en `alerta.service.ts`.

/** Se avisa cuando faltan este número de días o menos (y también si ya venció). */
export const DIAS_DE_AVISO = 3;

export interface AlertaPago {
  /** "Tu pago a VEZZA vence en 3 días", "vence hoy" o "está vencido". */
  titulo: string;
  plan: string;
  /** Días hasta el vencimiento: 0 es hoy, negativo es que ya venció. */
  dias: number;
  vencimiento: string | null;
  monto: string;
  moneda: string;
  /** Si hay portal al que ir a pagar (el mismo criterio que el botón de la pantalla de cuenta). */
  puedePagar: boolean;
}

/**
 * El plan que hay que pagar primero, si alguno vence en `umbral` días o menos. Solo cuentan los planes activos que se pagan a mano:
 * el que tiene débito automático activo lo cobra VEZZA solo. Si hay varios, el más urgente.
 */
export function alertaDePago(cuenta: CuentaVezza, umbral = DIAS_DE_AVISO): AlertaPago | null {
  const urgentes = cuenta.suscripciones
    .filter((s) => s.estado === "activa" && !s.debito_activo && typeof s.cobro_dias === "number" && Number.isFinite(s.cobro_dias) && s.cobro_dias <= umbral)
    .sort((a, b) => (a.cobro_dias as number) - (b.cobro_dias as number));
  const s = urgentes[0];
  if (!s) return null;
  const dias = s.cobro_dias as number;
  return {
    titulo: tituloDeAlerta(dias),
    plan: s.plan,
    dias,
    vencimiento: s.pago_hasta,
    monto: s.monto,
    moneda: s.moneda,
    puedePagar: /^https?:\/\//.test(cuenta.portal_url || ""),
  };
}

function tituloDeAlerta(dias: number): string {
  if (dias < 0) return "Tu pago a VEZZA está vencido";
  if (dias === 0) return "Tu pago a VEZZA vence hoy";
  return `Tu pago a VEZZA vence en ${dias} ${dias === 1 ? "día" : "días"}`;
}
