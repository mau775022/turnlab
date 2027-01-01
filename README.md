# TurnLab — Smart Cube Lab

Timer y análisis de solves en vivo para todos los eventos WCA, con laboratorio de vídeo, cubo inteligente por Bluetooth/USB y **cámara móvil como sensor de giros en tiempo real**.

## Requisitos
- Node.js 24 LTS (versión fijada en `package.json` → `engines`, `.nvmrc` y `package-lock.json`; Vercel la respeta al desplegar)
- npm

## Instalar y ejecutar en local
```bash
npm install
npm run dev
```
Abre la dirección que indique Vite. El backend local (Express + WebSocket) escucha en `http://localhost:8787`. Para usar el móvil en la red local con cámara o Bluetooth, sirve por HTTPS:

```bash
npm run dev:https
```

Para compilar y servir solo con el backend Node:
```bash
npm run build
npm start
```

## Despliegue en Vercel
El proyecto se despliega como sitio estático de Vite (`npm run build` → `dist/`). No necesita servidor persistente:

- En Vercel, importa el repositorio y deja el preset **Vite** (o usa el `vercel.json` incluido).
- Los datos de sesiones/solves usan el backend local si existe; en Vercel se guardan en `localStorage` del navegador.
- Los vídeos de **Video Lab** se suben al backend local cuando está disponible; si no hay servidor (Vercel u offline) se guardan en el propio navegador (IndexedDB) y siguen disponibles al recargar. El estado del backend se reintenta periódicamente, así que un corte puntual no deja la app bloqueada en modo offline.
- Las salas en directo detectan automáticamente si no hay backend y usan un **relay seguro en la nube** (MQTT sobre WSS con dos servidores públicos de respaldo: EMQX y HiveMQ). Así la laptop y el móvil pueden estar en redes distintas o con datos móviles, sin configurar nada.
- La cámara del móvil funciona en Vercel porque el sitio se sirve por HTTPS.

## Cámara móvil como sensor (laptop = timer, móvil = cámara)

1. **Laptop:** abre TurnLab desplegado, entra en **Conectar → Puente ordenador ↔ móvil**, elige **Soy la fuente**, escribe un código de sala (o genera uno) y pulsa **Conectar ordenador**.
2. **Invitar al móvil:** al conectar como fuente aparece un **código QR** y los botones **Enlace cámara** / **Enlace espectador**. Escanea el QR con el móvil (o comparte el enlace); el móvil entra directamente en la sala con el rol correcto.
3. **Móvil:** espera a que el botón **Activar cámara** se habilite (la sala tarda un par de segundos en conectar) y pulsa; acepta el permiso. Verás la vista previa con la guía de las caras U/F/R y el indicador de si el ordenador está viendo la cámara.
4. **Encuadre libre:** no hace falta colocar el cubo en un punto fijo. El escáner localiza el cubo por color en cada fotograma y un **cuadrado de detección** (el contorno de las tres caras U/F/R, sin recuadros extra) lo sigue mientras lo mueves, lo acercas o lo alejas; la guía y el muestreo de pegatinas se desplazan y escalan con él. Si quieres afinar a mano, **arrastra sobre la imagen** y usa el deslizador **Cuadrado de detección** (U arriba, F a la izquierda, R a la derecha); el ajuste se guarda en ese móvil. Pulsa **Reiniciar seguimiento** para reiniciar la localización y la calibración.
5. **Laptop:** ve a **Solve** y mantén pulsado Espacio (o el reloj) hasta que se llene la barra y suelta para arrancar (estilo csTimer). El scramble viaja automáticamente al móvil; el móvil calibra los colores y empieza a analizar el cubo. Mientras tanto, en el móvil el escáner va coloreando las pegatinas reconocidas y muestra un destello con cada giro detectado.
6. Cada giro detectado se envía a la laptop y aparece en tiempo real en el **timer**, el **cubo 3D**, el **net 2D**, la tarjeta de **Cámara móvil** con vista previa y el **registro de movimientos**. El móvil muestra además su propia **simulación 3D** del cubo y el resumen de **giros, pausas, pausa máxima, rotaciones, TPS y dobles**. Al completar el cubo, el timer se detiene solo, como con un smart cube. La vista previa del móvil se envía a baja resolución y sin acumular fotogramas antiguos para que no se atasque.
7. Los espectadores que entren con el enlace o el código de sala ven el timer, el cubo y los giros en directo.
8. Si la red se corta un momento (WiFi/datos móviles), la cámara del móvil sigue activa y la sala se reconecta sola; el estado del sensor se vuelve a anunciar a la laptop.

### Consejos y límites de la visión
- Detección visual **experimental para 3×3**, con las caras **U (superior), F (frontal) y R (derecha)** visibles. El cubo puede moverse por el encuadre: el cuadrado de detección lo sigue y la guía se adapta a su posición y tamaño (el auto-ajuste en segundo plano termina de encajar la perspectiva).
- Buena iluminación, sin tapar pegatinas con los dedos y sin mover la cámara durante el solve.
- Si el seguimiento se pierde o la calibración no reconoce el scramble, recoloca el cubo mezclado y pulsa **Reiniciar seguimiento** en el móvil. **Recalibrar colores** vuelve a calibrar con el estado actual del cubo.
- La cámara envía el estado **«¡Cubo resuelto!»** cuando el cubo vuelve a estar resuelto y la laptop lo muestra en la tarjeta de cámara, además del auto-stop del timer.
- Para el analizador de vídeos (2×2, 3×3 y 3×3 OH) sigue disponible la calibración manual con regiones ajustables en **Video Lab**: las caras calibradas siguen al cubo durante el análisis (sin recuadros sobre el vídeo), se detectan giros rápidos de hasta 3 movimientos entre muestras y se indica si el estado final queda resuelto. El reproductor incluye una vista **Full solve** al estilo cubiq: vídeo (sin controles nativos) junto a la **simulación 3D** del cubo sincronizada con la reproducción, reloj y contador de giros, barra con marcas de fase, chips de fase (Cross, F2L 1–4, OLL, PLL; en 2×2 Cara/OLL/PBL), transporte propio (inicio, fase anterior/siguiente, giro anterior/siguiente, play/pausa y velocidad) y una lista de pasos con miniatura isométrica del cubo, algoritmo de cada fase y **giro actual resaltado**; pulsar una fase o un paso salta a su primer giro. Debajo se mantienen las herramientas de marcas, scramble, edición de movimientos, análisis de **giros, pausas, pausa máxima, rotaciones, TPS y dobles**, exportación y guardado.
- No se anuncia detección automática para Megaminx, Pyraminx, Skewb, Square-1, Clock, blindfolded ni cubos grandes.

## Otras funciones
- **Timer** con inspección WCA de 15 s, penalizaciones +2/DNF, medias oficiales y auto-stop al completar el cubo.
- **Inicio manteniendo pulsado** (estilo csTimer) con sensibilidad ajustable (0,1–1,0 s), barra de progreso y aviso al quedar listo; se puede desactivar desde el propio timer o en Ajustes.
- **Registro manual de tiempos** desde el timer (botón *Tiempo manual*): acepta `12.34`, `1:02.50` o solo dígitos (`12345` = 123.45 s), penalización y movimientos opcionales, y lo guarda en la sesión y evento activos con el scramble actual.
- **Cubo inteligente** por Web Bluetooth (GAN, MoYu AI/Weilong, QiYi/X-Man, GoCube, Giiker…), **USB directo** por Web Serial y **puente serie** del servidor local. El módulo Bluetooth se precarga al abrir la app para que el selector del navegador aparezca al instante (sin perder el gesto del clic), hay botón **Buscar otros dispositivos** si el cubo no está en la lista, se detecta la desconexión (evento del cubo y enlace GATT) y la batería se muestra en porcentaje. Los giros hechos con el cubo desconectado del timer (en reposo o en inspección) se conservan al volver a **Solve**, igual que el estado resuelto tras terminar un solve.
- **Sesiones** con estadísticas, historial, importación/exportación y almacenamiento local o en el backend Node.
- **Video Lab** para subir, marcar, analizar y guardar solves desde vídeo, con almacenamiento local en el navegador (IndexedDB) cuando no hay backend. Incluye vista **Full solve** con **simulación 3D sincronizada**, fases con salto directo y **exportar clip** (entre las marcas o el video completo) con tiempo, giros, pausas, rotaciones y TPS opcionales, descargado como MP4 o WebM según el navegador.

## Pruebas
```bash
npm test
npm run build
```
