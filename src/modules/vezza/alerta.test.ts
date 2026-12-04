import { describe, expect, it } from "vitest";
import type { CuentaVezza, SuscripcionVezza } from "@/lib/vezza";
import { alertaDePago, DIAS_DE_AVISO } from "./alerta";

const plan = (cambios: Partial<SuscripcionVezza> = {}): SuscripcionVezza => ({
  plan: "Mantenimiento", descripcion: null, monto: "25000.00", moneda: "ARS", frecuencia: "mensual", modalidad: "transferencia", debito_activo: false,
  estado: "activa", fecha_inicio: "2026-03-10", dia_vencimiento: 15, pago_hasta: "2026-12-15", cobro_estado: "por_vencer", cobro_dias: 3, ...cambios,
});
const cuenta = (...suscripciones: SuscripcionVezza[]): CuentaVezza => ({
  cliente: { nombre: "Negocio" }, suscripciones, pagos: [], pendientes: [], portal_url: "https://vezza.test/clientes",
});

describe("alertaDePago", () => {
  it("avisa desde los 3 días y también cuando es hoy o ya venció", () => {
    expect(DIAS_DE_AVISO).toBe(3);
    expect(alertaDePago(cuenta(plan({ cobro_dias: 3 })))?.titulo).toBe("Tu pago a VEZZA vence en 3 días");
    expect(alertaDePago(cuenta(plan({ cobro_dias: 1 })))?.titulo).toBe("Tu pago a VEZZA vence en 1 día");
    expect(alertaDePago(cuenta(plan({ cobro_dias: 0 })))?.titulo).toBe("Tu pago a VEZZA vence hoy");
    expect(alertaDePago(cuenta(plan({ cobro_dias: -2, cobro_estado: "vencido" })))?.titulo).toBe("Tu pago a VEZZA está vencido");
  });

  it("no avisa si faltan más de 3 días", () => {
    expect(alertaDePago(cuenta(plan({ cobro_dias: 4, cobro_estado: "al_dia" })))).toBeNull();
    expect(alertaDePago(cuenta(plan({ cobro_dias: 30, cobro_estado: "al_dia" })))).toBeNull();
  });

  it("devuelve el plan, el monto y el vencimiento para mostrarlos", () => {
    expect(alertaDePago(cuenta(plan()))).toMatchObject({ plan: "Mantenimiento", dias: 3, vencimiento: "2026-12-15", monto: "25000.00", moneda: "ARS", puedePagar: true });
  });

  it("ignora lo que VEZZA cobra solo (débito activo) y lo que no está activo", () => {
    expect(alertaDePago(cuenta(plan({ debito_activo: true, modalidad: "debito" })))).toBeNull();
    expect(alertaDePago(cuenta(plan({ estado: "pausada" })))).toBeNull();
    expect(alertaDePago(cuenta(plan({ estado: "cancelada" })))).toBeNull();
  });

  it("un débito todavía sin autorizar se paga a mano: sí avisa", () => {
    expect(alertaDePago(cuenta(plan({ modalidad: "debito", debito_activo: false })))).not.toBeNull();
  });

  it("sin fecha de vencimiento (o con un dato que no es número) no avisa", () => {
    expect(alertaDePago(cuenta(plan({ cobro_dias: null, cobro_estado: "sin_fecha", pago_hasta: null })))).toBeNull();
    expect(alertaDePago(cuenta(plan({ cobro_dias: Number.NaN })))).toBeNull();
    expect(alertaDePago(cuenta(plan({ cobro_dias: "3" as unknown as number })))).toBeNull();
  });

  it("sin planes no hay nada que avisar", () => {
    expect(alertaDePago(cuenta())).toBeNull();
  });

  it("con varios planes, avisa el más urgente", () => {
    const a = alertaDePago(cuenta(plan({ plan: "Hosting", cobro_dias: 2 }), plan({ plan: "Soporte", cobro_dias: -5, cobro_estado: "vencido" }), plan({ plan: "Dominio", cobro_dias: 1 })));
    expect(a?.plan).toBe("Soporte");
    expect(a?.dias).toBe(-5);
  });

  it("el plan con débito activo no tapa a otro que sí hay que pagar", () => {
    const a = alertaDePago(cuenta(plan({ plan: "Débito", debito_activo: true, cobro_dias: -1 }), plan({ plan: "Mantenimiento", cobro_dias: 3 })));
    expect(a?.plan).toBe("Mantenimiento");
  });

  it("sin un portal válido, avisa pero no ofrece pagar", () => {
    expect(alertaDePago({ ...cuenta(plan()), portal_url: "" })).toMatchObject({ puedePagar: false });
    expect(alertaDePago({ ...cuenta(plan()), portal_url: "javascript:alert(1)" })).toMatchObject({ puedePagar: false });
  });

  it("no cambia la cuenta que recibe", () => {
    const c = cuenta(plan({ plan: "B", cobro_dias: 3 }), plan({ plan: "A", cobro_dias: 1 }));
    alertaDePago(c);
    expect(c.suscripciones.map((s) => s.plan)).toEqual(["B", "A"]);
  });
});
