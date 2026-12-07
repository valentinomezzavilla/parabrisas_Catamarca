import { Router, type NextFunction, type Request, type Response } from "express";
import { diasVezza, diaLargoVezza, diaVezza, ErrorVezza, montoVezza, obtenerCuenta, urlDelPortal } from "@/lib/vezza";
import { alertaDePagoVezza } from "@/modules/vezza/alerta.service";
import { listarComprobantes, obtenerComprobante } from "@/modules/vezza/comprobantes.service";
import { avisar } from "@/web/avisos";
import { mostrar } from "@/web/vistas";

// "Acceder a VEZZA": el estado de la cuenta del negocio con VEZZA y sus comprobantes de pago. Solo Admin (se exige en `src/app.ts`).
export const rutasVezza = Router();

const TITULO = "Acceder a VEZZA";
const formato = { monto: montoVezza, dia: diaVezza, diaLargo: diaLargoVezza, dias: diasVezza };

/**
 * Middleware de todo el panel: deja en `res.locals.alertaVezza` el aviso de vencimiento del pago a VEZZA. El inicio lo muestra
 * cuando vence en 3 días o menos y, si ya venció, el layout del panel abre en cada pantalla la ventana para abonar el saldo vencido.
 * Solo para el Admin, que es quien puede pagar (por el Empleado ni se consulta a VEZZA); solo al abrir una pantalla (GET), así un
 * formulario que vuelve con errores no queda tapado; y no dentro de "Acceder a VEZZA", donde ya están la cuenta y el botón de pagar.
 * No frena el panel: la alerta espera a VEZZA como mucho 2,5 s y, si VEZZA falla, la pantalla se abre sin aviso.
 */
export async function alertaVezzaDelPanel(req: Request, res: Response, next: NextFunction): Promise<void> {
  const enVezza = req.path === "/vezza" || req.path.startsWith("/vezza/");
  if (req.method === "GET" && res.locals.usuario?.rol === "ADMIN" && !enVezza) res.locals.alertaVezza = await alertaDePagoVezza();
  next();
}

/** La lista de comprobantes sale de la base: si falla, la cuenta se sigue viendo (el módulo es solo informativo). */
async function comprobantesONulo() {
  try {
    return await listarComprobantes();
  } catch (e) {
    console.error("[vezza] no se pudieron leer los comprobantes guardados:", e);
    return null;
  }
}

rutasVezza.get("/", async (_req, res) => {
  // La cuenta y la copia de comprobantes se piden a VEZZA a la vez; si la cuenta falla, los comprobantes guardados se ven igual.
  const [resultado, comprobantes] = await Promise.all([
    obtenerCuenta().then(
      (cuenta) => ({ cuenta, error: null }),
      (e: unknown) => {
        if (!(e instanceof ErrorVezza)) throw e;
        return { cuenta: null, error: e.message };
      },
    ),
    comprobantesONulo(),
  ]);
  await mostrar(res, "vezza/cuenta", { titulo: TITULO, ...resultado, comprobantes, formato }, resultado.error ? 502 : 200);
});

// "Pagar en el portal de VEZZA": el formulario abre una pestaña nueva que sigue al portal con la sesión ya iniciada.
rutasVezza.post("/acceder", async (_req, res) => {
  try {
    res.redirect(303, await urlDelPortal());
  } catch (e) {
    if (!(e instanceof ErrorVezza)) throw e;
    avisar(res, e.message, { tono: "peligro" });
    res.redirect(303, "/vezza");
  }
});

// Un comprobante en A4, para imprimirlo o guardarlo como PDF desde el navegador.
rutasVezza.get("/comprobantes/:numero", async (req, res) => {
  const comprobante = await obtenerComprobante(req.params.numero);
  if (!comprobante) return mostrar(res, "errores/404", { titulo: "No encontrado" }, 404);
  await mostrar(res, "vezza/comprobante", { titulo: `Comprobante ${comprobante.numero}`, layout: "impresion", comprobante, formato });
});
