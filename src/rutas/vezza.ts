import { Router } from "express";
import { diasVezza, diaVezza, ErrorVezza, montoVezza, obtenerCuenta, urlDelPortal } from "@/lib/vezza";
import { avisar } from "@/web/avisos";
import { mostrar } from "@/web/vistas";

// "Acceder a VEZZA": el estado de la cuenta del negocio con VEZZA. Solo Admin (se exige en `src/app.ts`).
export const rutasVezza = Router();

const TITULO = "Acceder a VEZZA";
const formato = { monto: montoVezza, dia: diaVezza, dias: diasVezza };

rutasVezza.get("/", async (_req, res) => {
  try {
    await mostrar(res, "vezza/cuenta", { titulo: TITULO, cuenta: await obtenerCuenta(), error: null, formato });
  } catch (e) {
    if (!(e instanceof ErrorVezza)) throw e;
    await mostrar(res, "vezza/cuenta", { titulo: TITULO, cuenta: null, error: e.message, formato }, 502);
  }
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
