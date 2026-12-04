import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CuentaVezza } from "@/lib/vezza";
import { alertaDePagoVezza, olvidarCuentaGuardada } from "./alerta.service";

const CUENTA = (cobro_dias: number | null): CuentaVezza => ({
  cliente: { nombre: "Negocio" },
  suscripciones: [{ plan: "Mantenimiento", descripcion: null, monto: "25000.00", moneda: "ARS", frecuencia: "mensual", modalidad: "transferencia", debito_activo: false, estado: "activa",
    fecha_inicio: null, dia_vencimiento: 15, pago_hasta: "2026-12-15", cobro_estado: "por_vencer", cobro_dias }],
  pagos: [], pendientes: [], portal_url: "https://vezza.test/clientes",
});
const responder = (cuenta: CuentaVezza) => async () => Response.json({ data: cuenta });
const pedirCon = (impl: () => Promise<Response>) => vi.fn(impl) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

let reloj = 0;
const ahora = () => reloj;

beforeEach(() => {
  process.env.VEZZA_URL = "https://vezza.test";
  process.env.VEZZA_TOKEN = "token-de-prueba";
  reloj = 1_000_000;
  olvidarCuentaGuardada();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.VEZZA_URL;
  delete process.env.VEZZA_TOKEN;
  vi.restoreAllMocks();
});

describe("alertaDePagoVezza", () => {
  it("sin la conexión configurada no pide nada ni avisa", async () => {
    delete process.env.VEZZA_TOKEN;
    const pedir = pedirCon(responder(CUENTA(1)));
    expect(await alertaDePagoVezza({ pedir, ahora })).toBeNull();
    expect(pedir).not.toHaveBeenCalled();
  });

  it("avisa cuando faltan 3 días o menos y no cuando faltan más", async () => {
    expect(await alertaDePagoVezza({ pedir: pedirCon(responder(CUENTA(3))), ahora })).toMatchObject({ dias: 3, titulo: "Tu pago a VEZZA vence en 3 días" });
    olvidarCuentaGuardada();
    expect(await alertaDePagoVezza({ pedir: pedirCon(responder(CUENTA(4))), ahora })).toBeNull();
  });

  it("guarda la cuenta unos minutos: varias visitas, una sola consulta a VEZZA", async () => {
    const pedir = pedirCon(responder(CUENTA(2)));
    await alertaDePagoVezza({ pedir, ahora });
    reloj += 60_000;
    expect((await alertaDePagoVezza({ pedir, ahora }))?.dias).toBe(2);
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it("pasada la vigencia vuelve a preguntar (así, después de pagar, la alerta se va)", async () => {
    const pedir = pedirCon(responder(CUENTA(2)));
    await alertaDePagoVezza({ pedir, ahora });
    reloj += 2 * 60_000 + 1;
    const pagado = pedirCon(responder(CUENTA(30)));
    expect(await alertaDePagoVezza({ pedir: pagado, ahora })).toBeNull();
    expect(pagado).toHaveBeenCalledTimes(1);
  });

  it("si VEZZA falla no lanza, no avisa y no insiste en cada visita", async () => {
    const pedir = pedirCon(async () => {
      throw new Error("sin red");
    });
    expect(await alertaDePagoVezza({ pedir, ahora })).toBeNull();
    expect(await alertaDePagoVezza({ pedir, ahora })).toBeNull();
    expect(pedir).toHaveBeenCalledTimes(1);
    reloj += 61_000; // pasado el minuto de espera, vuelve a intentar
    await alertaDePagoVezza({ pedir, ahora });
    expect(pedir).toHaveBeenCalledTimes(2);
  });

  it("un token rechazado o un error de VEZZA tampoco rompen el inicio", async () => {
    expect(await alertaDePagoVezza({ pedir: pedirCon(async () => new Response("no", { status: 401 })), ahora })).toBeNull();
    olvidarCuentaGuardada();
    expect(await alertaDePagoVezza({ pedir: pedirCon(async () => new Response("rota", { status: 500 })), ahora })).toBeNull();
  });

  it("si VEZZA tarda, el inicio no espera: sigue sin alerta y la próxima visita ya la tiene", async () => {
    let responderAhora!: () => void;
    const pedir = pedirCon(() => new Promise<Response>((ok) => (responderAhora = () => ok(Response.json({ data: CUENTA(1) })))));
    const t0 = Date.now();
    expect(await alertaDePagoVezza({ pedir, ahora, esperaMs: 20 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
    responderAhora();
    await new Promise((ok) => setTimeout(ok, 10));
    expect((await alertaDePagoVezza({ pedir, ahora, esperaMs: 20 }))?.dias).toBe(1);
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it("visitas a la vez comparten una sola consulta", async () => {
    const pedir = pedirCon(responder(CUENTA(0)));
    const r = await Promise.all([alertaDePagoVezza({ pedir, ahora }), alertaDePagoVezza({ pedir, ahora }), alertaDePagoVezza({ pedir, ahora })]);
    expect(r.every((a) => a?.titulo === "Tu pago a VEZZA vence hoy")).toBe(true);
    expect(pedir).toHaveBeenCalledTimes(1);
  });
});
