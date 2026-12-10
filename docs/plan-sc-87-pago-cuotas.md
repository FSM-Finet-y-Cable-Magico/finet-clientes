# sc-87 — Pago de cuotas de convenios en el Portal

Historia: <https://app.shortcut.com/doblepera/story/87> · Rama: `sc-87-pago-cuotas-convenio` (desde
`main`, `3a8f4c0`).

**Regla de trabajo:** solo se cambia Finet Clientes. El CRM no se toca: el Portal usa su API interna
con un usuario por empresa ([`pendientes-crm-sc-87.md`](pendientes-crm-sc-87.md)).

## Decisiones

| Tema | Decisión |
|---|---|
| Qué cuota | Cualquiera con saldo, no solo la primera (revisión del 02-12) |
| Factura completa con convenio | Hay que elegir el convenio, aunque haya uno. Solo si el convenio no debe más que la factura y es el único abierto |
| Varios convenios | Se ofrece cada uno por separado |
| Consulta pública | Convenios visibles por RUT y por enlace del portal |
| Saldo por cuota | El del CRM, según sus imputaciones; el Portal no reparte pagos |
| Destino del pago | Va en la orden de compra, y el CRM lo registra en la cuota o en el convenio |
| No se pudo consultar el convenio | La factura no se cobra; se puede reintentar |
| Datos que no cuadran | La factura no se cobra en línea |
| Prórrogas, facturas sin convenio, avisos y «Mi deuda» | Sin cambios |

## Estado

- [x] Leer los convenios y los saldos del CRM (`common/convenios/`, `common/g8/`)
- [x] Cobrar una cuota o la factura completa con convenio (`pagos.service.ts`)
- [x] Registrar en el CRM en una sola operación, sin duplicar al reintentar
- [x] Selección en `/pagar`, resultado, reintento y comprobante
- [x] Pruebas unitarias de backend y vista
- [x] Revisión del CRM del 10-12: pago completo con excedente, `duplicate`, reintentos y anulación
- [ ] Prueba de punta a punta con el código del CRM y Webpay de integración, con Finet y Cable Mágico
- [ ] En producción: el usuario del Portal de cada empresa (lo crea el CRM) en el `.env` del Portal
