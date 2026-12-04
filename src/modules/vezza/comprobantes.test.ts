import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detallarComprobante, fusionar, leerComprobante, resumirComprobante } from "./comprobantes";
import { listarComprobantes, obtenerComprobante, sincronizarComprobantes, type Dependencias } from "./comprobantes.service";

/** Comprobantes de VEZZA: las reglas de la copia (puras) y la sincronización contra una base en memoria. No toca la red ni Postgres. */

const numero = (n: number) => `0001-${String(n).padStart(8, "0")}`;
const recibido = (n: number, extra: Record<string, unknown> = {}) => ({
  numero: numero(n),
  emitido_en: "2026-12-03 10:00:00",
  anulado: false,
  anulado_en: null,
  motivo_anulacion: null,
  actualizado_en: `2026-12-03 10:00:0${n}`,
  datos: {
    numero: numero(n),
    fecha: "2026-12-03",
    concepto: `Mantenimiento · mes ${n}`,
    monto: "25000.00",
    moneda: "ARS",
    medio: "Transferencia",
    cliente: { nombre: "Parabrisas Catamarca" },
    emisor: { nombre: "VEZZA" },
    periodo: null,
    leyenda: "Comprobante no válido como factura",
  },
  ...extra,
});

describe("leerComprobante", () => {
  it("acepta uno bien formado", () => {
    const c = leerComprobante(recibido(1));
    expect(c).toMatchObject({ numero: "0001-00000001", anulado: false, anuladoEn: null, motivoAnulacion: null });
    expect(c?.datos.concepto).toBe("Mantenimiento · mes 1");
  });

  it("descarta lo que no tiene el número de VEZZA o le falta el contenido", () => {
    for (const malo of [null, "texto", 7, [], {}, recibido(1, { numero: "0002-00000001" }), recibido(1, { numero: "../../etc" }), recibido(1, { datos: null }), recibido(1, { datos: [1] }), recibido(1, { datos: "x" })]) {
      expect(leerComprobante(malo)).toBeNull();
    }
  });
});

describe("fusionar (un comprobante solo puede pasar a anulado)", () => {
  const vigente = { anulado: false, anuladoEn: null, motivoAnulacion: null };

  it("un vigente pasa a anulado con su fecha y motivo", () => {
    const nuevo = leerComprobante(recibido(1, { anulado: true, anulado_en: "2026-12-04 09:00:00", motivo_anulacion: "Se borró el pago", actualizado_en: "2026-12-04 09:00:00" }))!;
    expect(fusionar(vigente, nuevo)).toEqual({ anulado: true, anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago", actualizadoEn: "2026-12-04 09:00:00" });
  });

  it("un anulado nunca vuelve a vigente ni cambia su fecha o motivo", () => {
    const anulado = { anulado: true, anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago" };
    const avisoViejo = leerComprobante(recibido(1))!; // llega un aviso anterior a la anulación
    expect(fusionar(anulado, avisoViejo)).toMatchObject({ anulado: true, anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago" });
    const otroMotivo = leerComprobante(recibido(1, { anulado: true, anulado_en: "2026-12-09 09:00:00", motivo_anulacion: "Otro" }))!;
    expect(fusionar(anulado, otroMotivo)).toMatchObject({ anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago" });
  });

  it("nunca trae el contenido: la foto no cambia", () => {
    expect(Object.keys(fusionar(vigente, leerComprobante(recibido(1))!))).not.toContain("datos");
  });
});

describe("resumirComprobante y detallarComprobante", () => {
  const fila = { numero: numero(7), anulado: false, anuladoEn: null, motivoAnulacion: null, datos: recibido(7).datos };

  it("resume lo que va en la lista", () => {
    expect(resumirComprobante(fila)).toEqual({ numero: numero(7), fecha: "2026-12-03", concepto: "Mantenimiento · mes 7", monto: "25000.00", moneda: "ARS", anulado: false, motivoAnulacion: null });
  });

  it("el detalle trae el emisor, el medio y la leyenda", () => {
    expect(detallarComprobante(fila)).toMatchObject({ cliente: "Parabrisas Catamarca", medio: "Transferencia", periodo: null, emisor: { nombre: "VEZZA", cuit: null, contacto: null }, leyenda: "Comprobante no válido como factura" });
  });

  it("un contenido raro no rompe: se muestra lo que haya, con emisor y leyenda por defecto", () => {
    const d = detallarComprobante({ ...fila, datos: { monto: { raro: true }, concepto: 42 } });
    expect(d).toMatchObject({ concepto: "", monto: "", moneda: "ARS", fecha: null, emisor: { nombre: "VEZZA" }, leyenda: "Comprobante no válido como factura" });
  });
});

// ── La sincronización, con una base en memoria ─────────────────────────────────────────────

interface Fila {
  numero: string;
  anulado: boolean;
  anuladoEn: string | null;
  motivoAnulacion: string | null;
  [clave: string]: unknown;
}

/** Imita lo poco de Prisma que usa la copia; `$transaction` deshace todo si algo falla, como la base de verdad. */
function baseEnMemoria() {
  let comprobantes = new Map<string, Fila>();
  let sincronizacion = new Map<string, { clave: string; valor: string | null; actualizadoEn: Date }>();
  const estado = { falloAlCrear: null as string | null };
  const cliente = {
    comprobanteVezza: {
      findUnique: async ({ where }: { where: { numero: string } }) => comprobantes.get(where.numero) ?? null,
      create: async ({ data }: { data: Fila }) => {
        if (data.numero === estado.falloAlCrear) throw new Error("falla la base");
        if (comprobantes.has(data.numero)) throw new Error("unique");
        comprobantes.set(data.numero, { ...data, copiadoEn: new Date() });
      },
      update: async ({ where, data }: { where: { numero: string }; data: Partial<Fila> }) => {
        comprobantes.set(where.numero, { ...comprobantes.get(where.numero)!, ...data });
      },
      findMany: async () => [...comprobantes.values()].sort((a, b) => b.numero.localeCompare(a.numero)),
    },
    sincronizacionVezza: {
      findUnique: async ({ where }: { where: { clave: string } }) => sincronizacion.get(where.clave) ?? null,
      upsert: async ({ where, create, update }: { where: { clave: string }; create: { clave: string; valor: string | null }; update: { valor: string | null } }) => {
        const previo = sincronizacion.get(where.clave);
        sincronizacion.set(where.clave, previo ? { ...previo, ...update, actualizadoEn: new Date() } : { ...create, actualizadoEn: new Date() });
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const antes = { c: new Map(comprobantes), s: new Map(sincronizacion) };
      try {
        return await fn(cliente);
      } catch (e) {
        comprobantes = antes.c;
        sincronizacion = antes.s;
        throw e;
      }
    },
  };
  return { cliente: cliente as unknown as NonNullable<Dependencias["cliente"]>, comprobantes: () => comprobantes, sincronizacion: () => sincronizacion, estado };
}

const json = (status: number, cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status, headers: { "content-type": "application/json" } });

describe("sincronizarComprobantes", () => {
  let base: ReturnType<typeof baseEnMemoria>;
  let pedidos: { url: string; init: RequestInit }[];
  let paginas: Record<string, unknown>; // cursor → `data` que responde VEZZA
  let falla: (() => Response) | null;
  let deps: Dependencias;

  beforeEach(() => {
    process.env.VEZZA_URL = "https://vezza.test";
    process.env.VEZZA_TOKEN = "vz_token-de-prueba";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    base = baseEnMemoria();
    pedidos = [];
    paginas = {};
    falla = null;
    deps = {
      cliente: base.cliente,
      pedir: (async (url: string | URL | Request, init?: RequestInit) => {
        pedidos.push({ url: String(url), init: init ?? {} });
        if (falla) return falla();
        const desde = new URL(String(url)).searchParams.get("desde") ?? "";
        return json(200, { data: paginas[desde] ?? { comprobantes: [], siguiente: desde || null, hay_mas: false } });
      }) as typeof fetch,
    };
  });
  afterEach(() => {
    delete process.env.VEZZA_URL;
    delete process.env.VEZZA_TOKEN;
    vi.restoreAllMocks();
  });

  it("copia los comprobantes con el token del sistema, guarda el cursor y la próxima vez pide solo lo nuevo", async () => {
    paginas[""] = { comprobantes: [recibido(1), recibido(2)], siguiente: "c2", hay_mas: false };
    expect(await sincronizarComprobantes(deps)).toEqual({ copiados: 2 });
    expect(pedidos[0].url).toBe("https://vezza.test/api/sistema-comprobantes");
    expect((pedidos[0].init.headers as Record<string, string>).Authorization).toBe("Bearer vz_token-de-prueba");
    expect(base.sincronizacion().get("comprobantes_cursor")?.valor).toBe("c2");

    paginas.c2 = { comprobantes: [recibido(3)], siguiente: "c3", hay_mas: false };
    await sincronizarComprobantes(deps);
    expect(pedidos[1].url).toBe("https://vezza.test/api/sistema-comprobantes?desde=c2");
    expect([...base.comprobantes().keys()].sort()).toEqual([numero(1), numero(2), numero(3)]);
  });

  it("sigue las páginas mientras VEZZA diga que hay más", async () => {
    paginas[""] = { comprobantes: [recibido(1)], siguiente: "c1", hay_mas: true };
    paginas.c1 = { comprobantes: [recibido(2)], siguiente: "c2", hay_mas: false };
    expect(await sincronizarComprobantes(deps)).toEqual({ copiados: 2 });
    expect(pedidos).toHaveLength(2);
    expect(base.comprobantes().size).toBe(2);
  });

  it("si dice que hay más pero el cursor no avanza, corta en vez de pedir lo mismo 50 veces", async () => {
    paginas[""] = { comprobantes: [recibido(1)], siguiente: "c1", hay_mas: true };
    paginas.c1 = { comprobantes: [recibido(1)], siguiente: "c1", hay_mas: true };
    await sincronizarComprobantes(deps);
    expect(pedidos).toHaveLength(2);
  });

  it("copiar dos veces lo mismo no duplica, y la anulación llega", async () => {
    paginas[""] = { comprobantes: [recibido(1)], siguiente: "c1", hay_mas: false };
    await sincronizarComprobantes(deps);
    paginas.c1 = { comprobantes: [recibido(1, { anulado: true, anulado_en: "2026-12-04 09:00:00", motivo_anulacion: "Se borró el pago", actualizado_en: "2026-12-04 09:00:00" })], siguiente: "c1b", hay_mas: false };
    await sincronizarComprobantes(deps);
    expect(base.comprobantes().size).toBe(1);
    expect(base.comprobantes().get(numero(1))).toMatchObject({ anulado: true, anuladoEn: "2026-12-04 09:00:00", motivoAnulacion: "Se borró el pago" });
  });

  it("un anulado no vuelve a vigente y su contenido no cambia, aunque VEZZA mande otra cosa", async () => {
    paginas[""] = { comprobantes: [recibido(1, { anulado: true, anulado_en: "2026-12-04 09:00:00", motivo_anulacion: "Se borró el pago" })], siguiente: "c1", hay_mas: false };
    await sincronizarComprobantes(deps);
    const distinto = recibido(1);
    (distinto.datos as Record<string, unknown>).concepto = "Otro concepto";
    paginas.c1 = { comprobantes: [distinto], siguiente: "c1b", hay_mas: false };
    await sincronizarComprobantes(deps);
    const guardado = base.comprobantes().get(numero(1))!;
    expect(guardado.anulado).toBe(true);
    expect((guardado.datos as Record<string, unknown>).concepto).toBe("Mantenimiento · mes 1");
  });

  it("descarta los comprobantes mal formados y guarda el resto de la página", async () => {
    paginas[""] = { comprobantes: [recibido(1), { numero: "0009-00000001", datos: {} }, null, recibido(2, { datos: null })], siguiente: "c", hay_mas: false };
    expect(await sincronizarComprobantes(deps)).toEqual({ copiados: 1 });
    expect([...base.comprobantes().keys()]).toEqual([numero(1)]);
  });

  it("si la base falla a mitad de una página, no queda nada a medias y el cursor no avanza", async () => {
    paginas[""] = { comprobantes: [recibido(1), recibido(2)], siguiente: "c2", hay_mas: false };
    base.estado.falloAlCrear = numero(2);
    await expect(sincronizarComprobantes(deps)).rejects.toThrow("falla la base");
    expect(base.comprobantes().size).toBe(0);
    expect(base.sincronizacion().size).toBe(0);
    // La próxima copia repite la página entera y ahora sí entra.
    base.estado.falloAlCrear = null;
    expect(await sincronizarComprobantes(deps)).toEqual({ copiados: 2 });
  });

  it("nunca corren dos copias a la vez", async () => {
    paginas[""] = { comprobantes: [recibido(1)], siguiente: "c1", hay_mas: false };
    const [a, b] = await Promise.all([sincronizarComprobantes(deps), sincronizarComprobantes(deps)]);
    expect(a).toBe(b); // la segunda llamada recibe la misma copia en curso
    expect(pedidos).toHaveLength(1);
  });

  it("sin la conexión configurada no pide nada", async () => {
    delete process.env.VEZZA_TOKEN;
    expect(await sincronizarComprobantes(deps)).toEqual({ copiados: 0 });
    expect(pedidos).toHaveLength(0);
  });
});

describe("listarComprobantes y obtenerComprobante", () => {
  let base: ReturnType<typeof baseEnMemoria>;
  let respuesta: () => Response;
  let deps: Dependencias;

  beforeEach(() => {
    process.env.VEZZA_URL = "https://vezza.test";
    process.env.VEZZA_TOKEN = "vz_token-de-prueba";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    base = baseEnMemoria();
    respuesta = () => json(200, { data: { comprobantes: [recibido(1), recibido(2)], siguiente: "c2", hay_mas: false } });
    deps = { cliente: base.cliente, pedir: (async () => respuesta()) as typeof fetch };
  });
  afterEach(() => {
    delete process.env.VEZZA_URL;
    delete process.env.VEZZA_TOKEN;
    vi.restoreAllMocks();
  });

  it("copia primero y lista del más nuevo al más viejo", async () => {
    const lista = await listarComprobantes(deps);
    expect(lista.desactualizado).toBe(false);
    expect(lista.comprobantes.map((c) => c.numero)).toEqual([numero(2), numero(1)]);
    expect(lista.copiadoEn).toBeInstanceOf(Date);
  });

  it("si VEZZA no responde, igual muestra lo ya guardado y lo marca desactualizado", async () => {
    await listarComprobantes(deps);
    respuesta = () => json(500, { error: "x" });
    const lista = await listarComprobantes(deps);
    expect(lista.desactualizado).toBe(true);
    expect(lista.comprobantes).toHaveLength(2);
  });

  it("un token rechazado no borra lo ya copiado", async () => {
    await listarComprobantes(deps);
    respuesta = () => json(401, { error: "Token inválido" });
    const lista = await listarComprobantes(deps);
    expect(lista.desactualizado).toBe(true);
    expect(lista.comprobantes).toHaveLength(2);
    expect(base.comprobantes().size).toBe(2);
  });

  it("sin la conexión configurada lista lo guardado sin marcarlo como desactualizado", async () => {
    await listarComprobantes(deps);
    delete process.env.VEZZA_URL;
    const lista = await listarComprobantes(deps);
    expect(lista.desactualizado).toBe(false);
    expect(lista.comprobantes).toHaveLength(2);
  });

  it("obtiene uno completo; un número raro o inexistente da null", async () => {
    await listarComprobantes(deps);
    expect(await obtenerComprobante(numero(1), deps)).toMatchObject({ numero: numero(1), concepto: "Mantenimiento · mes 1", emisor: { nombre: "VEZZA" } });
    expect(await obtenerComprobante(numero(99), deps)).toBeNull();
    expect(await obtenerComprobante("../../etc/passwd", deps)).toBeNull();
    expect(await obtenerComprobante("0001-1", deps)).toBeNull();
  });
});
