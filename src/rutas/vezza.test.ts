import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { firmarToken, NOMBRE_COOKIE, obtenerSecreto } from "@/lib/token";

/** "Acceder a VEZZA": la página se arma con la cuenta que da VEZZA y el botón lleva al portal. No toca la base ni la red. */

process.env.SESSION_SECRET = "secreto-de-prueba-para-los-tests-0123456789";

const ADMIN = { id: "admin", nombre: "Admin", usuario: "admin", rol: "ADMIN" as const };
const CUENTA = {
  cliente: { nombre: "Parabrisas Catamarca" },
  suscripciones: [
    { plan: "Mantenimiento", descripcion: "Soporte y hosting", monto: "25000.00", moneda: "ARS", frecuencia: "mensual", modalidad: "transferencia", debito_activo: false, estado: "activa", fecha_inicio: "2026-03-10", dia_vencimiento: 15, pago_hasta: "2026-12-15", cobro_estado: "por_vencer", cobro_dias: 3 },
    { plan: "Plan con débito", descripcion: null, monto: "9000.00", moneda: "ARS", frecuencia: "mensual", modalidad: "debito", debito_activo: true, estado: "activa", fecha_inicio: null, dia_vencimiento: null, pago_hasta: "2026-12-20", cobro_estado: "al_dia", cobro_dias: 8 },
  ],
  pagos: [{ fecha: "2026-11-14", concepto: "Noviembre", monto: "25000.00", moneda: "ARS", metodo: "Transferencia" }],
  pendientes: [{ concepto: "Cambio de diseño", monto: "40000.00", moneda: "ARS", vencimiento: "2026-12-20" }],
  portal_url: "https://vezza.test/clientes",
};
const mocks = vi.hoisted(() => ({ cuenta: vi.fn(), portal: vi.fn() }));

vi.mock("@/modules/usuarios/usuario.service", async (original) => ({
  ...(await original<object>()),
  obtenerUsuarioActivo: async (id: string) => (id === "admin" ? ADMIN : null),
}));
vi.mock("@/lib/vezza", async (original) => ({ ...(await original<object>()), obtenerCuenta: mocks.cuenta, urlDelPortal: mocks.portal }));

let servidor: Server;
let base: string;

beforeAll(async () => {
  const { crearApp } = await import("@/app");
  servidor = crearApp().listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => servidor?.close());

const pedir = async (ruta: string, metodo = "GET") =>
  fetch(`${base}${ruta}`, {
    method: metodo,
    redirect: "manual",
    headers: { cookie: `${NOMBRE_COOKIE}=${await firmarToken("admin", obtenerSecreto())}`, "content-type": "application/x-www-form-urlencoded" },
    body: metodo === "POST" ? "" : undefined,
  });

describe("GET /vezza", () => {
  it("muestra la cuenta y el botón de pagar solo en lo que se paga a mano", async () => {
    mocks.cuenta.mockResolvedValue(CUENTA);
    const res = await pedir("/vezza");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Parabrisas Catamarca");
    expect(html).toContain("Mantenimiento");
    expect(html).toContain("15/12/2026 · faltan 3 días");
    expect(html).toContain("Cambio de diseño");
    expect(html).toContain("Noviembre");
    expect(html.match(/action="\/vezza\/acceder"/g)).toHaveLength(1); // el plan con débito activo no tiene botón
    expect(html).toContain('target="_blank"');
  });

  it("sin plan, no hay botón", async () => {
    mocks.cuenta.mockResolvedValue({ ...CUENTA, suscripciones: [] });
    const html = await (await pedir("/vezza")).text();
    expect(html).toContain("Todavía no tenés un plan");
    expect(html).not.toContain('action="/vezza/acceder"');
  });

  it("si VEZZA falla, lo explica sin romper la página", async () => {
    const { ErrorVezza } = await import("@/lib/vezza");
    mocks.cuenta.mockRejectedValue(new ErrorVezza("SIN_CONEXION", "No pudimos conectarnos con VEZZA. Probá de nuevo en unos minutos."));
    const res = await pedir("/vezza");
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("No pudimos conectarnos con VEZZA");
  });
});

describe("POST /vezza/acceder", () => {
  it("manda al link que dio VEZZA", async () => {
    mocks.portal.mockResolvedValue("https://vezza.test/clientes/entrar?t=abc");
    const res = await pedir("/vezza/acceder", "POST");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://vezza.test/clientes/entrar?t=abc");
  });

  it("sin configurar, vuelve a la página con el aviso", async () => {
    const { ErrorVezza } = await import("@/lib/vezza");
    mocks.portal.mockRejectedValue(new ErrorVezza("NO_CONFIGURADO", "La conexión con VEZZA todavía no está configurada."));
    const res = await pedir("/vezza/acceder", "POST");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/vezza");
  });
});
