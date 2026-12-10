# Preparación de Google Play Billing

Este código prepara la verificación de suscripciones y el límite mensual de consultas de IA. No habilita Billing por defecto y no despliega el Apps Script.

## Propiedades de Apps Script

Configurar sólo cuando exista el producto en Play Console y la versión Android compatible esté lista:

- `PLAY_BILLING_ENABLED=true`
- `PLAY_SUBSCRIPTION_PRODUCT_IDS=<id del producto de suscripción>` (se admiten varios IDs separados por comas)
- `AI_MONTHLY_SUMMARY_LIMIT=<límite acordado de consultas nuevas al mes>` (entero de 1 a 1000; es obligatorio y no tiene un valor implícito)
- `PLAY_ENTITLEMENT_CACHE_SECONDS=300` (opcional; se limita a 60–3600 segundos)

El mes de consumo se calcula con `America/Montevideo`. Las respuestas que ya están en la caché compartida de Apps Script no consumen cupo. Las solicitudes que necesitan generar/actualizar un resumen reservan el cupo antes de llamar proveedores; un error posterior también consume esa reserva porque el cargo externo puede haber ocurrido aunque la respuesta no haya llegado.

## Permisos y proyecto

La implementación consulta `purchases.subscriptionsv2.get` para el paquete fijo `uy.federico.mispartidos`. El proyecto de Apps Script debe estar desplegado para ejecutarse con la cuenta propietaria del script, y esa cuenta debe tener los permisos necesarios sobre la aplicación en Play Console.

Si el manifiesto tiene `oauthScopes`, agregar sin quitar los permisos existentes:

- `https://www.googleapis.com/auth/androidpublisher`
- `https://www.googleapis.com/auth/script.external_request`

También se debe habilitar Google Play Android Developer API en el proyecto de Google Cloud asociado a Apps Script y autorizar nuevamente los alcances. El repositorio no incluye el manifiesto ni configuración del proyecto desplegado, por lo que esos permisos todavía no están verificados.

## Contrato HTTP

Las acciones de Billing usan `POST` con `Content-Type: application/json`. El `ACCESS_TOKEN` del intermediario se conserva en el campo `token`; el token de compra va sólo en el cuerpo y no se escribe en Script Properties.

Verificar compra:

```json
{
  "action": "verifyPlayPurchase",
  "token": "<ACCESS_TOKEN>",
  "purchaseToken": "<purchase token de Google Play>"
}
```

Resumen premium: misma estructura, con `action: "matchSummary"`, `purchaseToken` y los campos de partido (`fixtureId`, `local`, `visitante`, `fecha`, etc.). El backend vuelve a exigir una suscripción válida antes de cada uso; la verificación positiva se cachea por un máximo de cinco minutos. El contador mensual se asocia a un hash SHA-256 del token de compra.

Esta etapa valida el pago y evita consumo de IA sin suscripción activa; no reemplaza el `ACCESS_TOKEN` compartido que hoy usa el resto de la app ni implementa autenticación por usuario o Play Integrity. Antes de una publicación pública hay que definir esa protección para las acciones gratuitas y el abuso automatizado del endpoint de verificación. El token de compra se debe enviar sólo por HTTPS en el cuerpo POST, nunca en parámetros de URL ni en logs.

## Compatibilidad de lanzamiento

Mientras `PLAY_BILLING_ENABLED` no sea `true`, la ruta GET anterior de `matchSummary` sigue funcionando y las nuevas rutas POST de Billing quedan deshabilitadas. Al habilitar Billing, GET `matchSummary` se rechaza; Android debe estar actualizado para enviar POST y token de compra. No habilitar esta propiedad ni publicar el script antes de tener esa APK lista y el producto de Play configurado.

## Simulaciones

```sh
node apps-script/transmission.test.js
node apps-script/play-billing.test.js
```
