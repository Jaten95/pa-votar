# pa-votar

Votaciones en vivo: el anfitrión escribe las preguntas, la gente entra con un código, vota desde el celular y el anfitrión abre un sobre para ver quién ganó.

Para usarla: https://jaten95.github.io/pa-votar/

## Cómo funciona

1. **Encuesta**: el anfitrión escribe las preguntas. Cada una puede tener opciones escritas a mano o ser "votar por la gente" (las opciones son los nombres de quienes están en la sala).
   - **Guardar** la sube a Supabase y da un código de 8 letras (tipo `K7MQ-2XPA`). Con ese código se abre desde cualquier celular o PC, se edita y se vuelve a guardar. Se puede guardar incompleta.
   - En el inicio, "Mis encuestas" abre la lista de las guardadas o abiertas en ese dispositivo (la que estás editando dice "Seguir editando"); ahí mismo hay un campo para abrir cualquiera con su código.
   - Solo el código la protege: quien lo tenga puede abrirla, editarla, publicarla o borrarla.
2. **Publicar**: guarda la encuesta y abre una sala con esas preguntas. La encuesta sigue guardada para publicarla otra vez.
3. **Sala**: aparece un código de 5 letras y un QR. La gente entra con el código y su nombre. El anfitrión puede sacar a quien no deba estar.
4. **Iniciar**: desde ahí nadie más puede entrar; solo votan los que ya estaban.
5. **Votar**: cada uno marca su opción. Cuando votan todos, al anfitrión le sale el sobre. Si alguien no vota, el anfitrión puede cerrar la pregunta o sacarlo.
6. **Sobre**: el anfitrión lo toca, se parte el sello, sale la tarjeta con el ganador (o el empate) y los votos de cada opción.
   - **Empate**: sale "Hubo empate entre…" y el botón **Desempatar**, que vuelve a votar la misma pregunta solo entre los empatados, con las mismas personas ("Desempate de la pregunta N"). Se puede desempatar las veces que haga falta, o dejar el empate y seguir. En el resumen queda el ganador final y si salió de un desempate.
7. **Espera**: cada participante ve por quién votó y quién falta por votar (no por qué votaron los demás). Cuando votan todos le sale un sobre cerrado, que se abre en su pantalla cuando el anfitrión abre el suyo.
8. **Siguiente**: a todos les llega la pregunta nueva. Mientras el anfitrión no avance, ven "Esperando a que el anfitrión avance".

**Una sola pestaña**: en un mismo navegador la app solo funciona en una pestaña a la vez. Si se abre o se duplica otra, esa queda bloqueada con el botón "Usar aquí"; si se cierra la activa, la otra sigue sola. Así nadie vota dos veces ni maneja la sala desde dos pestañas (otro celular o el modo incógnito sí cuentan como otra persona: para eso el anfitrión puede sacar gente).

Al final el anfitrión ve el resumen con el ganador de cada pregunta. Durante la votación y en el resumen nadie ve quién votó por qué. Eso solo se ve después, en la encuesta ("Votaciones de esta encuesta"): por cada sala terminada que todavía exista, quién votó por cada opción y quién no votó.

## Cómo está armado

Página estática (sin build) publicada con GitHub Pages (Settings > Pages > Deploy from a branch: `main`, carpeta `/ (root)`), y Supabase como base de datos.

Diseño "Verbena": fiesta de barrio con banderines que se mecen (se dibujan según el ancho de la pantalla), letra de letrero pintado (Shrikhand) con Rubik, boletas de rifa para votar, una urna donde cae la papeleta y un sobre de correo aéreo con sello que se parte.

```
index.html      la página
estilos.css     estilos
app.js          toda la app: rutas, pantallas de anfitrión y participante, sincronización
icono.svg       ícono
supabase/esquema.sql   tablas y funciones de la base (ya aplicadas en el proyecto "votaciones")
.github/workflows/supabase-ping.yml   consulta mínima cada 3 días para que Supabase no pause el proyecto gratis
```

- Las tablas tienen RLS sin políticas: la página no puede leerlas ni escribirlas directo. Todo pasa por funciones (`guardar_encuesta`, `abrir_encuesta`, `borrar_encuesta`, `resultados_encuesta`, `crear_sala`, `unirse`, `sacar`, `iniciar`, `votar`, `cerrar_votacion`, `abrir_sobre`, `siguiente`, `desempatar`, `salir`, `estado_anfitrion`, `estado_participante`) que revisan el token secreto del anfitrión o del participante.
- Cada cambio avisa por Supabase Realtime en el canal `sala:CODIGO` y las pantallas se actualizan al instante. Si Realtime se cae, la página consulta cada 2,5 s.
- Las salas se borran solas a los 7 días; las encuestas, si pasan un año sin cambios.
- La versión se ve en la esquina inferior derecha (`VERSION` en `app.js`; también el `?v=` en `index.html` para que el navegador no use la versión vieja).

## Prueba de carga

`pruebas/carga.mjs` simula una sala con N personas conectadas a la vez (30 por defecto) contra el Supabase real: entran casi al mismo tiempo, votan tres preguntas (repartido en 15 s, todos en menos de 2 s y todos en el mismo instante) y el anfitrión abre cada sobre. Mide cuánto tarda cada persona en ver cada cambio, si le llegó por el aviso en vivo o por la consulta de respaldo, y revisa que el conteo cuadre.

- Desde GitHub: Actions > "Prueba de carga" > Run workflow (se puede cambiar el número de personas). El resumen queda en la página de la ejecución.
- En local: `cd pruebas && npm install && cd .. && PERSONAS=30 node pruebas/carga.mjs`

La sala de prueba se llama "Prueba de carga (automática)" y se borra sola a los 7 días, como todas.

## Versiones

- 1.13.1: prueba de carga (`pruebas/carga.mjs` y la acción "Prueba de carga" en GitHub).
- 1.13.0: botón "Descargar tarjeta" en la sala del anfitrión: baja una imagen con el nombre de la encuesta, el código y el QR (en el celular abre compartir).
- 1.12.1: la tarjeta de invitación muestra solo el código y el QR, sin la dirección.
- 1.12.0: el editor tiene dos pestañas arriba: "Encuesta" (las preguntas) y "Resultados" (por sala, con barras y porcentajes por pregunta, quién votó por qué y la vista "Por persona").
- 1.11.0: la letra de letrero queda solo en el logo; el nombre de la encuesta es obligatorio; "Volver" en el editor lleva a Mis encuestas; el participante ve el mismo sobre del anfitrión y se le abre igual.
- 1.10.0: en la encuesta, "Votaciones de esta encuesta" muestra quién votó por qué en cada sala terminada.
- 1.9.0: pantalla de carga con banderines en ola (al abrir una encuesta muestra su nombre y código).
- 1.8.0: botones "Crear encuesta" y "Mis encuestas" en el inicio; la lista y "Abrir con código" pasan a su propia página.
- 1.7.0: "Crear una encuesta nueva" arriba; la que estás editando se marca en la lista con "Seguir editando".
- 1.6.0: X en las tarjetas del inicio para salir de la sala donde votas o dejar la que manejas.
- 1.5.0: diseño nuevo "Verbena" (banderines, boletas de rifa, urna, sobre de correo aéreo).
- 1.4.0: botón Desempatar cuando hay empate.
- 1.3.0: una sola pestaña activa por navegador (Web Locks), con "Usar aquí".
- 1.2.0: sobre nuevo (sello de lacre que se parte, forro por dentro, tarjeta enmarcada, rayos de luz) y pantalla de espera con la papeleta entrando a la urna, "Votaste por…", quién falta por votar y un mini sobre que se abre cuando el anfitrión lo abre.
- 1.1.0: encuestas guardadas con código para abrirlas desde cualquier dispositivo y publicarlas cuando quieras.
- 1.0.0: primera versión.
