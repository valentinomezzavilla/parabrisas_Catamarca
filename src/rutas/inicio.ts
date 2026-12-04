import { Router } from "express";
import { hoy } from "@/lib/tiempo";
import { diasVezza, diaVezza, montoVezza } from "@/lib/vezza";
import { cumpleanosDelPanel } from "@/modules/clientes/cliente.service";
import { cristalesConStockBajo } from "@/modules/inventario/cristal.service";
import { numeroWhatsappCliente } from "@/modules/turnos/aviso-cliente";
import { liberarVencidos, listarPagosParaDevolver, marcarDevuelto } from "@/modules/pagos/pagos.service";
import { listarTurnosDelDia } from "@/modules/turnos/turno.service";
import { alertaDePagoVezza } from "@/modules/vezza/alerta.service";
import { mostrar } from "@/web/vistas";

export const rutasInicio = Router();

rutasInicio.get("/", async (_req, res) => {
  await liberarVencidos();
  const fecha = hoy();
  // La alerta de vencimiento del pago a VEZZA es solo para quien puede entrar a "Acceder a VEZZA" (los administradores).
  const puedeVerVezza = res.locals.usuario?.rol === "ADMIN";
  const [turnos, stockBajo, aDevolver, cumpleanos, alertaVezza] = await Promise.all([
    listarTurnosDelDia(fecha),
    cristalesConStockBajo(),
    listarPagosParaDevolver(),
    cumpleanosDelPanel(fecha),
    puedeVerVezza ? alertaDePagoVezza() : null,
  ]);
  const activos = turnos.filter((t) => !["CANCELADO", "AUSENTE"].includes(t.estado));
  const pendientes = activos.filter((t) => t.estado === "PENDIENTE").length;
  await mostrar(res, "panel/inicio", {
    titulo: "Panel",
    fecha,
    turnos,
    activos,
    pendientes,
    stockBajo,
    aDevolver,
    alertaVezza,
    formatoVezza: { monto: montoVezza, dia: diaVezza, dias: diasVezza },
    // Sin un teléfono válido no se puede saludar por WhatsApp: se avisa del cumpleaños igual, sin el botón.
    cumpleanos: cumpleanos.map((c) => ({ ...c, tieneWhatsapp: numeroWhatsappCliente(c.telefono) !== null })),
  });
});

rutasInicio.post("/pagos/:id/devuelto", async (req, res) => {
  await marcarDevuelto(req.params.id);
  res.redirect(303, "/");
});
