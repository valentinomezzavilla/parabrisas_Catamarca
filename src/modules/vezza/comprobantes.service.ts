import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { configurado, pedirAVezza } from "@/lib/vezza";
import {
  detallarComprobante,
  fusionar,
  leerComprobante,
  NUMERO_COMPROBANTE,
  resumirComprobante,
  type DetalleComprobante,
  type ResumenComprobante,
} from "./comprobantes";

// Copia local de los comprobantes de pago que VEZZA le emite al negocio. VEZZA es la fuente: el sistema le pide lo que cambió
// desde la última vez (con un cursor) y lo guarda por número. Repetir la copia no duplica nada y un anulado nunca vuelve a
// vigente. La lista sale de esta base, así que se ve aunque VEZZA no responda.

const CLAVE_CURSOR = "comprobantes_cursor";
const PAGINAS_MAX = 50; // 200 comprobantes por página: alcanza y sobra; si no, sigue en la próxima copia
export const SINCRONIZAR_CADA_MS = 6 * 60 * 60_000;
const ESPERA_AL_ABRIR_MS = 6_000; // al abrir el módulo se espera la copia como mucho esto; si tarda, se muestra lo guardado

/** Lo que usa la copia: la base y el `fetch`. Se pueden reemplazar en los tests. */
export interface Dependencias {
  cliente?: Pick<typeof db, "comprobanteVezza" | "sincronizacionVezza" | "$transaction">;
  pedir?: typeof fetch;
}

interface RespuestaComprobantes {
  comprobantes?: unknown;
  siguiente?: unknown;
  hay_mas?: unknown;
}

let enCurso: Promise<{ copiados: number }> | null = null;

/** Copia lo nuevo de VEZZA. Si ya hay una copia en curso, devuelve esa (nunca corren dos a la vez). Sin conexión configurada, no hace nada. */
export function sincronizarComprobantes(deps: Dependencias = {}): Promise<{ copiados: number }> {
  if (!configurado()) return Promise.resolve({ copiados: 0 });
  enCurso ??= copiar(deps).finally(() => {
    enCurso = null;
  });
  return enCurso;
}

async function copiar({ cliente = db, pedir = fetch }: Dependencias): Promise<{ copiados: number }> {
  let cursor = (await cliente.sincronizacionVezza.findUnique({ where: { clave: CLAVE_CURSOR } }))?.valor ?? "";
  let copiados = 0;
  for (let pagina = 0; pagina < PAGINAS_MAX; pagina++) {
    const r = await pedirAVezza<RespuestaComprobantes>(`/api/sistema-comprobantes${cursor ? `?desde=${encodeURIComponent(cursor)}` : ""}`, pedir);
    const recibidos = (Array.isArray(r.comprobantes) ? r.comprobantes : []).flatMap((c) => leerComprobante(c) ?? []);
    const siguiente = typeof r.siguiente === "string" && r.siguiente !== "" ? r.siguiente : null;
    const avanza = siguiente !== null && siguiente !== cursor;

    // Cada página va en una transacción junto con su cursor: si algo falla, la próxima copia repite la página entera.
    await cliente.$transaction(async (tx) => {
      for (const c of recibidos) {
        const actual = await tx.comprobanteVezza.findUnique({ where: { numero: c.numero } });
        if (actual) {
          await tx.comprobanteVezza.update({ where: { numero: c.numero }, data: { ...fusionar(actual, c), copiadoEn: new Date() } });
        } else {
          await tx.comprobanteVezza.create({
            data: {
              numero: c.numero,
              emitidoEn: c.emitidoEn,
              anulado: c.anulado,
              anuladoEn: c.anuladoEn,
              motivoAnulacion: c.motivoAnulacion,
              actualizadoEn: c.actualizadoEn,
              datos: c.datos as Prisma.InputJsonObject,
            },
          });
        }
        copiados++;
      }
      if (avanza) {
        await tx.sincronizacionVezza.upsert({
          where: { clave: CLAVE_CURSOR },
          create: { clave: CLAVE_CURSOR, valor: siguiente },
          update: { valor: siguiente, actualizadoEn: new Date() },
        });
      }
    });

    if (avanza) cursor = siguiente;
    // Sin cursor nuevo no hay a dónde seguir: se corta, aunque VEZZA diga que hay más (evita pedir 50 veces lo mismo).
    if (r.hay_mas !== true || !avanza) break;
  }
  return { copiados };
}

/** Espera `promesa` hasta `ms`; si tarda más, falla (la promesa sigue por su lado). */
function conLimite<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let temporizador: NodeJS.Timeout;
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error("La copia tardó más de lo esperado")), ms);
    temporizador.unref();
  });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador));
}

export interface ListaComprobantes {
  comprobantes: ResumenComprobante[];
  /** Cuándo llegó lo último que se copió, o `null` si todavía no se copió nada. */
  copiadoEn: Date | null;
  /** `true` si no se pudo traer lo nuevo de VEZZA: la lista es lo que ya estaba guardado. */
  desactualizado: boolean;
}

/** Lo que muestra la lista: copia primero (esperando poco) y siempre responde con lo que hay guardado. */
export async function listarComprobantes(deps: Dependencias = {}): Promise<ListaComprobantes> {
  const cliente = deps.cliente ?? db;
  let desactualizado = false;
  if (configurado()) {
    try {
      await conLimite(sincronizarComprobantes(deps), ESPERA_AL_ABRIR_MS);
    } catch (e) {
      desactualizado = true;
      console.warn("[vezza] no se pudieron copiar los comprobantes:", e instanceof Error ? e.message : e);
    }
  }
  const filas = await cliente.comprobanteVezza.findMany({ orderBy: { numero: "desc" } });
  const ultima = await cliente.sincronizacionVezza.findUnique({ where: { clave: CLAVE_CURSOR } });
  return { comprobantes: filas.map(resumirComprobante), copiadoEn: ultima?.actualizadoEn ?? null, desactualizado };
}

/** Un comprobante completo, o `null` si el número no existe (o no tiene la forma de los de VEZZA). */
export async function obtenerComprobante(numero: string, deps: Dependencias = {}): Promise<DetalleComprobante | null> {
  if (!NUMERO_COMPROBANTE.test(numero)) return null;
  const fila = await (deps.cliente ?? db).comprobanteVezza.findUnique({ where: { numero } });
  return fila ? detallarComprobante(fila) : null;
}

/** Al arrancar el servidor: una copia enseguida y después cada 6 horas. Nunca tira abajo el servidor. */
export function iniciarCopiaPeriodica(): NodeJS.Timeout | null {
  if (!configurado() || process.env.NODE_ENV === "test") return null;
  const copiarYa = () =>
    sincronizarComprobantes().then(
      (r) => {
        if (r.copiados) console.log(`[vezza] comprobantes copiados: ${r.copiados}`);
      },
      (e) => console.warn("[vezza] no se pudieron copiar los comprobantes:", e instanceof Error ? e.message : e),
    );
  void copiarYa();
  return setInterval(copiarYa, SINCRONIZAR_CADA_MS).unref();
}
