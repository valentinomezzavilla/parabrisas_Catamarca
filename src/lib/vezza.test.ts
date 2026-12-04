import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diasVezza, diaLargoVezza, diaVezza, ErrorVezza, montoVezza, obtenerCuenta, urlDelPortal } from "./vezza";

const LINK = `https://vezza.test/clientes/entrar?t=${"a".repeat(64)}`;
const respuesta = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });
const pedirCon = (fn: (url: string, init: RequestInit) => Response | Promise<Response>) =>
  vi.fn(async (url: string | URL | Request, init?: RequestInit) => fn(String(url), init ?? {})) as unknown as typeof fetch;

beforeEach(() => {
  process.env.VEZZA_URL = "https://vezza.test/";
  process.env.VEZZA_TOKEN = "vz_token-de-prueba";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.VEZZA_URL;
  delete process.env.VEZZA_TOKEN;
  vi.restoreAllMocks();
});

describe("urlDelPortal", () => {
  it("pide el link a VEZZA con el token del sistema y lo devuelve", async () => {
    const pedir = pedirCon(() => respuesta(200, { data: { url: LINK } }));
    expect(await urlDelPortal(pedir)).toBe(LINK);
    const [url, init] = (pedir as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://vezza.test/api/sistema-acceso");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer vz_token-de-prueba");
  });

  it("si VEZZA no da el link, lleva al portal común", async () => {
    for (const falla of [
      () => respuesta(500, { error: "Error interno" }),
      () => respuesta(401, { error: "Token inválido" }),
      () => respuesta(200, {}),
      () => {
        throw new Error("timeout");
      },
    ]) {
      expect(await urlDelPortal(pedirCon(falla))).toBe("https://vezza.test/clientes");
    }
  });

  it("no sigue un link que no sea del dominio de VEZZA", async () => {
    for (const ajeno of ["https://malo.test/clientes/entrar?t=1", "javascript:alert(1)", "no es una url", 42]) {
      expect(await urlDelPortal(pedirCon(() => respuesta(200, { data: { url: ajeno } })))).toBe("https://vezza.test/clientes");
    }
  });

  it("sin configurar avisa y no llama a VEZZA", async () => {
    delete process.env.VEZZA_TOKEN;
    const pedir = pedirCon(() => respuesta(200, {}));
    await expect(urlDelPortal(pedir)).rejects.toMatchObject({ codigo: "NO_CONFIGURADO" });
    expect(pedir).not.toHaveBeenCalled();
  });
});

describe("obtenerCuenta", () => {
  const CUENTA = { cliente: { nombre: "Parabrisas Catamarca" }, suscripciones: [], pagos: [], pendientes: [], portal_url: "https://vezza.test/clientes" };

  it("lee la cuenta con el token del sistema", async () => {
    const pedir = pedirCon(() => respuesta(200, { data: CUENTA }));
    expect(await obtenerCuenta(pedir)).toEqual(CUENTA);
    expect((pedir as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe("https://vezza.test/api/sistema-cuenta");
  });

  it("distingue token rechazado, sin conexión y sin configurar", async () => {
    await expect(obtenerCuenta(pedirCon(() => respuesta(401, { error: "Token inválido" })))).rejects.toMatchObject({ codigo: "TOKEN_INVALIDO" });
    await expect(obtenerCuenta(pedirCon(() => respuesta(500, { error: "x" })))).rejects.toMatchObject({ codigo: "SIN_CONEXION" });
    await expect(obtenerCuenta(pedirCon(() => respuesta(200, {})))).rejects.toMatchObject({ codigo: "SIN_CONEXION" });
    await expect(
      obtenerCuenta(
        pedirCon(() => {
          throw new Error("timeout");
        }),
      ),
    ).rejects.toBeInstanceOf(ErrorVezza);
    delete process.env.VEZZA_URL;
    await expect(obtenerCuenta(pedirCon(() => respuesta(200, { data: CUENTA })))).rejects.toMatchObject({ codigo: "NO_CONFIGURADO" });
  });
});

describe("formatos", () => {
  it("monto en la moneda de VEZZA", () => {
    expect(montoVezza("25000.00", "ARS").replace(/\s/g, " ")).toMatch(/25\.000/);
    expect(montoVezza("x", "ARS")).toBe("—");
    expect(montoVezza("10", "NOPE")).toContain("NOPE");
  });

  it("día sin correrlo por la zona horaria", () => {
    expect(diaVezza("2026-12-15")).toBe("15/12/2026");
    expect(diaVezza(null)).toBe("—");
    expect(diaVezza("basura")).toBe("—");
  });

  it("diaLargoVezza escribe el día como en el comprobante de VEZZA", () => {
    expect(diaLargoVezza("2026-12-05")).toBe("5 de diciembre de 2026");
    expect(diaLargoVezza("2026-01-31")).toBe("31 de enero de 2026");
    expect(diaLargoVezza("2026-03-09 10:00:00")).toBe("9 de marzo de 2026"); // acepta una hora detrás
    expect(diaLargoVezza("2026-13-05")).toBe(""); // mes que no existe
    expect(diaLargoVezza(null)).toBe("");
    expect(diaLargoVezza("basura")).toBe("");
  });

  it("días hasta el vencimiento", () => {
    expect(diasVezza(0)).toBe("vence hoy");
    expect(diasVezza(1)).toBe("faltan 1 día");
    expect(diasVezza(19)).toBe("faltan 19 días");
    expect(diasVezza(-1)).toBe("venció hace 1 día");
    expect(diasVezza(-5)).toBe("venció hace 5 días");
    expect(diasVezza(null)).toBe("");
  });
});
