# STEEL HORIZON — simulador de combate mech (estilo MechWarrior / BattleTech)

**▶ Jugar ahora:** https://malbot042.github.io/mechwarrior/

Juego en HTML + JavaScript con Three.js y post-proceso CRT (pantalla plana, sin esquinas redondeadas). Se juega como un shooter cenital: **WASD mueve, el ratón apunta y dispara**. Sin ratón, las flechas apuntan y disparan.

## Cómo jugar

No necesita build. Sirve la carpeta con cualquier servidor estático (los módulos ES no cargan desde `file://`):

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

También funciona tal cual en GitHub Pages: la versión publicada de este repositorio está en https://malbot042.github.io/mechwarrior/

### Flujo

**Menú → hangar → misión.** En el menú eliges modo (↑↓ + Enter o teclas 1 / 2 / 3); en el hangar configuras el mech y la misión (mapa, hora y, en batalla, el objetivo); con Enter despliegas. Al terminar, Enter te devuelve al hangar.

### Modos

| Modo | Descripción |
|------|-------------|
| **[1] ENTRENAMIENTO** | Práctica libre para aprender los controles: dianas, lecciones, sin muerte. |
| **[2] BATALLA 5 VS 5** | Tu escuadra contra otra con cuatro objetivos: asalto, defensa, conquista y escolta de convoy. |
| **[3] ESTRATEGIA 6 VS 6** | Diriges una compañía de seis mechs desde un mapa cenital 2D: la despliegas, das órdenes a cada unidad y puedes pilotar cualquiera de ellas. |

### Vista

El juego se juega en **vista táctica** (cenital): cámara fija a máxima apertura que se adelanta hacia donde apunta el torso.

### Apuntado y disparo

- **WASD mueve en los ejes de la pantalla** (W arriba, S abajo, A izquierda, D derecha). Las piernas giran solas hacia esa dirección; si la dirección pedida es muy distinta, el mech casi se detiene para girar antes de avanzar.
- **El ratón apunta el torso**: el torso gira hacia el cursor (como mucho ±109° respecto a las piernas). Si estás parado y apuntas fuera de ese arco, las piernas giran solas hacia la mira.
- **Disparo**: clic izquierdo dispara G1 y clic derecho G2; E dispara G3 (también Espacio/J, F/K y L). Se dispara en cuanto el torso está encarado a la mira (retícula verde, *FUEGO*). Mientras gira, la retícula está en ámbar (*GIRANDO TORSO*).
  - Si bajo el cursor hay un **enemigo visible**, ese es el blanco: los disparos van a su centro, los misiles LRM lo persiguen y las armas que no llegan no disparan (salen como *LEJOS* en el panel de armas).
  - Sin enemigo bajo el cursor es **fuego libre** hacia el punto apuntado: cada arma llega hasta su alcance.
- **Sin ratón**: las flechas apuntan en los ejes de la pantalla (las diagonales también valen) y disparan G1 mientras se mantienen pulsadas.
- **Q / Tab** fijan el enemigo visible más cercano y activan el **seguimiento automático**: el torso lo sigue solo y → / ← pasan al siguiente o al anterior. **R** activa o desactiva el seguimiento, y mover el ratón vuelve al apuntado con ratón.
- Una línea discontinua desde tu mech indica hacia dónde apunta el torso, con el mismo color que la retícula.

### Visibilidad: sólo se fija lo que se ve

En todos los modos, un enemigo sólo se puede **fijar como blanco** (Q/Tab, fijación automática, ratón, misiles guiados, orden "atacad mi blanco") si es **visible**:

1. está en pantalla,
2. está dentro del alcance visual: depende de la hora (≈ 680 m de día, ≈ 590 m al atardecer, ≈ 360 m de noche) y llega a 650 m con **visión térmica**,
3. hay **línea de visión** desde tu mech (edificios, colinas y otros mechs tapan),
4. no está oculto en un bosque a más de 150 m (la térmica sí ve a través del follaje).

Si el blanco deja de verse más de 0,6 s se pierde ("BLANCO PERDIDO"). Los enemigos en pantalla pero no visibles aparecen con un recuadro punteado y atenuado, y en el radar como un punto apagado: el radar sigue detectándolos, pero no puedes fijarlos.

### Propulsores de salto

**Shift** mantenido enciende los propulsores. Todos los mechs (también los de la IA) los llevan, con más potencia cuanto más ligero es el chasis:

| Chasis | Altura con depósito lleno |
|--------|---------------------------|
| HALCÓN | ≈ 34 m |
| CENTINELA | ≈ 32 m |
| TITÁN | ≈ 29 m |
| GOLIAT | ≈ 25 m |

- Al despegar el mech gana un impulso hacia delante y en el aire **conserva la velocidad** (WASD no actúa hasta tocar suelo).
- El **combustible** se gasta mientras empujas (≈ 2 s de depósito) y se recarga en el suelo tras 0,8 s. Cada segundo de propulsión genera **calor** (14/s).
- Puedes **saltar por encima de los edificios** y **aterrizar en las azoteas** (se convierten en suelo y desde arriba se ve más lejos: la línea de visión sale de la cabina). Al salir del borde caes.
- **Aterrizaje brusco**: si tocas suelo a más de 26 m/s las piernas reciben daño. Guarda algo de combustible para frenar la caída.
- HUD: barra **SALTO** con el combustible y la altura sobre el suelo; en vuelo, una línea discontinua marca el punto de aterrizaje. En el hangar, la fila **SALTO** indica la altura que alcanza cada chasis.
- La IA salta para superar obstáculos cuando se atasca y, a veces, para esquivar al recibir impactos.

### Las mismas reglas para todos los mechs

Alcance, visibilidad y enfrentamiento funcionan igual para ti, tus aliados y los enemigos:

| Regla | Jugador | IA (aliados y enemigos) |
|-------|---------|-------------------------|
| Alcance visual (día / atardecer / noche) | ≈ 680 / 590 / 360 m (650 m con térmica) | ≈ 680 / 590 / 360 m (sin térmica) |
| Línea de visión desde la cabina | sí | sí |
| Oculto en bosque a más de 150 m | no se ve (salvo térmica) | no se ve |
| Blanco | enemigo visible más cercano, se mantiene mientras se vea (0,6 s de margen) | igual (los camiones del convoy cuentan como más cercanos para el enemigo) |
| Giro del torso | ±109° respecto a las piernas | igual |
| Disparo | con el torso encarado a la mira (±7°); a un blanco visible o fuego libre | sólo a un blanco visible con el torso encarado, y con la línea de tiro libre de compañeros |
| Alcance de las armas | las que no llegan no disparan | igual |

La IA conoce la posición de los enemigos cercanos por radar (420 m) y se mueve hacia ellos (*BUSCANDO*), pero no puede fijarlos ni dispararles hasta verlos. La única diferencia es la puntería: tus disparos van al centro del blanco y los de la IA tienen dispersión según su pericia, la distancia y si el blanco se mueve o está en el bosque.

### Entrenamiento

Modo libre para practicar sin presión:

- **Sin muerte**: el blindaje se repara poco a poco y, si el mech llegara a caer, se restaura entero.
- **Dianas que reaparecen**: 3 dianas fijas cerca, 2 dianas móviles y un tanque. Cada diana destruida vuelve a aparecer a los 4 s; **N** crea una diana fija más.
- **Blancos armados (O)**: por defecto las dianas no disparan; con O empiezan a devolver el fuego para practicar con presión real.
- **Lecciones** que se marcan solas al hacerlas (I oculta/muestra el panel):
  caminar · cambiar de dirección · apuntar el torso · fijar un blanco · disparar cada grupo · destruir una diana · saltar con propulsores · superar el 70 % de calor · refrigerarse en el agua (si la zona tiene) · derribar un árbol (si hay bosque) · visión térmica.
- Usa el mismo hangar: puedes probar cualquier chasis, configuración, zona y hora.

### Batalla 5 vs 5

Tú (LANZA-1) y cuatro mechs aliados con IA (LANZA-2…5, en azul) contra cinco mechs enemigos (en rojo). En el hangar eliges **mapa**, **hora** y **objetivo**.

| Objetivo | Qué hay que hacer | Victoria | Derrota |
|----------|-------------------|----------|---------|
| **ASALTO** | Capturar el punto ALFA | la captura llega al 100 % | se acaba el tiempo (6 min) |
| **DEFENSA** | Impedir que el enemigo capture ALFA | aguantar hasta el final (6 min) | el enemigo llega al 100 % |
| **CONQUISTA** | Controlar los puntos ALFA, BRAVO y CHARLIE | llegar antes a 250 puntos (cada punto propio suma 1 por segundo) o tener más al acabar los 7 min | el enemigo llega antes a 250 |
| **ESCOLTA** | Llevar 3 camiones por la ruta hasta la EXTRACCIÓN | llegan 2 camiones | se pierden 2 camiones o se acaban los 8 min |

En todos los objetivos, además, gana quien deje al otro **sin refuerzos y sin mechs en pie**.

- **Puntos de captura**: zonas circulares con postes y un haz de luz visible desde lejos. Toman el color de quien los controla y parpadean en naranja cuando están **disputados** (mechs de los dos bandos dentro: la captura se congela).
  - *Asalto/Defensa*: la captura sólo avanza con atacantes dentro y ningún defensor (más rápido con más atacantes, hasta 3); si sólo hay defensores, retrocede.
  - *Conquista*: cada punto tiene una barra de −100 (rojo) a +100 (azul). Con un solo bando dentro se mueve hacia ese lado; al llegar al extremo el punto pasa a ser suyo, y lo sigue siendo hasta que la barra cruza el centro (queda neutral). La IA de ambos bandos se reparte entre los puntos que no controla y a veces vigila los propios.
- **Escolta**: los camiones (blindados, sin armas) arrancan a los 8 s, van en fila manteniendo la distancia y siguen la ruta (en la ciudad, por una calle recta; fuera, se abre un pasillo entre edificios). El enemigo embosca desde un lateral a mitad de ruta y prioriza los camiones. Tus aliados escoltan al camión de cabeza. El HUD muestra el avance de la ruta y el blindaje de cada camión; hay marcadores de **CONVOY** y **EXTRACCIÓN**.
- **Refuerzos**: cada equipo tiene 10. Cada mech destruido gasta uno y reaparece en su base (8 s el jugador, 10 s la IA).
- **Eyección**: cuando tu mech cae, el piloto **sale disparado en una cápsula con paracaídas**. La cámara la sigue hasta que reapareces en la base con un mech nuevo con tu misma configuración. **Z mantenido** (1,2 s) eyecta voluntariamente, aunque gasta un refuerzo. Los mechs de la IA también se eyectan.
- **HUD de batalla**: objetivo y progreso (barra de captura, tres casillas A/B/C con marcador en conquista, o avance del convoy), tiempo, refuerzos y mechs vivos por equipo, marcadores con distancia (se pegan al borde si quedan fuera de pantalla), aliados con chevrón azul y en el radar.
- **Puntuación**: los derribos que haces tú cuentan entero; los de la escuadra, una parte.

#### Órdenes a la escuadra

| Tecla | Orden | Qué hacen tus aliados |
|-------|-------|-----------------------|
| **1** | SEGUIDME | Forman en cuña detrás de ti, igualan tu velocidad y disparan a lo que tengan a tiro |
| **2** | ATACAD MI BLANCO | Todos se lanzan contra tu blanco fijado (fíjalo antes con Q). Al destruirlo vuelven a libre acción |
| **3** | OBJETIVO | Asalto/Defensa: van al punto ALFA y se quedan dentro · Conquista: toman el punto más cercano a ti que no sea vuestro · Escolta: se pegan al convoy |
| **4** | LIBRE ACCIÓN | Comportamiento por defecto según el objetivo de la misión |

Cada orden se confirma por radio (un aliado responde). El panel **ESCUADRA** (bajo el radar) muestra la orden activa y, por aliado, blindaje y estado (SIGUIENDO, ATACANDO, AL PUNTO, COMBATE, AVANZANDO, BUSCANDO, EYECTADO…). El blanco ordenado lleva una marca azul **ESCUADRA** en el HUD.

### Estrategia 6 vs 6

Mismos mapas, horas y objetivos (asalto, defensa, conquista, escolta) que la batalla, pero tú eres el comandante. La unidad 1 (LANZA-1) es el mech que configuras en el hangar; las otras cinco son mechs estándar. El enemigo también tiene seis.

**1. Despliegue** (la simulación está detenida): el mapa muestra la **zona de despliegue** alrededor de tu base. Arrastra cada mech a su sitio, o selecciona varios y haz clic derecho para colocarlos en formación. **Enter** comienza el combate.

**2. Combate** en el **mapa táctico** (cámara ortográfica cenital, norte arriba):

| Entrada | Acción |
|---------|--------|
| Clic · arrastrar una caja | Seleccionar unidades (Mayús añade/quita) |
| 1-6 · 0 / º | Seleccionar unidad por número · toda la compañía (doble pulsación centra la cámara) |
| Clic derecho en el suelo | **Mover** en formación; las unidades disparan a lo que vean mientras avanzan y al llegar **mantienen** la posición |
| Mayús + clic derecho | Añadir un **punto de ruta** |
| Clic derecho sobre un enemigo detectado | **Atacar** ese blanco (lo persiguen hasta destruirlo) |
| H · L | **Mantener** posición · **Libre acción** (comportamiento automático según el objetivo) |
| Espacio | **Pausa táctica**: el tiempo se detiene pero puedes seguir dando órdenes |
| Enter · doble clic | **Pilotar** la unidad seleccionada con los controles normales; **Enter** vuelve al mapa (la unidad queda manteniendo posición) |
| WASD / flechas · rueda / + − · botón central | Desplazar · zoom · arrastrar el mapa; C centra en la selección; clic en el minimapa mueve la vista |

- **Niebla de guerra**: en el mapa sólo aparecen los enemigos que alguna unidad tuya ve (mismas reglas de alcance y línea de visión de siempre). Al perderlos queda un rombo punteado con **?** en su última posición conocida.
- Iconos: rectángulo azul = unidad propia (letra L/M/P/A según la clase, número, rumbo y blindaje); rombo rojo = enemigo. Con una unidad seleccionada se ven su alcance visual y el alcance de sus armas, y las líneas de sus órdenes.
- Las **tarjetas** de abajo muestran cada unidad: blindaje, calor, orden y estado (o la cuenta atrás del refuerzo si ha caído). Un clic la selecciona y un doble clic la pilota.
- Si cae el mech que pilotas, vuelves al mapa. Las unidades derribadas reaparecen en la base con el mismo número mientras queden refuerzos.

### Controles

| Tecla | Acción |
|-------|--------|
| ↑ / ↓ + Enter (o 1 / 2 / 3) | Elegir modo en el menú |
| WASD | Moverse (ejes de la pantalla) |
| Ratón | Apuntar el torso |
| Clic izq. / Espacio / J | Grupo de disparo G1 |
| Clic der. / F / K | Grupo de disparo G2 |
| E / L | Grupo de disparo G3 |
| Flechas | Sin ratón: apuntar y disparar G1 |
| Q / Tab | Fijar el blanco más cercano (seguimiento automático); → / ← siguiente / anterior |
| R | Seguimiento automático on/off |
| Shift (mantener) | Propulsores de salto |
| V | Visión térmica on/off |
| T | Paleta CRT: color / ámbar / fósforo verde |
| Esc / P | Pausa (Enter continuar, H hangar, M menú) |
| 1 · 2 · 3 · 4 | Batalla: órdenes a la escuadra (seguidme · atacad mi blanco · al punto · libre) |
| Z (mantener) | Batalla: eyección voluntaria |
| O · N · I | Sólo entrenamiento: blancos armados · nueva diana · panel de lecciones |


## Hangar

Antes de cada misión configuras el mech y, en el panel **MISIÓN**, el mapa, la hora y (en batalla) el objetivo. Se maneja con teclado (↑↓ elegir fila, ←→ cambiar, G grupo de disparo, R restablecer, Enter desplegar, Esc menú) o haciendo clic en las flechas. Todo se guarda en el navegador.

| Chasis | Clase | Tonelaje | Velocidad | Carga de armas | Monturas (LA / LT / RT / RA) |
|--------|-------|----------|-----------|----------------|------------------------------|
| HALCÓN | Ligero | 35 t | 94 kph | 9 t | E / M / E / E |
| CENTINELA | Medio | 55 t | 72 kph | 15 t | E / M / E / EB |
| TITÁN | Pesado | 75 t | 56 kph | 24 t | EB / M / ME / EB |
| GOLIAT | Asalto | 95 t | 43 kph | 34 t | EB / M / M / EB |

Tipos de montura: **E** energía, **B** balística, **M** misiles. Cada montura solo acepta armas de los tipos indicados. Las toneladas que no gastas en armas se convierten en **disipadores extra** (+0.8 de disipación por tonelada), así que puedes elegir entre más potencia de fuego o más aguante térmico.

| Arma | Tipo | Peso | Daño | Calor | Recarga | Alcance |
|------|------|------|------|-------|---------|---------|
| Láser L | E | 1 t | 3 | 2 | 0.45 s | 160 m |
| Láser M | E | 2 t | 5 | 3.5 | 0.55 s | 240 m |
| Láser G | E | 5 t | 10 | 8 | 1.1 s | 320 m |
| PPC | E | 7 t | 14 | 10 | 2.4 s | 320 m |
| AC/5 | B | 6 t | 5 | 1 | 1.3 s | 280 m |
| AC/10 | B | 10 t | 10 | 3 | 2.0 s | 250 m |
| SRM-4 | M | 2 t | 2.5×4 | 4 | 2.8 s | 180 m (sin guiar) |
| LRM-6 | M | 3 t | 2.6×6 | 5 | 4.0 s | 450 m (guiado) |
| LRM-10 | M | 5 t | 2.6×10 | 7 | 4.5 s | 450 m (guiado) |

Las armas se ven en el modelo 3D (cañones, bobinas de PPC, lanzamisiles en el hombro…) y cambian al instante en el hangar. El panel muestra velocidad, blindaje, disipación, daño alfa, daño por segundo y cuánto tardas en disipar una andanada completa.

## Mapas, hora del día y visión térmica

Se eligen en el panel **MISIÓN** del hangar (filas MAPA y HORA); se pueden combinar libremente con cualquier objetivo.

| Mapa | Terreno |
|------|---------|
| DESIERTO ROJO | Dunas, ruinas industriales, árboles muertos dispersos |
| VALLE FLUVIAL | Dos ríos, lagos, arboledas de pinos y frondosos |
| BOSQUE BOREAL | Bosque muy denso de coníferas cruzado por un río |
| CIUDAD EN RUINAS | Cuadrícula de calles y manzanas con edificios de 8 a 38 m, plazas abiertas (donde se colocan los puntos de captura) y edificios en ruinas. Máxima cobertura: los edificios cortan la línea de visión y se pueden derribar |

| Hora | Efecto |
|------|--------|
| DÍA | Cielo azul, buena visibilidad |
| ATARDECER | Luz rasante naranja, ventanas encendidas |
| NOCHE | Luna y estrellas, niebla oscura, visibilidad corta; el mech enciende focos |

- **Agua**: vadear ríos y lagos reduce la velocidad un 40 % pero **refrigera un 70 % más rápido** (como en BattleTech). Salpicaduras al caminar y en los impactos. Nunca se despliega dentro del agua.
- **Bosques**: los árboles **caen** cuando un mech o tanque los atraviesa. Estar dentro de un bosque da **cobertura**: los enemigos fallan más y no te disparan a más de 150 m.
- **Visión térmica (V)**: renderiza cada objeto según su temperatura con paleta *ironbow* (negro → morado → rojo → naranja → blanco). Los mechs brillan más cuanto más calor acumulan, los restos humean calientes, el agua y el terreno quedan fríos. Imprescindible de noche.

## Sistemas implementados

- **Torso independiente de las piernas**, como en BattleTech.
- **Daño por secciones**: brazos, torsos laterales, torso central y piernas. Si pierdes un brazo o un torso lateral pierdes sus armas; con las piernas dañadas vas más lento; si caen el torso central o las piernas, el mech queda destruido.
- **Calor**: cada disparo calienta. Al llegar al 100 % el reactor se apaga 4 s (la pantalla se llena de estática). El agua y los disipadores extra ayudan.
- **Armas**: láseres (impacto instantáneo), PPC (proyectil rápido), cañones automáticos, SRM (salva directa) y LRM (salva guiada).
- **Enemigos** con IA (acercarse / mantener distancia / flanquear, línea de visión, cobertura del bosque): "Chacal" (ligero), "Merodeador" (medio) y "Coloso" (pesado). Usan los mismos chasis que el jugador. En entrenamiento también hay tanques.
- **Equipos**: IA genérica por bandos; los aliados y enemigos usan los mismos chasis, eligen blanco por cercanía y respetan la línea de visión (no disparan si un compañero se interpone).
- **Edificios destructibles** que bloquean disparos y movimiento.
- **CRT**: scanlines, máscara de apertura RGB, aberración cromática, bloom de fósforo, ruido, parpadeo, banda de refresco, sacudida al recibir impactos y paleta térmica integrada. El HUD también pasa por el filtro.
- **Sonido** sintetizado con WebAudio (sin archivos): armas, explosiones, pasos, árboles, agua, alarmas y zumbido del reactor.

## Estructura

```
index.html        importmap + arranque
lib/              three.js r187 (vendorizado, licencia MIT)
js/main.js        bucle, estado, entidades, armas, IA por equipos, HUD, hangar (UI), entrenamiento, batalla 5 vs 5 (asalto, defensa, conquista, escolta), órdenes de escuadra, eyección, visión térmica, modo estrategia (despliegue, mapa táctico, órdenes por unidad, niebla de guerra)
js/data.js        catálogo de armas y chasis, cálculo de estadísticas
js/hangar.js      escena 3D del hangar
js/crt.js         shader CRT de post-proceso (incluye paleta térmica)
js/world.js       mapas y horas: terreno, ríos/agua, bosques instanciados, ciudad en cuadrícula, cielo, luces, edificios
js/models.js      modelos low-poly de mech (armas visibles según configuración), tanque y camión de convoy
js/hud.js         dibujo 2D del HUD: radar, esquema de daños, armas, calor
js/audio.js       efectos de sonido sintetizados
```

## Ideas para seguir

- Variante de escolta inversa (emboscar un convoy enemigo)
- Progresión: créditos por batalla para desbloquear chasis y armas
- Gamepad, ajustes de sensibilidad, intensidad del efecto CRT
