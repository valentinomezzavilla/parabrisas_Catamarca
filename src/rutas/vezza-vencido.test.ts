import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firmarToken, NOMBRE_COOKIE, obtenerSecreto } from "@/lib/token";
import type { AlertaPago } from "@/modules/vezza/alerta";

/**
 * Si el pago a VEZZA ya venció, todas las pantallas del panel abren la ventana para abonar el saldo vencido (solo para el Admin).
 * No toca la base ni la red: los servicios de cada pantalla y la alerta están reemplazados.
 */

process.env.SESSION_SECRET = "secreto-de-prueba-para-los-tests-0123456789";

const USUARIOS = {
  admin: { id: "admin", nombre: "Admin", usuario: "admin", rol: "ADMIN" as const },
  empleado: { id: "empleado", nombre: "Empleada", usuario: "empleada", rol: "EMPLEADO" as const },
};
const VENCIDA: AlertaPago = { titulo: "Tu pago a VEZZA está vencido", plan: "Mantenimiento", dias: -4, vencimiento: "2026-12-01", monto: "25000.00", moneda: "ARS", puedePagar: true };
const mocks = vi.hoisted(() => ({ alerta: vi.fn() }));

vi.mock("@/modules/usuarios/usuario.service", async (original) => ({
  ...(await original<object>()),
  obtenerUsuarioActivo: async (id: string) => (id === "admin" || id === "empleado" ? USUARIOS[id] : null),
  listarUsuarios: async () => [],
}));
vi.mock("@/modules/pagos/pagos.service", async (o) => ({ ...(await o<object>()), liberarVencidos: async () => 0, listarPagosParaDevolver: async () => [] }));
vi.mock("@/modules/turnos/turno.service", async (o) => ({ ...(await o<object>()), listarTurnosDelDia: async () => [] }));
vi.mock("@/modules/clientes/cliente.service", async (o) => ({
  ...(await o<object>()),
  cumpleanosDelPanel: async () => [],
  listarClientes: async () => [],
  contarClientes: async () => 0,
}));
vi.mock("@/modules/inventario/cristal.service", async (o) => ({ ...(await o<object>()), cristalesConStockBajo: async () => [] }));
vi.mock("@/modules/vezza/comprobantes.service", () => ({
  listarComprobantes: async () => {
    throw new Error("sin base");
  },
  obtenerComprobante: async () => null,
}));
vi.mock("@/modules/vezza/alerta.service", () => ({ alertaDePagoVezza: mocks.alerta }));

let servidor: Server;
let base: string;

beforeEach(() => {
  mocks.alerta.mockReset();
  mocks.alerta.mockResolvedValue(VENCIDA);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
beforeAll(async () => {
  const { crearApp } = await import("@/app");
  servidor = crearApp().listen(0);
  await new Promise((ok) => servidor.once("listening", ok));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => servidor?.close());

const pedir = async (ruta: string, { quien = "admin", metodo = "GET" }: { quien?: keyof typeof USUARIOS; metodo?: string } = {}) =>
  fetch(`${base}${ruta}`, {
    method: metodo,
    redirect: "manual",
    headers: { cookie: `${NOMBRE_COOKIE}=${await firmarToken(quien, obtenerSecreto())}`, "content-type": "application/x-www-form-urlencoded" },
    body: metodo === "POST" ? "x=1" : undefined,
  });

/** Pantallas de distintos módulos del panel (sin base de datos). */
const PANTALLAS = ["/", "/clientes", "/usuarios", "/administracion", "/una-ruta-que-no-existe"];

describe("pago a VEZZA vencido: ventana en todas las pantallas del panel", () => {
  for (const ruta of PANTALLAS) {
    it(`GET ${ruta} abre la ventana para abonar el saldo vencido`, async () => {
      const html = await (await pedir(ruta)).text();
      expect(html).toContain('<dialog open data-modal-al-cargar id="vezza-vencido" role="alertdialog"');
      expect(html).toContain("Tu pago a VEZZA está vencido");
      expect(html).toContain("Pagar en el portal de VEZZA");
      expect(mocks.alerta).toHaveBeenCalledTimes(1);
    });
  }

  it("es el mismo aviso del inicio: plan, monto, vencimiento, pagar en el portal, ver la cuenta y cerrar", async () => {
    const res = await pedir("/clientes");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Saldo vencido");
    expect(html).toContain("Mantenimiento");
    expect(html).toMatch(/\$\s?25\.000/);
    expect(html).toContain("01/12/2026 · venció hace 4 días");
    expect(html).toMatch(/<form method="post" action="\/vezza\/acceder" target="_blank" rel="noopener" data-cierra-dialogo class="sm:col-span-2">/);
    expect(html).toContain('href="/vezza"');
    expect(html).toContain('<form method="dialog">');
    expect(html).toContain('aria-labelledby="vezza-vencido-titulo"');
    expect(html).toContain('id="vezza-vencido-titulo"');
    expect(html.match(/id="vezza-vencido"/g)).toHaveLength(1);
  });

  it("en el inicio se ve la ventana y, debajo, el aviso de siempre", async () => {
    const html = await (await pedir("/")).text();
    expect(html).toContain('id="vezza-vencido"');
    expect(html).toContain('id="alerta-vezza"');
  });

  it("si todavía no venció (faltan 3 días o vence hoy) no hay ventana: solo el aviso del inicio", async () => {
    for (const alerta of [
      { ...VENCIDA, titulo: "Tu pago a VEZZA vence en 3 días", dias: 3, vencimiento: "2026-12-10" },
      { ...VENCIDA, titulo: "Tu pago a VEZZA vence hoy", dias: 0, vencimiento: "2026-12-07" },
    ]) {
      mocks.alerta.mockResolvedValue(alerta);
      expect(await (await pedir("/clientes")).text()).not.toContain('id="vezza-vencido"');
      const inicio = await (await pedir("/")).text();
      expect(inicio).not.toContain('id="vezza-vencido"');
      expect(inicio).toContain('id="alerta-vezza"');
      expect(inicio).toContain(alerta.titulo);
    }
  });

  it("sin nada que avisar (o si VEZZA no respondió), las pantallas quedan como siempre", async () => {
    mocks.alerta.mockResolvedValue(null);
    for (const ruta of PANTALLAS) {
      const html = await (await pedir(ruta)).text();
      expect(html).not.toContain('id="vezza-vencido"');
      expect(html).not.toContain("/vezza/acceder");
    }
  });

  it("el Empleado no la ve en ninguna pantalla y por él ni se consulta a VEZZA", async () => {
    for (const ruta of ["/", "/clientes", "/una-ruta-que-no-existe"]) {
      const res = await pedir(ruta, { quien: "empleado" });
      expect(res.status).not.toBe(500);
      expect(await res.text()).not.toContain('id="vezza-vencido"');
    }
    expect(mocks.alerta).not.toHaveBeenCalled();
  });

  it('en "Acceder a VEZZA" no aparece: ahí ya están la cuenta y el botón de pagar', async () => {
    const html = await (await pedir("/vezza")).text();
    expect(html).toContain("Acceder a VEZZA");
    expect(html).not.toContain('id="vezza-vencido"');
    expect(mocks.alerta).not.toHaveBeenCalled();
  });

  it("al enviar un formulario (POST) no tapa la pantalla que vuelve ni consulta a VEZZA", async () => {
    const res = await pedir("/una-ruta-que-no-existe", { metodo: "POST" });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('id="vezza-vencido"');
    expect(mocks.alerta).not.toHaveBeenCalled();
  });

  it("sin un portal al que ir, no ofrece pagar pero sí ver la cuenta y cerrar", async () => {
    mocks.alerta.mockResolvedValue({ ...VENCIDA, puedePagar: false });
    const html = await (await pedir("/clientes")).text();
    expect(html).toContain('id="vezza-vencido"');
    expect(html).not.toContain("Pagar en el portal de VEZZA");
    expect(html).not.toContain("/vezza/acceder");
    expect(html).toContain('href="/vezza"');
    expect(html).toContain('<form method="dialog">');
  });

  it("sin fecha de vencimiento, muestra cuántos días pasaron", async () => {
    mocks.alerta.mockResolvedValue({ ...VENCIDA, vencimiento: null, dias: -1 });
    const html = await (await pedir("/clientes")).text();
    expect(html).toContain("venció hace 1 día");
    expect(html).not.toContain("01/12/2026");
  });

  it("escapa lo que viene de VEZZA", async () => {
    mocks.alerta.mockResolvedValue({ ...VENCIDA, plan: "<img src=x onerror=alert(1)>" });
    const html = await (await pedir("/usuarios")).text();
    expect(html).toContain('id="vezza-vencido"');
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
  });
});
