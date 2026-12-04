-- CreateTable
CREATE TABLE "vezza_comprobantes" (
    "numero" TEXT NOT NULL,
    "emitido_en" TEXT NOT NULL,
    "anulado" BOOLEAN NOT NULL DEFAULT false,
    "anulado_en" TEXT,
    "motivo_anulacion" TEXT,
    "actualizado_en" TEXT NOT NULL,
    "datos" JSONB NOT NULL,
    "copiado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vezza_comprobantes_pkey" PRIMARY KEY ("numero")
);

-- CreateTable
CREATE TABLE "vezza_sincronizacion" (
    "clave" TEXT NOT NULL,
    "valor" TEXT,
    "actualizado_en" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vezza_sincronizacion_pkey" PRIMARY KEY ("clave")
);

