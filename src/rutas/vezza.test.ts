import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
const LISTA = {
  comprobantes: [
    { numero: "0001-00000002", fecha: "2026-12-03", concepto: "Mantenimiento · diciembre 2026", monto: "25000.00", moneda: "ARS", anulado: false, motivoAnulacion: null },
    { numero: "0001-00000001", fecha: "2026-11-03", concepto: "Mantenimiento · noviembre 2026", monto: "25000.00", moneda: "ARS", anulado: true, motivoAnulacion: "Se borró el pago" },
  ],
  copiadoEn: new Date("2026-12-03T13:00:00Z"),
  desactualizado: false,
};
const DETALLE = {
  ...LISTA.comprobantes[0],
  anuladoEn: null,
  cliente: "Parabrisas Catamarca",
  medio: "Transferencia",
  periodo: { desde: "2026-12-15", hasta: "2027-01-14" },
  emisor: { nombre: "VEZZA", cuit: null, contacto: "info@vezza.test" },
  leyenda: "Comprobante no válido como factura",
};
const mocks = vi.hoisted(() => ({ cuenta: vi.fn(), portal: vi.fn(), lista: vi.fn(), detalle: vi.fn() }));

vi.mock("@/modules/usuarios/usuario.service", async (original) => ({
  ...(await original<object>()),
  obtenerUsuarioActivo: async (id: string) => (id === "admin" ? ADMIN : null),
}));
vi.mock("@/lib/vezza", async (original) => ({ ...(await original<object>()), obtenerCuenta: mocks.cuenta, urlDelPortal: mocks.portal }));
vi.mock("@/modules/vezza/comprobantes.service", () => ({ listarComprobantes: mocks.lista, obtenerComprobante: mocks.detalle }));

let servidor: Server;
let base: string;

beforeEach(() => {
  mocks.lista.mockResolvedValue(LISTA);
  mocks.detalle.mockResolvedValue(DETALLE);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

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

  it("lista los comprobantes guardados, con el anulado marcado y un link para imprimir cada uno", async () => {
    mocks.cuenta.mockResolvedValue(CUENTA);
    const html = await (await pedir("/vezza")).text();
    expect(html).toContain("Comprobantes de pago");
    expect(html).toContain("N° 0001-00000002");
    expect(html).toContain("Mantenimiento · diciembre 2026");
    expect(html).toContain("Anulado");
    expect(html).toContain('href="/vezza/comprobantes/0001-00000002"');
    expect(html).toContain('href="/vezza/comprobantes/0001-00000001"');
  });

  it("si la cuenta falla, los comprobantes guardados se ven igual", async () => {
    const { ErrorVezza } = await import("@/lib/vezza");
    mocks.cuenta.mockRejectedValue(new ErrorVezza("TOKEN_INVALIDO", "VEZZA no reconoce este sistema."));
    const res = await pedir("/vezza");
    const html = await res.text();
    expect(res.status).toBe(502);
    expect(html).toContain("VEZZA no reconoce este sistema");
    expect(html).toContain("N° 0001-00000002");
  });

  it("avisa cuando los comprobantes no están al día, y cuando todavía no hay", async () => {
    mocks.cuenta.mockResolvedValue(CUENTA);
    mocks.lista.mockResolvedValue({ ...LISTA, desactualizado: true });
    expect(await (await pedir("/vezza")).text()).toContain("No pudimos traer los nuevos de VEZZA");
    mocks.lista.mockResolvedValue({ comprobantes: [], copiadoEn: null, desactualizado: false });
    expect(await (await pedir("/vezza")).text()).toContain("Todavía no hay comprobantes");
  });

  it("si no se puede leer la base de comprobantes, la cuenta se sigue viendo", async () => {
    mocks.cuenta.mockResolvedValue(CUENTA);
    mocks.lista.mockRejectedValue(new Error("tabla inexistente"));
    const res = await pedir("/vezza");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("Mantenimiento");
    expect(html).toContain("No pudimos leer los comprobantes guardados");
  });
});

describe("GET /vezza/comprobantes/:numero", () => {
  it("arma el comprobante para imprimir, sin menú", async () => {
    const res = await pedir("/vezza/comprobantes/0001-00000002");
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(mocks.detalle).toHaveBeenCalledWith("0001-00000002");
    expect(html).toContain("N° 0001-00000002");
    expect(html).toContain("Mantenimiento · diciembre 2026");
    expect(html).toContain("15/12/2026 al 14/01/2027");
    expect(html).toContain("Comprobante no válido como factura");
    expect(html).toContain("data-imprimir");
    expect(html).not.toContain("ANULADO");
  });

  it("lleva el logo de VEZZA, el monto en grande y el aviso de que no es una factura", async () => {
    const html = await (await pedir("/vezza/comprobantes/0001-00000002")).text();
    expect(html).toContain('aria-label="VEZZA"'); // el logo, en SVG
    expect(html).toContain("Pago recibido");
    expect(html).not.toContain("Pago anulado");
    expect(html).toContain("3 de diciembre de 2026");
    expect(html).toContain("Emitido el 03/12/2026");
    expect(html).toContain("Total pagado");
    expect(html).toContain("Este comprobante acredita el pago registrado en VEZZA.");
    expect(html).toContain("No es una factura ni tiene validez fiscal.");
    expect(html).not.toContain('class="cv-sello"'); // el sello es solo para los anulados
  });

  it("si faltan datos opcionales, no deja filas vacías", async () => {
    mocks.detalle.mockResolvedValue({ ...DETALLE, cliente: null, medio: null, periodo: null, emisor: { nombre: "VEZZA", cuit: null, contacto: null } });
    const html = await (await pedir("/vezza/comprobantes/0001-00000002")).text();
    expect(html).not.toContain("Período cubierto");
    expect(html).not.toContain("Medio de pago");
    expect(html).not.toContain("Cliente</dt>");
    expect(html).toContain("Concepto");
    expect(html).toContain("Fecha de pago");
  });

  it("uno anulado sale con la marca ANULADO y su motivo", async () => {
    mocks.detalle.mockResolvedValue({ ...DETALLE, anulado: true, anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago" });
    const html = await (await pedir("/vezza/comprobantes/0001-00000002")).text();
    expect(html).toContain("ANULADO");
    expect(html).toContain("04/12/2026");
    expect(html).toContain("Se borró el pago");
    expect(html).toContain("Pago anulado");
    expect(html).not.toContain("Pago recibido");
    expect(html).toContain('class="cv-sello"'); // el sello ANULADO en diagonal
  });

  it("un número que no existe da 404", async () => {
    mocks.detalle.mockResolvedValue(null);
    const res = await pedir("/vezza/comprobantes/0001-00000999");
    expect(res.status).toBe(404);
  });

  it("escapa lo que viene de VEZZA", async () => {
    mocks.detalle.mockResolvedValue({ ...DETALLE, concepto: "<script>alert(1)</script>", cliente: "<img src=x onerror=alert(1)>" });
    const html = await (await pedir("/vezza/comprobantes/0001-00000002")).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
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
