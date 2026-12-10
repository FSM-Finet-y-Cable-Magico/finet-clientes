# sc-87 — Qué usa el Portal del CRM

El Portal paga cuotas de convenios **sin cambios en el CRM**: usa la API interna que ya usan sus
pantallas (revisado en `Team_8---CRM` `main` `f54abb6`). Responde a las revisiones del CRM del 02-12 y
del 10-12. **Necesita el CRM desplegado con `a5fb5c1`** (03-12: excedentes y reintentos): con uno
anterior, el pago de una factura que debe más que su convenio se rechaza y se anula.

## Lo que necesita

Un usuario del CRM por empresa, con rol **Comercial** (lo crea el CRM), en el `.env` del Portal:
`INTEGRACION_G8_FINET_USUARIO` / `INTEGRACION_G8_FINET_CLAVE` y
`INTEGRACION_G8_CABLE_MAGICO_USUARIO` / `INTEGRACION_G8_CABLE_MAGICO_CLAVE`.

Sin ese usuario, las facturas con convenio muestran «No pudimos consultar su convenio» y no se
cobran. Las facturas sin convenio se pagan como siempre. Cada login rechazado queda como
`LOGIN_FALLIDO` en el CRM; tras un rechazo, el Portal espera un minuto antes de volver a probar.

## Qué ruta usa para qué

| Para qué | Ruta del CRM |
|---|---|
| Qué convenios tiene la factura y, antes de anular, si el cargo ya figura en ella | `GET /api/integrations/g2/invoices/:id` (clave G2) |
| Entrar con el usuario de la empresa (token de 8 h, solo en memoria) | `POST /api/auth/login` |
| Saldo, imputado y estado de cada cuota (aplicaciones menos reversas) | `GET /api/commercial/agreements/:id/allocations` |
| Registrar el pago de una cuota o del convenio completo, con imputaciones, estados y auditoría, en una transacción | `POST /api/billing/payments` |
| Registrar el pago de una factura sin convenio | `POST /api/integrations/g2/payments` (como antes) |

## La revisión del 02-12

| Punto | Cómo queda |
|---|---|
| P1 · saldo real por cuota | Lo da el CRM (imputaciones netas de reversas). Se ofrece cualquier cuota con saldo |
| P1 · registro atómico | Un solo `POST /api/billing/payments` con `idCuota` o `idConvenio` |
| P1 · concurrencia | Transacción serializable del CRM: el segundo pago de la misma cuota se rechaza y se anula en Webpay |
| P2 · varios convenios | Cada convenio se ofrece por separado y el cliente elige uno |
| P2 · «no pudimos consultar» ≠ «sin convenio» | Si el detalle o las imputaciones no responden, la factura no se cobra y se puede reintentar |

## La revisión del 10-12

| Punto | Cómo queda |
|---|---|
| Factura que supera al convenio | Se paga completa, en un solo pago; el CRM aplica lo que sobra a la factura |
| `duplicate` del CRM | Se lee y se propaga: no se repite la confirmación al cliente |
| Reintentos | Se manda lo mismo y lo compara el CRM. Un 409 queda pendiente, aunque el código esté en la factura |
| Anulación | Solo con 400, 404 o 422 y si el cargo no figura en la factura; si no se sabe, pendiente |

**No se cobra en línea** (el cliente ve «escríbenos»):

- la factura completa con dos convenios abiertos (quedaría pagada con cuotas del otro pendientes) o
  con centavos. Las cuotas sí se pagan;
- una cuota que el CRM deja en revisión o que tiene centavos (Webpay cobra pesos enteros);
- un convenio que debe más que la factura.

## Para revisar un pago de convenio

La orden de compra dice a qué corresponde: `F<factura>-C<convenio en base36>Q<cuota>-<azar>`, con
`Q0` para la factura completa. Ejemplo: `F101-C5Q1-ab12cd34` = factura 101, convenio 5, cuota 1. Es
el `codigo_transaccion` del pago en el CRM, que no se puede repetir. En la auditoría del CRM queda
como `REGISTRAR_PAGO` y `REGISTRAR_PAGO_CUOTA`, hecho por el usuario del Portal de esa empresa.
