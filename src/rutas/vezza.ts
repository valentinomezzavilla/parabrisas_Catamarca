import { Router } from "express";
import { diasVezza, diaLargoVezza, diaVezza, ErrorVezza, montoVezza, obtenerCuenta, urlDelPortal } from "@/lib/vezza";
import { listarComprobantes, obtenerComprobante } from "@/modules/vezza/comprobantes.service";
import { avisar } from "@/web/avisos";
import { mostrar } from "@/web/vistas";

// "Acceder a VEZZA": el estado de la cuenta del negocio con VEZZA y sus comprobantes de pago. Solo Admin (se exige en `src/app.ts`).
export const rutasVezza = Router();

const TITULO = "Acceder a VEZZA";
const formato = { monto: montoVezza, dia: diaVezza, diaLargo: diaLargoVezza, dias: diasVezza };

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
