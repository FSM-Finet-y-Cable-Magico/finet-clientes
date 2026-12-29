"use client";

import { useState } from "react";
import { Download, FileText, RefreshCw } from "lucide-react";
import { API_URL } from "@/app/_lib/consts";
import { fechaCalendario } from "@/app/_lib/formato";
import { api } from "@/app/utils/api";

type Documento = {
  estado: "GENERADO" | "EN_PROCESO" | "NO_DISPONIBLE" | "EN_REVISION";
  tipo_documento: "BOLETA" | "FACTURA" | null;
  folio: string | null;
  fecha_emision: string | null;
  descarga_disponible: boolean;
};

const MENSAJE = {
  EN_PROCESO: "En proceso",
  NO_DISPONIBLE: "Documento no disponible",
  EN_REVISION: "Aún no podemos mostrarlo. Consulta más tarde.",
};

const BOTON =
  "inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-primary transition-colors hover:bg-primary/10 disabled:cursor-wait disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * SC-278: la boleta o factura de un pago. Se consulta solo cuando el cliente la
 * pide, no por cada fila al abrir el historial.
 */
export default function DocumentoTributario({
  idPago,
  fecha,
}: {
  idPago: number;
  /** La del pago, ya formateada: distingue un botón de otro al escucharlos. */
  fecha: string;
}) {
  const [documento, setDocumento] = useState<Documento | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ruta = `/portal/pagos/${idPago}/documento-tributario`;

  async function intentar(accion: () => Promise<void>, siFalla: string) {
    setOcupado(true);
    setError(null);
    try {
      await accion();
    } catch {
      setError(siFalla);
    } finally {
      setOcupado(false);
    }
  }

  const consultar = () =>
    intentar(
      async () => setDocumento(await api.get<Documento>(ruta)),
      "No pudimos consultarla. Intenta de nuevo.",
    );

  const nombre = documento?.tipo_documento === "FACTURA" ? "factura" : "boleta";

  const descargar = () =>
    intentar(async () => {
      // Con un enlace directo, si el proveedor falla el cliente quedaría en una
      // página de error fuera del portal.
      const res = await fetch(`${API_URL}${ruta}/pdf`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Error ${res.status}`);
      const url = URL.createObjectURL(await res.blob());
      const enlace = document.createElement("a");
      enlace.href = url;
      enlace.download = `${nombre}-${documento?.folio}.pdf`;
      enlace.click();
      // Safari todavía la está leyendo al volver del click.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }, "No pudimos descargarla. Intenta de nuevo.");

  const generado = documento?.estado === "GENERADO";
  // Si G8 no la va a emitir, volver a consultar no cambia nada.
  const consultable =
    documento?.estado !== "NO_DISPONIBLE" && !documento?.descarga_disponible;

  return (
    <div className="flex flex-col items-start gap-1 text-sm">
      <div role="status">
        {documento ? (
          <p className="text-foreground">
            {documento.estado === "GENERADO" ? (
              <>
                <span className="font-medium">
                  {nombre === "factura" ? "Factura" : "Boleta"} N°{" "}
                  {documento.folio}
                </span>
                {documento.fecha_emision ? (
                  <span className="block text-xs text-muted">
                    Emitida el{" "}
                    {fechaCalendario(documento.fecha_emision, "numerica")}
                  </span>
                ) : null}
                {!documento.descarga_disponible ? (
                  <span className="block text-xs text-muted">
                    El archivo todavía no está disponible.
                  </span>
                ) : null}
              </>
            ) : (
              MENSAJE[documento.estado]
            )}
          </p>
        ) : null}
        {error ? <p className="text-error">{error}</p> : null}
      </div>

      {generado && documento.descarga_disponible ? (
        <button
          type="button"
          onClick={descargar}
          disabled={ocupado}
          aria-label={`Descargar ${nombre} del pago del ${fecha}`}
          className={`${BOTON} -ml-3`}
        >
          <Download size={16} aria-hidden />
          {ocupado ? "Descargando…" : `Descargar ${nombre}`}
        </button>
      ) : null}

      {consultable ? (
        <button
          type="button"
          onClick={consultar}
          disabled={ocupado}
          aria-label={`Consultar${documento ? " de nuevo" : ""} boleta o factura del pago del ${fecha}`}
          className={`${BOTON} -ml-3`}
        >
          {documento ? (
            <RefreshCw size={16} aria-hidden />
          ) : (
            <FileText size={16} aria-hidden />
          )}
          {ocupado
            ? "Consultando…"
            : documento
              ? "Consultar de nuevo"
              : "Consultar boleta o factura"}
        </button>
      ) : null}
    </div>
  );
}
