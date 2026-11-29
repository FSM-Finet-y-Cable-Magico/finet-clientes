# sc-87 — Lo que hay que pedirle al CRM

El Portal paga cuotas **sin cambios en el CRM**, con compromisos. Este documento dice cuáles son,
qué hay que hacer mientras tanto y qué pedir. Revisado en `Team_8---CRM` `main` `e4e4239`; no se
verificó la versión desplegada en la VPS.

## Qué no se cumple de la historia hoy

| Criterio de la historia | Qué pasa hoy | Se resuelve con |
|---|---|---|
| La cuota queda `PAGADA` en el CRM | **No.** El pago queda en la factura; la cuota sigue pendiente hasta que un administrador la impute | Pedido 1 |
| Pago completo sin cuotas pendientes de conciliación manual (regla de Benjamín) | **No.** La factura queda `Pagada` y las cuotas pendientes en el CRM | Pedido 1 |
| Aplicación y auditoría en la misma transacción | **No.** Son dos pasos | Pedido 1 |
| Dos intentos simultáneos no sobrepagan la cuota | La factura nunca se sobrepaga. Una cuota sí puede pagarse dos veces: el segundo pago cubre en la práctica la siguiente | Pedidos 1 y 3 |
| Elegir entre varios convenios de una factura | **No.** Con dos convenios abiertos la factura queda "en revisión" y no se cobra | Pedido 2 |

## Mientras tanto: imputar en el CRM

Después de cada pago de convenio, un **administrador** del CRM lo imputa a la cuota en la pantalla de
imputación (usa el `id_pago`). La orden de compra dice a qué corresponde:

`F<factura>-C<convenio en base36>Q<número de cuota>-<azar>` · `Q0` = factura completa

Ejemplo: `F101-C5Q1-ab12cd34` = factura 101, convenio 5, cuota 1.

Lista de pagos de convenio (solo lectura):

```sql
SELECT id_pago, id_factura, monto, fecha_pago, codigo_transaccion
FROM pago
WHERE codigo_transaccion ~ '^F[0-9]+-C[0-9a-z]+Q[0-9]+-'
ORDER BY fecha_pago DESC;
```

El Portal también deja `PAGO_CUOTA_POR_IMPUTAR` en `log_auditoria`, pero la lista completa es la
consulta de arriba: un registro recuperado tras un corte no repite esa anotación.

Imputar **a la cuota que indica la orden**. El Portal no depende de esa imputación para saber qué
falta pagar.

## Cómo calcula el Portal el saldo de una cuota

Lee `GET /api/integrations/g2/invoices/:id` (ya existe) y reparte, en orden de vencimiento y número,
los pagos de la factura hechos desde el día de aprobación del convenio. Una cuota `PAGADA` no se
cobra. No se ofrece el pago ("en revisión") si hay una cuota `CANCELADA`, si lo pendiente supera el
saldo de la factura o si hay dos convenios abiertos.

Límites conocidos:

- Un pago de la factura hecho el mismo día de la aprobación, pero antes, se cuenta como abono.
- No ve las reversas de imputaciones, solo los pagos y el estado de la cuota.
- Si el detalle no responde, la factura se ofrece completa y sin convenio, como antes.

## Pedidos al CRM, por prioridad

1. **Registrar el destino.** `POST /api/integrations/g2/payments` acepta `id_convenio` e `id_cuota`
   opcionales y aplica pago, cuotas y auditoría en una transacción. Implica:
   - quitar el rechazo en `billing.service.ts` (`registerPayment`) y sumar los campos al DTO G2 (hoy
     responde 400);
   - usar un usuario de integración real: la imputación exige un `idUsuario` existente y hoy es `0`;
   - comparar el destino al repetir `codigo_transaccion` (409 si cambia);
   - en pago completo, aplicar hasta el saldo del convenio y dejar el excedente en la factura
     (`prepareAgreementPayment` hoy lo rechaza);
   - sobrepago o choque simultáneo: responder 4xx distinto de 409, para que el Portal anule el cobro.
2. **Saldo por cuota en la consulta.** Convenios aprobados en las facturas G2, con `saldo` y
   `requiereRevision` por cuota (lógica de `installment-allocation.service.ts`, `detail`). El detalle
   actual muestra como `PENDIENTE` una cuota pagada a medias.
3. **Pagar en orden** también en el CRM.
4. **Recortar el detalle G2:** entrega eventos, cargos y cambios internos que el Portal no usa (los
   descarta).

Cuando exista el pedido 1 hay que cambiar el Portal: mandar `id_convenio`/`id_cuota` en
`registrarPago`. **No antes:** el CRM actual responde 400 y el Portal anularía el cobro.
