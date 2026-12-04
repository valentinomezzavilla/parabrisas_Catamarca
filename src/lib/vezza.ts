// Cuenta del negocio con VEZZA (quien hizo y mantiene este sistema), leída del admin de VEZZA con el token de este sistema.
// El token nunca sale del servidor. Es solo informativo: el pago se hace en el portal de VEZZA, a donde "Acceder" lleva al dueño.

const TIEMPO_MAXIMO_MS = 8_000;
const TIEMPO_ACCESO_MS = 5_000; // el dueño espera en una pestaña en blanco: no más que esto

export interface SuscripcionVezza {
  plan: string;
  descripcion: string | null;
  monto: string;
  moneda: string;
  frecuencia: "mensual" | "anual";
  modalidad: "debito" | "transferencia";
  debito_activo: boolean;
  estado: "activa" | "pausada" | "cancelada";
  fecha_inicio: string | null;
  dia_vencimiento: number | null;
  pago_hasta: string | null;
  cobro_estado: "al_dia" | "por_vencer" | "vencido" | "sin_fecha" | null;
  cobro_dias: number | null;
}

export interface CuentaVezza {
  cliente: { nombre: string };
  suscripciones: SuscripcionVezza[];
  pagos: { fecha: string; concepto: string | null; monto: string; moneda: string; metodo: string | null }[];
  pendientes: { concepto: string | null; monto: string; moneda: string; vencimiento: string | null }[];
  portal_url: string;
}

export type CodigoErrorVezza = "NO_CONFIGURADO" | "TOKEN_INVALIDO" | "SIN_CONEXION";

/** Un fallo con un mensaje que se le puede mostrar tal cual al dueño. */
export class ErrorVezza extends Error {
  constructor(
    public readonly codigo: CodigoErrorVezza,
    mensaje: string,
  ) {
    super(mensaje);
    this.name = "ErrorVezza";
  }
}

type Pedir = typeof fetch;

function configuracion(): { url: string; token: string } {
  const url = process.env.VEZZA_URL?.trim().replace(/\/+$/, "");
  const token = process.env.VEZZA_TOKEN?.trim();
  if (!url || !token) {
    throw new ErrorVezza("NO_CONFIGURADO", "La conexión con VEZZA todavía no está configurada. Avisale a VEZZA para que la active.");
  }
  return { url, token };
}

const opciones = (token: string, metodo: "GET" | "POST", ms: number): RequestInit => ({
  method: metodo,
  headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  signal: AbortSignal.timeout(ms),
});

const sinConexion = () => new ErrorVezza("SIN_CONEXION", "No pudimos conectarnos con VEZZA. Probá de nuevo en unos minutos.");

/** ¿Están cargadas `VEZZA_URL` y `VEZZA_TOKEN`? Sin las dos, el módulo no se conecta (y la copia de comprobantes no corre). */
export function configurado(): boolean {
  return Boolean(process.env.VEZZA_URL?.trim() && process.env.VEZZA_TOKEN?.trim());
}

/**
 * GET a VEZZA con el token del sistema; devuelve `data`. Un token rechazado (401) es `TOKEN_INVALIDO`; cualquier otra falla
 * (red, error de VEZZA, respuesta rota) es `SIN_CONEXION`. El token nunca sale del servidor.
 */
export async function pedirAVezza<T>(ruta: string, pedir: Pedir = fetch): Promise<T> {
  const { url, token } = configuracion();
  let res: Response;
  try {
    res = await pedir(`${url}${ruta}`, opciones(token, "GET", TIEMPO_MAXIMO_MS));
  } catch (e) {
    console.warn("[vezza] no respondió:", e instanceof Error ? e.message : e);
    throw sinConexion();
  }
  if (res.status === 401) {
    throw new ErrorVezza("TOKEN_INVALIDO", "VEZZA no reconoce este sistema. Avisale a VEZZA para que revise la conexión.");
  }
  const cuerpo = res.ok ? ((await res.json().catch(() => null)) as { data?: T } | null) : null;
  if (!cuerpo?.data) {
    console.warn("[vezza] respondió con un error:", res.status);
    throw sinConexion();
  }
  return cuerpo.data;
}

/** El estado de la cuenta del negocio con VEZZA. Lanza `ErrorVezza` si no se puede leer. */
export function obtenerCuenta(pedir: Pedir = fetch): Promise<CuentaVezza> {
  return pedirAVezza<CuentaVezza>("/api/sistema-cuenta", pedir);
}

/**
 * A dónde mandar al dueño para pagar: un link de un solo uso que lo deja adentro del portal de VEZZA sin pedirle la contraseña
 * (VEZZA lo da a cambio del token de este sistema) o, si VEZZA no lo da, el portal común, donde ve el login. Un fallo de VEZZA
 * nunca le impide llegar a pagar. Solo se sigue un link del propio VEZZA.
 */
export async function urlDelPortal(pedir: Pedir = fetch): Promise<string> {
  const { url, token } = configuracion();
  try {
    const res = await pedir(`${url}/api/sistema-acceso`, opciones(token, "POST", TIEMPO_ACCESO_MS));
    const link = res.ok ? ((await res.json().catch(() => null)) as { data?: { url?: unknown } } | null)?.data?.url : null;
    if (typeof link === "string" && new URL(link).origin === new URL(url).origin) return new URL(link).href;
    console.warn("[vezza] no dio el link de acceso al portal:", res.status);
  } catch (e) {
    console.warn("[vezza] no respondió al pedir el acceso al portal:", e instanceof Error ? e.message : e);
  }
  return `${url}/clientes`;
}

/** "25000.00" + "ARS" → "$ 25.000". */
export function montoVezza(monto: string, moneda: string): string {
  const n = Number(monto);
  if (!Number.isFinite(n)) return "—";
  try {
    return n.toLocaleString("es-AR", { style: "currency", currency: moneda, maximumFractionDigits: 0 });
  } catch {
    return `${n.toLocaleString("es-AR")} ${moneda}`;
  }
}

/** "2026-12-15" → "15/12/2026". Es un día sin hora: se parte el texto, no se pasa por Date (que lo correría por la zona horaria). */
export function diaVezza(dia: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dia ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** "2026-12-05" → "5 de diciembre de 2026" (como en el comprobante de VEZZA). Vacío si no es un día válido. */
export function diaLargoVezza(dia: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dia ?? "");
  const mes = m ? MESES[Number(m[2]) - 1] : undefined;
  return m && mes ? `${Number(m[3])} de ${mes} de ${m[1]}` : "";
}

/** "faltan 3 días" / "vence hoy" / "venció hace 2 días". */
export function diasVezza(dias: number | null | undefined): string {
  if (dias === null || dias === undefined) return "";
  if (dias === 0) return "vence hoy";
  const n = Math.abs(dias);
  const unidad = n === 1 ? "día" : "días";
  return dias < 0 ? `venció hace ${n} ${unidad}` : `faltan ${n} ${unidad}`;
}
