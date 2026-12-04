import { configurado, obtenerCuenta, type CuentaVezza } from "@/lib/vezza";
import { alertaDePago, type AlertaPago } from "./alerta";

// La alerta del inicio se arma con la cuenta que da VEZZA. El inicio se abre muy seguido, así que la cuenta se guarda unos minutos
// en memoria y, si VEZZA tarda, el inicio no espera: sigue sin la alerta y la próxima vez ya está lista. Nunca lanza.

const VIGENCIA_MS = 2 * 60_000; // después de pagar, la alerta tarda a lo sumo esto en irse
const VIGENCIA_ERROR_MS = 60_000; // si VEZZA falló, no se vuelve a insistir en cada visita al inicio
const ESPERA_MS = 2_500; // lo máximo que el inicio espera a VEZZA

/** Lo que usa la alerta: el `fetch`, el reloj y cuánto esperar. Se pueden reemplazar en los tests. */
export interface Dependencias {
  pedir?: typeof fetch;
  ahora?: () => number;
  esperaMs?: number;
}

let guardada: { cuenta: CuentaVezza | null; hasta: number } | null = null;
let enCurso: Promise<void> | null = null;

/** Para los tests: olvida lo guardado. */
export function olvidarCuentaGuardada(): void {
  guardada = null;
  enCurso = null;
}

/** Pide la cuenta a VEZZA y la guarda. Una sola a la vez: las visitas que llegan mientras tanto esperan la misma. */
function refrescar({ pedir, ahora = Date.now }: Dependencias): Promise<void> {
  enCurso ??= obtenerCuenta(pedir)
    .then(
      (cuenta) => {
        guardada = { cuenta, hasta: ahora() + VIGENCIA_MS };
      },
      () => {
        guardada = { cuenta: null, hasta: ahora() + VIGENCIA_ERROR_MS };
      },
    )
    .finally(() => {
      enCurso = null;
    });
  return enCurso;
}

/** Espera `promesa` hasta `ms` y sigue igual si tarda más (la promesa continúa por su lado). */
async function esperarComoMucho(promesa: Promise<void>, ms: number): Promise<void> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<void>((ok) => {
    temporizador = setTimeout(ok, ms);
    temporizador.unref();
  });
  await Promise.race([promesa, limite]);
  clearTimeout(temporizador);
}

/** La alerta de vencimiento para el inicio, o `null` si no hay nada que avisar (o no se pudo saber). */
export async function alertaDePagoVezza(deps: Dependencias = {}): Promise<AlertaPago | null> {
  if (!configurado()) return null;
  const ahora = deps.ahora ?? Date.now;
  try {
    if (!guardada || guardada.hasta <= ahora()) await esperarComoMucho(refrescar(deps), deps.esperaMs ?? ESPERA_MS);
    return guardada?.cuenta ? alertaDePago(guardada.cuenta) : null;
  } catch (e) {
    console.warn("[vezza] no se pudo armar la alerta de vencimiento:", e instanceof Error ? e.message : e);
    return null;
  }
}
