<p align="center">
  <img src="macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_1024.png" width="120" alt="Pupu">
</p>

<h1 align="center">Pupu</h1>

<p align="center">
  <b>Un agente de IA personal y de código abierto que vive en tu escritorio de macOS.</b><br>
  Mascota de escritorio con memoria a largo plazo, tareas programadas, control del ordenador y plugins MCP,
  con el modelo que tú elijas.
</p>

<p align="center">
  <img alt="release" src="https://img.shields.io/badge/release-0.1.24-8b5cf6">
  <img alt="platform" src="https://img.shields.io/badge/platform-macOS%2015%2B%20%C2%B7%20Apple%20Silicon-1f6feb">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-2ea043">
  <img alt="flutter" src="https://img.shields.io/badge/Flutter-Dart-027dfd">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>Español</b> · <a href="README.pt.md">Português</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="#capturas">Capturas</a> ·
  <a href="#en-que-se-diferencia-pupu">Diferencias</a> ·
  <a href="#tres-formas">Formas</a> ·
  <a href="#muchas-maquinas-un-panel">Panel</a> ·
  <a href="#funciones">Funciones</a> ·
  <a href="#espacios--aplicaciones-que-se-mantienen-solas">Espacios</a> ·
  <a href="#arquitectura">Arquitectura</a> ·
  <a href="#desarrollo">Compilar</a> ·
  <a href="#datos-y-permisos">Permisos</a> ·
  <a href="#acceso-desde-el-telefono">Teléfono</a> ·
  <a href="#chatear-desde-wechat">WeChat</a> ·
  <a href="#linux">Linux</a> ·
  <a href="#licencia">Licencia</a>
</p>

---

## Capturas

<p align="center">
  <img src="docs/screenshots/desktop-compact-en.png" width="46%" alt="La tarjeta compacta en el escritorio">
  <img src="docs/screenshots/desktop-expanded-en.png" width="46%" alt="La conversación expandida con la lista de tareas">
</p>

## En qué se diferencia Pupu

Casi todos los asistentes de IA son una pestaña que abres. Pupu es un **compañero de IA local primero** que se queda en tu escritorio con forma de personaje pequeño, y conserva justo lo que las demás herramientas tiran:

- **Es una mascota de escritorio, no una ventana de chat.** Un personaje que puedes arrastrar, que asoma por el borde de las ventanas, se anima mientras trabaja y solo abre la conversación cuando haces clic.
- **Memoria a largo plazo que sobrevive a los reinicios.** SQLite local con referencias de origen, ámbitos por proyecto e historial de reemplazos. Puedes inspeccionar, editar, fijar u olvidar cualquier dato.
- **Tareas programadas de verdad, no solo recordatorios.** Déjale ejecutar algo cada mañana, conserva aprobaciones y puntos de control durante la espera y se recupera con cautela si un paso falla.
- **Control real del ordenador.** Carpetas autorizadas, comandos en sandbox con aprobación por comando, control del escritorio y del navegador, búsqueda web y clima.
- **Plugins mediante MCP.** Añade herramientas y skills de terceros desde el Centro de capacidades y desactiva cualquiera sin desinstalar nada.
- **El modelo que quieras.** Se configura conversando; las claves viven en el Llavero de macOS, separadas del historial.
- **También desde el móvil.** El mismo harness del Mac sirve un chat web móvil: mismas sesiones, misma memoria, mismos permisos.
- **Espacios: aplicaciones que se mantienen solas.** Ver [más abajo](#espacios--aplicaciones-que-se-mantienen-solas).

Todo se ejecuta en tu máquina. Sin cuenta, sin backend alojado y sin telemetría.

## Tres formas

Pupu vive en tu escritorio con tres formas. Cambiar entre ellas conserva la conversación, la memoria y los permisos:

- **Mascota de escritorio** — un personaje pequeño que se sienta en el escritorio y asoma por el borde. Al pulsarlo se abre una tarjeta de chat compacta.
- **Isla** — una franja fijada en la parte superior de la pantalla, como un elemento de estado. Pulsa para abrir la conversación, pulsa otra vez para plegarla.
- **Ventana grande** — la ventana completa, con la barra lateral de sesiones, el historial y la lista de tareas.

Las tres leen las mismas sesiones, la misma configuración de modelo y los mismos permisos. Cambiar de forma no crea un segundo agente.

## Muchas máquinas, un panel

Instala Pupu en cada Mac y tendrás tantos Pupus como máquinas. Cada uno es su propio agente —sus sesiones, su memoria, sus permisos—, no una ventana hacia un único cerebro remoto.

La página `http://127.0.0.1:39431/hub` las reúne: cuáles están en línea, cuál está ejecutando un turno, cuándo se usó cada una por última vez. Puedes renombrarlas, quitarlas o reconectar una máquina cuyo túnel cambió de dirección. Pulsa una tarjeta y entras en la conversación de esa máquina; la página de conversación conserva un acceso de vuelta al panel.

<p align="center">
  <img src="docs/screenshots/hub-en.png" width="86%" alt="El panel con cuatro máquinas, una ejecutando un turno y otra fuera de línea">
</p>

La página solo escucha en loopback y no pide cuenta. No puede alcanzar nada salvo las máquinas que este Mac ya tiene emparejadas, y una máquina apagada aparece fuera de línea: no se acumula nada para ella.

## Funciones

- **Live 2.0: voz en tiempo real nativa y un agent en segundo plano.** Live empieza solo con voz, con pantalla compartida y control del ordenador como interruptores independientes. Puede conectar directamente con OpenAI Realtime, Gemini Live o Qwen Realtime, o usar la cadena de voz local estándar con mejor detección de fin de frase y voces del sistema de mayor calidad. Las tareas largas se pueden delegar a un agent en segundo plano mientras sigues hablando; Live anuncia el resultado en voz alta al terminar.
- **Modo Live.** Pulsa la píldora Live del cuadro de escritura y habla mientras Pupu mira la ventana activa y actúa en ella: clics, desplazamiento, texto y atajos, prefiriendo los elementos de accesibilidad a coordenadas adivinadas. Responde en voz alta, vive en un panel flotante arrastrable siempre encima, pide confirmación antes de acciones irreversibles y funciona con modelos de streaming normales sin un modelo de audio en tiempo real. La voz se reconoce en el dispositivo, con detección automática de chino e inglés.

- Un personaje de escritorio arrastrable, que asoma por el borde y adopta una pose de escritura mientras trabaja.
- Una tarjeta de chat compacta y una ventana redimensionable con historial, renombrado, Markdown, selección y copia.
- Un modo isla en la parte superior de la pantalla que comparte conversaciones y preferencias con la ventana principal.
- Interfaz en chino simplificado y tradicional, inglés, español, portugués, japonés y coreano, siguiendo el idioma del Mac o del navegador.
- Configuración del modelo por conversación. Las claves de API viven en el llavero de macOS, separadas del historial.
- Personalidad, memoria y sesiones persistentes, además de recordatorios y acciones programadas.
- El Mac y la web emparejada comparten el mismo "centro de capacidades": activadas por defecto, revocables una a una.
- Acceso a carpetas autorizadas, comandos de proyecto con aprobación, búsqueda web y clima.
- Control de la computadora y del navegador solo cuando se habilita; se piden los permisos de macOS que cada función necesita.
- Delegación opcional de tareas a sesiones de Codex existentes o nuevas, con el resultado de vuelta en la sesión de Pupu que las pidió.
- Reconocimiento de voz local con Apple Speech: el audio no se guarda ni se envía al modelo.
- El cuadro de entrada tiene dos modos: **plan** deja el turno en solo lectura para mirar antes de actuar, y **pensar** escribe tres borradores antes de responder. El mensaje enviado queda marcado con el modo.
- Las tareas de varios pasos llevan una lista. La mantiene el asistente; la franja sobre la conversación muestra el avance y el paso actual, y al abrirla se ve el estado de cada punto, con el atascado señalado aparte.
- La barra lateral busca sesiones por título o por lo que se dijo, y abre la conversación desde el resultado.
- Canales de WeChat y WeCom: vincula un WeChat personal escaneando un código QR, o un bot inteligente de WeCom con su Bot ID y secreto, y chatea desde el teléfono — texto, voz (transcrita), imágenes y archivos — y manda allí los recordatorios de tareas.
- Edición Linux independiente: el mismo harness corre sin ventana con Docker Compose o Node.js 24, con emparejamiento en el navegador, configuración del modelo en la web, carpeta de trabajo, subida de documentos, Espacios y los mismos canales.

Esta es la versión para macOS (también hay una [edición Linux](#linux) independiente). La móvil está en planes; el tiempo de ejecución nativo del escritorio no se puede trasladar tal cual al teléfono.

La versión de prueba actual es para **Apple Silicon, macOS 15 o posterior**. Los equipos Intel no ejecutan el tiempo de ejecución incluido. La versión de prueba tiene firma temporal y no está notarizada: la instalación y sus límites están en la [guía de la versión de prueba](docs/PILOT-GUIDE.md). Que compile no significa que se haya probado en una máquina limpia.

## Espacios — aplicaciones que se mantienen solas

<p align="center">
  <img src="docs/screenshots/space-dashboard-en.png" width="86%" alt="Un Espacio abierto en Pupu: un panel local con el clima y noticias tecnológicas">
</p>

Un **Espacio** es una carpeta local con un `index.html` que Pupu registra como pequeña aplicación. Ahí viven paneles, informes y páginas de herramientas, y Pupu las abre en su propia ventana.

Lo distinto viene ahora: un Espacio puede llevar un **script de actualización**. Decláralo en el `pupu.json` de la carpeta, engánchale una tarea programada, y la aplicación se mantiene al día sola: busca los datos, reconstruye la página, y el punto en la barra lateral solo aparece cuando el contenido cambió de verdad.

```json
{ "refresh": "refresh.mjs", "tasks": ["<id de la tarea programada>"] }
```

Así que puedes pedir «un panel con el clima y las noticias tecnológicas de hoy, actualizado cada mañana» y acabar con una aplicación local real y editable, no con una respuesta de usar y tirar: tus archivos, tu editor, tu git. Pupu registra la carpeta; nunca copia ni se adueña de tus archivos, y quitar un Espacio no borra el directorio salvo que se lo pidas explícitamente.

Las páginas reciben un puente `window.pupuSpace` para lanzar su propia actualización, informar qué está mirando el usuario o ejecutar una tarea declarada.

## Desarrollo

Hace falta macOS, Xcode con las herramientas de línea de comandos, una versión compatible del SDK de Flutter y Node.js para instalar las dependencias del harness. Las versiones de las herramientas están fijadas en la configuración del proyecto y los archivos de bloqueo.

Los scripts usan Flutter en `.dev/flutter` y dejan la caché de desarrollo y los artefactos temporales en `.dev/`. Coloca ahí un SDK de Flutter existente antes de usar los scripts. Esas cadenas de herramientas y cachés locales no entran en el repositorio.

En la raíz del repositorio:

```sh
./scripts/flutterw pub get
npm --cache "$PWD/.dev/cache/npm" --prefix harness ci --ignore-scripts
./scripts/flutterw analyze
./scripts/flutterw test
bash -c 'source scripts/dev-env.sh; node --test --test-concurrency=4 harness/test/*.test.mjs'
./scripts/build.sh
./scripts/run.sh
```

Compilar, reemplazar la app en ejecución y reiniciar:

```sh
./scripts/update.sh
```

Antes de reiniciar, termina lo que tengas en marcha y guarda los borradores sin enviar. Un fallo de compilación no cierra la app en ejecución, y el script de actualización tampoco mata un proceso que no haya salido bien.

La compilación de distribución va a `build/macos/Build/Products/Release/pupu.app`. El script reutiliza la misma salida y borra los artefactos antiguos cuando termina bien; las cadenas de herramientas y cachés reutilizables se quedan en `.dev/`.

## Arquitectura

```text
Interfaz Flutter -> capa de ejecución del agente -> proveedor del modelo
                        |                    |
                  datos locales        herramientas aprobadas
```

- `lib/pupu/`: dibujo y animación del personaje.
- `lib/main.dart`: interacción de escritorio e interfaz de conversación.
- `lib/agent/companion_harness.dart`: el límite de interfaz independiente del modelo.
- `lib/agent/pi_harness.dart`: comunicación con el proceso harness incluido.
- `harness/`: sesiones PI, registro de capacidades, memoria, tareas programadas y herramientas.
- `macos/Runner/`: ventana nativa, permisos, voz e integración con el sistema.

La app de macOS incluye un tiempo de ejecución de Node para el harness, pero **no** el SDK de Dart. Cambiar archivos Dart solo requiere editar texto; para ejecutar Dart o Flutter hace falta la cadena de herramientas en esa máquina.

## Datos y permisos

La personalidad, la memoria, la configuración del modelo, las sesiones, las tareas programadas y los acuses viven en la carpeta de datos de la app; las claves de API en el llavero. Borrar los artefactos de desarrollo no borra los datos de la app.

La memoria a largo plazo usa SQLite local, con referencia de origen, ámbito de proyecto, historial de reemplazos y búsqueda limitada por palabras clave. La página de memoria permite buscar, ver el origen, editar, fijar y olvidar. La memoria antigua en JSON se migra en el primer arranque; los hechos sin origen se marcan como legacy. "Olvidar" borra el hecho y su cadena de reemplazos, sin tocar el historial de chat ni las copias externas. No hay extracción de perfil ni servicios vectoriales activados por defecto. El nombre y el idioma de respuesta guardados explícitamente cuentan como memoria fijada y, dentro de la regla de cuatro elementos y el límite de longitud, acompañan siempre a las peticiones que los necesitan; si se excede, la escritura se rechaza sin tocar lo existente, y se puede desfijar. El diseño y los límites de aceptación están en [local memory v1](docs/memory-v1.md).

Se pueden autorizar varias carpetas y revisarlas en ajustes. Quitar una autorización solo retira el permiso, no borra archivos; autorizar una carpeta padre puede seguir cubriendo sus subcarpetas.

Los comandos de proyecto tienen su propio flujo de aprobación y confianza. El directorio de trabajo actual **no** es una frontera de seguridad por sí solo. La app no aísla cada herramienta con el App Sandbox de macOS: los permisos nativos y los límites de cada herramienta siguen vigentes. No autorices proyectos ni comandos en los que no confíes.

Los comandos se ejecutan de forma predeterminada bajo el aislamiento de Seatbelt. `run_command` puede pedir explícitamente `execution: "host"` para servicios del sistema o acceso fuera del sandbox. El anfitrión nativo pregunta aparte y muestra el comando completo, el directorio de trabajo y el alcance ampliado. El modo host corre como el usuario actual, sin elevar privilegios y sin conservar los límites de archivos del sandbox. Un comando que falló dentro del sandbox no se reintenta automáticamente fuera. El directorio de trabajo debe seguir siendo una carpeta autorizada, y el tiempo límite, la cancelación, el tope de salida y el filtrado de claves de entorno siguen aplicándose.

Las aprobaciones nativas y del teléfono ofrecen "solo esta vez" y un "permitir siempre" con nombre explícito. La confianza de comandos host se aplica a la raíz del proyecto y sus subcarpetas, y no hereda la confianza anterior de carpetas del sandbox. La lectura y el control normales del escritorio pueden confiarse por app instalada, con independencia de elementos, argumentos, ventanas y números de proceso cambiantes; el identificador y la ruta de la app, el proveedor y la capacidad de imagen siguen siendo condiciones. Los scripts, componentes de instalación, terminación de procesos y acciones globales no ligadas a un objeto concreto se siguen aprobando cada vez. Un permiso preciso ya dado no se amplía en silencio; cambiar de alcance requiere consentimiento explícito.

Los interruptores de funciones, el impacto de lo programado y las convenciones de extensión están en el [centro de capacidades](docs/ABILITY-CENTER.md); la política de aprobación y el alcance de la validación, en [aprobaciones de ejecución](docs/EXECUTION-APPROVALS.md). El Mac y la web emparejada comparten el mismo registro de permisos y ambos pueden revocarlo en ajustes. Quitar una carpeta de proyecto quita también el permiso de comandos host de ese proyecto. Revocar solo afecta a las aprobaciones posteriores; **detener** es lo que interrumpe una tarea en marcha. El consentimiento de privacidad y del llavero de macOS lo sigue decidiendo el sistema.

El control de la computadora requiere elegir un objetivo y confirmarlo. Que una herramienta exista no significa que el permiso esté dado: también depende de los permisos del sistema, las apps instaladas, la capacidad del modelo y el soporte del proveedor.

La estructura de parámetros, el resumen de capacidades y el uso de cada herramienta se generan desde el registro vigente; los detalles y ejemplos se pueden pedir cuando hagan falta, en [descripción de capacidades](docs/CAPABILITIES.md).

## Comportamiento de conversación y tareas

Enter envía y Shift+Enter hace un salto de línea. Con el cuadro vacío, las flechas arriba y abajo recuperan lo último dicho. Las acciones rápidas conservan el borrador y los adjuntos sin enviar, y se desactivan mientras trabaja.

Las tareas de varios pasos se anotan en una lista (`update_plan`), donde cada paso está pendiente, en curso, hecho o bloqueado. Mientras quede un paso sin terminar, el turno sigue adelante y no se detiene a medias; solo cierra cuando la lista está completa, cuando lo que queda espera algo tuyo, o cuando lleva varias vueltas en el mismo sitio. "Bloqueado" significa que ese paso necesita algo que está en tus manos, y se informa con sinceridad en vez de reintentar en silencio.

Ocultar la ventana solo oculta; no interrumpe las tareas en segundo plano. Para salir, usa "Salir" en el menú. Tras reiniciar, el historial sigue ahí. La compactación del contexto del modelo no borra el chat visible ni la memoria persistente; el presupuesto de compactación depende del modelo configurado y de la política de la app.

Cuando una petición falla y se reintenta con una nueva, la reutilización de resultados de herramientas ya obtenidos tiene el tope de reintentos de PI. Un comando ya ejecutado no se reproduce solo. Al fallar se deja una nota breve de interrupción en la sesión original, sin volcar la salida del comando en el chat; ver [recuperación de comandos](docs/COMMAND-RECOVERY.md).

Si el modelo entra en repetición y llena la pantalla con la misma frase, el turno se interrumpe de forma activa y deja una línea de explicación, en lugar de dejar que la interfaz se inunde.

Una tarea programada sobrevive a un fallo de búsqueda web, del tiempo o de lectura de una página: el fallo vuelve al modelo como error de herramienta para que pruebe otra fuente, y el resultado entregado se marca como no verificado en vez de darse por completado.

## Integración con Codex

La delegación configurable está en [integración con Codex](docs/CODEX-INTEGRATION.md). Requiere Codex instalado y con sesión iniciada en esa máquina; sus credenciales no se copian a este repositorio.

La línea de comandos de colaboración local puede entregar un mensaje a una sesión de Pupu existente sin tocar la interfaz:

```sh
./scripts/pupu sessions
./scripts/pupu notify --session PUPU_SESSION_ID --message-file MESSAGE_FILE --request-id UNIQUE_ID
./scripts/pupu status UNIQUE_ID
```

Estos avisos son datos de documentos de colaboración externos, no un permiso nuevo del usuario. Los permisos de archivos y comandos siguen sujetos a la misma autorización y aprobación. La colaboración de revisión limita además el alcance a los directorios autorizados elegidos, pero no autoriza por sí misma a fusionar, desplegar ni publicar.

Bajo el mismo usuario, un puente de eventos puede vincular sesiones de Pupu existentes con sesiones de Codex. El vínculo solo se configura en local; la configuración del producto no incluye identificadores de sesión propios de un desarrollador. La instalación y el estado del puente se quedan en `.dev/`.

El puente mira sobre todo eventos del sistema de archivos y del estado del escritorio, y solo hace comprobaciones de solo lectura, con retroceso, cuando hay acuses pendientes. Una cola vacía no dispara comprobaciones ni peticiones al modelo. En estados de error terminal conocidos se pueden aceptar acuses nuevos por la vía de admisión del propio escritorio; si está en ejecución o en estado desconocido, espera. Un cambio en el protocolo interno del escritorio puede exigir actualizar el adaptador.

Con `scripts/pupu codex-status <request-id>` (o la herramienta `codex_delivery_status`) se distingue entre receptor no disponible, sesión ocupada, entregado sin leer y entrega de resultado incierto. Si falta el receptor, se redescubre en una conexión nueva y el acuse conserva su destino e identificador originales. El puente no puede crear una sesión de escritorio inexistente: si el escritorio dice una y otra vez que no hay receptor, recupera o reinicia ese cliente y abre la sesión original; no abras otra para reenviar.

`queued` es encolado en local, `delivered` es recibido por el escritorio y `received` es leído y confirmado explícitamente. Una entrega incierta queda pendiente y no se reproduce sola. Ninguno de esos estados significa que el cambio se haya revisado o aceptado.

## Acceso desde el teléfono (vista previa)

Pupu puede servir el chat web para el teléfono desde **el mismo proceso harness del Mac**, compartiendo el historial, la configuración del modelo, las autorizaciones de carpetas y los límites de herramientas. El chat remoto no crea un segundo agente ni deja que dos procesos escriban a la vez en los archivos de sesión. El teléfono carga primero los 60 mensajes más recientes y pide los anteriores por páginas. El catálogo de capacidades indica que el canal es la web emparejada y que pasa por el puente de aprobación nativo, así que una confirmación remota no se toma por contenido web no confiable.

1. En el Mac, abre **Ajustes → Conexión remota del teléfono** y activa el acceso web.
2. Pulsa **Generar un enlace temporal para el teléfono** y abre esa dirección HTTPS en el teléfono.
3. Introduce el código de emparejamiento de 12 caracteres que muestra el Mac. Vale 5 minutos y una sola vez. En el teléfono puedes elegir sesión larga (predeterminada) o de 24 horas; ambas se revocan desde el Mac. Si borras los datos del navegador hay que emparejar de nuevo.
4. Elige una sesión existente y sigue. Las peticiones de comandos, carpetas y control del escritorio se aprueban dentro de la sesión web. Al elegir una ventana se adjuntan el título de la app y su identificador, y antes de ejecutar el Mac vuelve a comprobar el objetivo.

El servicio solo escucha en `127.0.0.1:39431`, y el conector Cloudflare de versión fija incluido abre el túnel por su cuenta. No hace falta abrir puertos en el router ni instalar un servicio del sistema. El conector se descarga de las versiones oficiales de Cloudflare al empaquetar, se verifica contra un SHA-256 fijo y solo se coloca en el directorio de desarrollo ignorado y en el paquete más reciente de la app, con su licencia distribuida junto a la aplicación.

Sin dominio se usa [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/): al reiniciar el conector cambia el dominio y la disponibilidad no está garantizada. Quick Tunnel no admite SSE, así que el cliente sondea un búfer de eventos acotado mediante un cursor. Para una dirección fija, configura un túnel con nombre y un dominio HTTPS, apúntalo al servicio local de loopback y pon ese origen HTTPS exacto en los ajustes remotos de Pupu. El identificador del túnel, el token y el dominio son configuración local y **nunca** deben escribirse en el repositorio.

Aunque se conozca la dirección, el emparejamiento es obligatorio. El servidor usa cookies HttpOnly + SameSite (con Secure en HTTPS), validación exacta de Host y Origin, protección CSRF, límite de intentos de emparejamiento y una CSP estricta. Solo se persiste el hash del token. El código de emparejamiento y las claves del modelo no aparecen en la API de estado web. La confirmación de la capa de aplicación se ata al dispositivo que la pidió y a ese turno, caduca en cuatro minutos y sirve una sola vez. Las comprobaciones de carpetas y objetivos del Mac se ejecutan otra vez después de aprobar. La confianza de carpetas y la confianza precisa de operaciones se comparten entre el Mac y el teléfono, y lo ya autorizado evita preguntas repetidas; los comandos host nunca heredan la confianza de carpetas.

La admisión de tareas se escribe en disco antes de despachar. Un request id repetido devuelve el acuse original; reconectar no reenvía tareas ni llamadas a herramientas. Las peticiones pendientes del navegador conservan su identificador. Tras reiniciar el harness, una admisión sin terminar se considera interrumpida y no se reproduce. El teléfono solo puede detener la ejecución que inició, sin afectar otro turno en el Mac.

**Límites**: el Mac debe estar encendido, sin dormir y con Pupu en ejecución. Los permisos del sistema de macOS (accesibilidad, grabación de pantalla, el primer diálogo del llavero) se dan en el Mac; una confirmación web no sustituye el consentimiento de Apple. El control del escritorio puede requerir que la sesión gráfica esté desbloqueada. Esta vista previa continúa sesiones existentes y admite Markdown básico, pero no es una transmisión de pantalla, y aún no hay subida de adjuntos ni configuración de modelo o claves en la web. Las tareas largas en el harness compartido serializan las siguientes, aunque el historial sigue siendo legible.

## Chatear desde WeChat

En **Ajustes → Canales de notificación**, la fila de WeChat muestra un código QR: escanéalo con WeChat y confirma en el teléfono. El Pupu de este Mac pasa a ser un contacto privado de WeChat al que puedes escribir — texto, voz (transcrita por WeChat), imágenes y archivos — y adonde también pueden llegar los recordatorios de tareas. La fila de WeCom conecta un bot inteligente con su Bot ID y secreto por conexión persistente.

Los canales son opcionales e independientes entre sí: cada uno tiene su conversación pero comparte memoria, archivos y permisos. No hace falta una URL pública de callback. **Desconectar** conserva credenciales e historial para volver a conectar; **Olvidar** borra las credenciales locales pero mantiene el historial. La plataforma puede rechazar un envío proactivo: mira el estado de entrega en la página de tareas.

## Linux

El harness de Pupu también funciona por su cuenta en Linux, con interfaz de navegador en lugar de ventana de escritorio: Docker Compose ([`linux/compose.yaml`](linux/compose.yaml)) o Node.js 24, emparejado desde el navegador con un código de administrador, modelo configurado en la web, y carpeta de trabajo, subida de documentos, Espacios, canales de WeCom y WeChat y comandos de solo lectura con confirmación por comando. Cada instancia Linux tiene sus propias sesiones, memoria y tareas y no se sincroniza con un Mac. La instalación, las notas de seguridad y la lista completa de operaciones soportadas están en [linux/README.md](linux/README.md).

## Higiene del repositorio

No hagas commit de datos de la app, exportaciones de sesiones, claves de API, rutas locales del desarrollador, configuración local de devoluciones de llamada, SDK ni artefactos de compilación. No pongas notas específicas de una máquina ni artefactos de pruebas en documentos versionados, y usa rutas relativas o marcadores neutros en los ejemplos públicos.

## Desarrollo de interfaz

Antes de cambiar la interfaz, lee la [guía de UI](docs/ui-system.md). Los tokens compartidos, el tema y los paneles, avisos, insignias, superficies de entrada y acciones rápidas reutilizables están en `lib/ui/pupu_ui.dart`, y los componentes de cada función deben reutilizarlos; cualquier excepción se escribe en la guía, sin introducir otra paleta o forma de interacción local. `test/ui_system_test.dart` cubre el hover, los controles desactivados y el foco multilínea, y dibuja vistas previas compactas y expandidas. La hoja de estilos de la web usa las variables semánticas correspondientes y objetivos táctiles más grandes.

Las acciones de escritorio programadas conservan aprobaciones y puntos de control mientras esperan; ver [ejecución programada en el escritorio](docs/SCHEDULED-DESKTOP.md). El procesamiento por lotes en primer plano distingue "acción despachada" de "fallo al observar"; ver [recuperación de fallos de escritorio](docs/DESKTOP-FAILURE-RECOVERY.md).

## Star History

<a href="https://star-history.com/#singrain/pupuagent&Date">
  <img src="https://api.star-history.com/svg?repos=singrain/pupuagent&type=Date" alt="Star History Chart">
</a>

## Licencia

MIT, ver [LICENSE](LICENSE).
