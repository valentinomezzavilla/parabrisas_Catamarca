import type { UsuarioSesion } from "@/modules/usuarios/usuario.service";
import type { AlertaPago } from "@/modules/vezza/alerta";
import type { Aviso } from "./avisos";

declare global {
  namespace Express {
    interface Locals {
      /** Usuario del panel; lo completan `verificarSesion` y `requerirRol`. */
      usuario?: UsuarioSesion;
      avisoPendiente?: Aviso | null;
      ruta?: string;
      /** Vencimiento del pago a VEZZA (solo Admin, al abrir una pantalla); lo completa `alertaVezzaDelPanel`. */
      alertaVezza?: AlertaPago | null;
    }
  }
}

export {};
