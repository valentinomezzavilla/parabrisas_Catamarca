import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firmarToken, NOMBRE_COOKIE, obtenerSecreto } from "@/lib/token";
import type { AlertaPago } from "@/modules/vezza/alerta";

/** El inicio avisa del vencimiento del pago a VEZZA solo a quien puede entrar a "Acceder a VEZZA". No toca la base ni la red. */

process.env.SESSION_SECRET = "secreto-de-prueba-para-los-tests-0123456789";

const USUARIOS = {
  admin: { id: "admin", nombre: "Admin", usuario: "admin", rol: "ADMIN" as const },
  empleado: { id: "empleado", nombre: "Empleada", usuario: "empleada", rol: "EMPLEADO" as const },
};
const ALERTA: AlertaPago = { titulo: "Tu pago a VEZZA vence en 3 días", plan: "Mantenimiento", dias: 3, vencimiento: "2026-12-15", monto: "25000.00", moneda: "ARS", puedePagar: true };
const mocks = vi.hoisted(() => ({ alerta: vi.fn() }));

vi.mock("@/modules/usuarios/usuario.service", async (original) => ({
  ...(await original<object>()),
  obtenerUsuarioActivo: async (id: string) => (id === "admin" || id === "empleado" ? USUARIOS[id] : null),
}));
vi.mock("@/modules/pagos/pagos.service", async (o) => ({ ...(await o<object>()), liberarVencidos: async () => 0, listarPagosParaDevolver: async () => [] }));
vi.mock("@/modules/turnos/turno.service", async (o) => ({ ...(await o<object>()), listarTurnosDelDia: async () => [] }));
vi.mock("@/modules/clientes/cliente.service", async (o) => ({ ...(await o<object>()), cumpleanosDelPanel: async () => [] }));
vi.mock("@/modules/inventario/cristal.service", async (o) => ({ ...(await o<object>()), cristalesConStockBajo: async () => [] }));
vi.mock("@/modules/vezza/alerta.service", () => ({ alertaDePagoVezza: mocks.alerta }));

let servidor: Server;
let base: string;

beforeEach(() => {
  mocks.alerta.mockReset();
  mocks.alerta.mockResolvedValue(ALERTA);
});
beforeAll(async () => {
  const { crearApp } = await import("@/app");
  servidor = crearApp().listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => servidor?.close());

const inicio = async (quien: keyof typeof USUARIOS = "admin") =>
  fetch(`${base}/`, { redirect: "manual", headers: { cookie: `${NOMBRE_COOKIE}=${await firmarToken(quien, obtenerSecreto())}` } });

describe("GET / — alerta de vencimiento del pago a VEZZA", () => {
  it("el administrador la ve arriba, con el plan, el monto, el vencimiento y el botón para pagar", async () => {
    const res = await inicio();
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('id="alerta-vezza"');
    expect(html).toContain("Tu pago a VEZZA vence en 3 días");
    expect(html).toContain("Mantenimiento");
    expect(html).toContain("vence el 15/12/2026");
    expect(html).toMatch(/\$\s?25\.000/);
    expect(html).toContain('action="/vezza/acceder"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain("Pagar en el portal de VEZZA");
    expect(html).toContain('href="/vezza"');
    expect(html).toContain('role="status"');
    expect(html.indexOf('id="alerta-vezza"')).toBeLessThan(html.indexOf("Resumen del local") + 2000); // arriba, junto al encabezado
  });

  it("vence hoy", async () => {
    mocks.alerta.mockResolvedValue({ ...ALERTA, titulo: "Tu pago a VEZZA vence hoy", dias: 0 });
    expect(await (await inicio()).text()).toContain("Tu pago a VEZZA vence hoy");
  });

  it("si ya venció, el aviso es de peligro y dice desde cuándo", async () => {
    mocks.alerta.mockResolvedValue({ ...ALERTA, titulo: "Tu pago a VEZZA está vencido", dias: -4, vencimiento: "2026-12-01" });
    const html = await (await inicio()).text();
    expect(html).toContain("Tu pago a VEZZA está vencido");
    expect(html).toContain("venció el 01/12/2026");
    expect(html).toContain('role="alert"');
  });

  it("sin nada que avisar, el inicio queda como siempre", async () => {
    mocks.alerta.mockResolvedValue(null);
    const html = await (await inicio()).text();
    expect(html).not.toContain('id="alerta-vezza"');
    expect(html).not.toContain("/vezza/acceder");
    expect(html).toContain("Resumen del local");
  });

  it("sin un portal al que ir, avisa pero no ofrece el botón de pagar", async () => {
    mocks.alerta.mockResolvedValue({ ...ALERTA, puedePagar: false });
    const html = await (await inicio()).text();
    expect(html).toContain('id="alerta-vezza"');
    expect(html).not.toContain("Pagar en el portal de VEZZA");
    expect(html).toContain('href="/vezza"');
  });

  it("quien no puede entrar a VEZZA (empleado) no la ve y ni se consulta a VEZZA", async () => {
    const res = await inicio("empleado");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain('id="alerta-vezza"');
    expect(html).not.toContain("/vezza/acceder");
    expect(mocks.alerta).not.toHaveBeenCalled();
  });

  it("escapa lo que viene de VEZZA", async () => {
    mocks.alerta.mockResolvedValue({ ...ALERTA, plan: "<img src=x onerror=alert(1)>" });
    const html = await (await inicio()).text();
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});
