# sc-87 — Pago de cuotas de convenios en el Portal

Historia: <https://app.shortcut.com/doblepera/story/87> · Rama: `sc-87-pago-cuotas-convenio` (desde
`main`, `3a8f4c0`).

**Regla de trabajo:** solo se cambia Finet Clientes. El CRM no se toca; lo que haga falta de su lado
se pide, y está en [`pendientes-crm-sc-87.md`](pendientes-crm-sc-87.md).

## Decisiones

| Tema | Decisión |
|---|---|
| Orden | Solo se puede pagar la primera cuota con saldo |
| Factura completa con convenio | Exige elegir el convenio, aunque haya uno. Nada preseleccionado |
| Consulta pública | Convenios visibles por RUT y por enlace del portal |
| Saldo por cuota | Lo calcula el Portal con el detalle G2 (el CRM no lo entrega) |
| Destino del pago | En la orden de compra; el CRM no lo recibe todavía |
| Datos que no cuadran | La factura no se cobra en línea |
| Prórrogas, facturas sin convenio, avisos y "Mi deuda" | Sin cambios |

## Estado

- [x] Leer convenios y calcular saldos (`common/convenios/`, `g8-integracion.service.ts`)
- [x] Cobrar cuota o factura completa con convenio (`pagos.service.ts`)
- [x] Selección en `/pagar`, resultado, reintento y comprobante
- [x] Pruebas unitarias de backend y vista
- [x] Prueba local (29-11): base embebida, CRM simulado y pasarela falsa, 33 comprobaciones; en el
      navegador, selección de cuotas, factura en revisión y anulación en Webpay de integración
- [ ] Ver en el navegador un pago aprobado en Webpay de integración
- [ ] Decidir si el Portal revisa la cuota al volver de Webpay: hoy dos pagos de la misma cuota
      pasan los dos (confirmado en la prueba)
- [ ] QA contra el CRM y Webpay de integración, con Finet y Cable Mágico
- [ ] Verificar en la VPS que `GET …/g2/invoices/:id` responda con la clave del Portal
- [ ] Acordar quién imputa las cuotas en el CRM mientras no reciba el destino
