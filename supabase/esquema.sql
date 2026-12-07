-- Votaciones: tablas y funciones de Supabase.
-- Las tablas quedan cerradas (RLS sin políticas): la página solo habla con la base por las funciones de abajo,
-- que revisan el token del anfitrión o del participante. Cada cambio avisa por Realtime en el canal "sala:CODIGO".

create table if not exists public.salas (
  id uuid primary key default gen_random_uuid(),
  codigo text unique not null,
  titulo text not null default '',
  token_anfitrion text not null,
  estado text not null default 'lobby' check (estado in ('lobby', 'votando', 'terminada')),
  pregunta_actual int not null default 0,
  fase text not null default 'votando' check (fase in ('votando', 'sobre', 'revelado')),
  encuesta text,   -- código de la encuesta guardada de la que se publicó (si se publicó desde una)
  creada timestamptz not null default now(),
  actualizada timestamptz not null default now()
);

create table if not exists public.preguntas (
  id uuid primary key default gen_random_uuid(),
  sala_id uuid not null references public.salas(id) on delete cascade,
  orden int not null,
  texto text not null,
  tipo text not null default 'opciones' check (tipo in ('opciones', 'participantes')),
  opciones jsonb not null default '[]'::jsonb,
  de uuid references public.preguntas(id) on delete cascade,   -- si es un desempate: la pregunta original
  unique (sala_id, orden)
);

create table if not exists public.participantes (
  id uuid primary key default gen_random_uuid(),
  sala_id uuid not null references public.salas(id) on delete cascade,
  nombre text not null,
  token text not null unique,
  activo boolean not null default true,
  unido timestamptz not null default now()
);
create index if not exists participantes_sala on public.participantes(sala_id);

-- opcion: el índice de la opción ("0", "1"...) o el id del participante votado
create table if not exists public.votos (
  id uuid primary key default gen_random_uuid(),
  pregunta_id uuid not null references public.preguntas(id) on delete cascade,
  participante_id uuid not null references public.participantes(id) on delete cascade,
  opcion text not null,
  creado timestamptz not null default now(),
  unique (pregunta_id, participante_id)
);
create index if not exists votos_participante on public.votos(participante_id);

alter table public.salas enable row level security;
alter table public.preguntas enable row level security;
alter table public.participantes enable row level security;
alter table public.votos enable row level security;
revoke all on public.salas, public.preguntas, public.participantes, public.votos from anon, authenticated;

-- ───────── ayudantes internos (no se pueden llamar desde la página) ─────────

create or replace function public._avisar(p_codigo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(jsonb_build_object('en', now()), 'cambio', 'sala:' || p_codigo, false);
exception when others then null;  -- si Realtime falla, la página igual se entera al refrescar
end $$;

create or replace function public._token() returns text
language sql volatile set search_path = public as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

create or replace function public._sala_anfitrion(p_codigo text, p_token text, p_bloquear boolean default true)
returns public.salas
language plpgsql security definer set search_path = public as $$
declare s public.salas;
begin
  if p_bloquear then
    select * into s from public.salas where codigo = upper(trim(p_codigo)) for update;
  else
    select * into s from public.salas where codigo = upper(trim(p_codigo));
  end if;
  if not found or s.token_anfitrion is distinct from p_token then
    raise exception 'No eres el anfitrión de esta sala';
  end if;
  return s;
end $$;

-- Opciones para votar, en su orden
create or replace function public._opciones(p_pregunta uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case q.tipo
    when 'opciones' then (
      select coalesce(jsonb_agg(jsonb_build_object('clave', (o.idx - 1)::text, 'label', o.val #>> '{}') order by o.idx), '[]'::jsonb)
      from jsonb_array_elements(q.opciones) with ordinality as o(val, idx))
    else (
      select coalesce(jsonb_agg(jsonb_build_object('clave', p.id::text, 'label', p.nombre) order by p.unido), '[]'::jsonb)
      from public.participantes p where p.sala_id = q.sala_id and p.activo)
  end
  from public.preguntas q where q.id = p_pregunta;
$$;

-- Conteo de votos de una pregunta, de mayor a menor
create or replace function public._resultados(p_pregunta uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with q as (select * from public.preguntas where id = p_pregunta),
  opts as (
    select (o.idx - 1)::text as clave, o.val #>> '{}' as label, o.idx::int as pos
    from q, jsonb_array_elements(q.opciones) with ordinality as o(val, idx)
    where q.tipo = 'opciones'
    union all
    select p.id::text, p.nombre, 0
    from q join public.participantes p on p.sala_id = q.sala_id
    where q.tipo = 'participantes'
      and (p.activo or exists (select 1 from public.votos v where v.pregunta_id = q.id and v.opcion = p.id::text))
  ),
  cuenta as (
    select o.label, o.pos, count(v.id)::int as votos
    from opts o left join public.votos v on v.pregunta_id = p_pregunta and v.opcion = o.clave
    group by o.clave, o.label, o.pos
  )
  select coalesce(jsonb_agg(jsonb_build_object('label', label, 'votos', votos) order by votos desc, pos, label), '[]'::jsonb)
  from cuenta;
$$;

create or replace function public._ganadores(p_res jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(r ->> 'label'), '[]'::jsonb)
  from jsonb_array_elements(p_res) r
  where (r ->> 'votos')::int > 0
    and (r ->> 'votos')::int = (select max((x ->> 'votos')::int) from jsonb_array_elements(p_res) x);
$$;

-- Si todos los que siguen en la sala ya votaron, la pregunta pasa al sobre
create or replace function public._revisar_cierre(p_sala uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas; v_q uuid; v_activos int; v_faltan int;
begin
  select * into s from public.salas where id = p_sala;
  if s.estado <> 'votando' or s.fase <> 'votando' then return; end if;
  select id into v_q from public.preguntas where sala_id = s.id and orden = s.pregunta_actual;
  select count(*) into v_activos from public.participantes where sala_id = s.id and activo;
  select count(*) into v_faltan from public.participantes p
    where p.sala_id = s.id and p.activo
      and not exists (select 1 from public.votos v where v.pregunta_id = v_q and v.participante_id = p.id);
  if v_activos > 0 and v_faltan = 0 then
    update public.salas set fase = 'sobre', actualizada = now() where id = s.id;
  end if;
end $$;

revoke execute on function public._avisar(text), public._token(), public._sala_anfitrion(text, text, boolean),
  public._opciones(uuid), public._resultados(uuid), public._ganadores(jsonb), public._revisar_cierre(uuid)
  from public, anon, authenticated;

-- ───────── anfitrión ─────────

drop function if exists public.crear_sala(text, jsonb);
create or replace function public.crear_sala(p_titulo text, p_preguntas jsonb, p_encuesta text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  letras constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_codigo text; v_token text; v_sala uuid; v_q jsonb; v_i int := 0;
  v_texto text; v_tipo text; v_opc jsonb;
begin
  delete from public.salas where creada < now() - interval '7 days';  -- limpieza de salas viejas
  if p_preguntas is null or jsonb_typeof(p_preguntas) <> 'array' or jsonb_array_length(p_preguntas) = 0 then
    raise exception 'Agrega al menos una pregunta';
  end if;
  if jsonb_array_length(p_preguntas) > 100 then raise exception 'Máximo 100 preguntas por sala'; end if;

  loop
    v_codigo := '';
    for k in 1..5 loop
      v_codigo := v_codigo || substr(letras, 1 + floor(random() * length(letras))::int, 1);
    end loop;
    exit when not exists (select 1 from public.salas where codigo = v_codigo);
  end loop;
  v_token := public._token();

  insert into public.salas (codigo, titulo, token_anfitrion, encuesta)
  values (v_codigo, left(trim(coalesce(p_titulo, '')), 80), v_token,
          nullif(upper(regexp_replace(coalesce(p_encuesta, ''), '[^A-Za-z0-9]', '', 'g')), ''))
  returning id into v_sala;

  for v_q in select e from jsonb_array_elements(p_preguntas) as e loop
    v_texto := left(trim(coalesce(v_q ->> 'texto', '')), 200);
    v_tipo := coalesce(v_q ->> 'tipo', 'opciones');
    if v_texto = '' then raise exception 'La pregunta % no tiene texto', v_i + 1; end if;
    if v_tipo not in ('opciones', 'participantes') then raise exception 'Tipo de pregunta inválido'; end if;
    if v_tipo = 'opciones' then
      select coalesce(jsonb_agg(left(trim(o.val #>> '{}'), 80) order by o.idx), '[]'::jsonb) into v_opc
      from jsonb_array_elements(coalesce(v_q -> 'opciones', '[]'::jsonb)) with ordinality as o(val, idx)
      where trim(o.val #>> '{}') <> '';
      if jsonb_array_length(v_opc) < 2 then
        raise exception 'La pregunta % necesita al menos 2 opciones', v_i + 1;
      end if;
    else
      v_opc := '[]'::jsonb;
    end if;
    insert into public.preguntas (sala_id, orden, texto, tipo, opciones) values (v_sala, v_i, v_texto, v_tipo, v_opc);
    v_i := v_i + 1;
  end loop;

  return jsonb_build_object('codigo', v_codigo, 'token', v_token);
end $$;

-- Número de la pregunta original (los desempates no cuentan), total de preguntas y ronda (1 = votación normal, 2+ = desempates)
create or replace function public._posicion(p_sala uuid, p_orden int, p_de uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'numero', (select count(*) from public.preguntas where sala_id = p_sala and de is null and orden <= p_orden),
    'total', (select count(*) from public.preguntas where sala_id = p_sala and de is null),
    'ronda', case when p_de is null then 1
                  else 1 + (select count(*) from public.preguntas where de = p_de and orden <= p_orden) end);
$$;
revoke execute on function public._posicion(uuid, int, uuid) from public, anon, authenticated;

create or replace function public.estado_anfitrion(p_codigo text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.salas; v_q public.preguntas; r jsonb; v_res jsonb;
begin
  s := public._sala_anfitrion(p_codigo, p_token, false);
  select * into v_q from public.preguntas where sala_id = s.id and orden = s.pregunta_actual;

  r := jsonb_build_object('codigo', s.codigo, 'titulo', s.titulo, 'estado', s.estado, 'fase', s.fase)
    || public._posicion(s.id, v_q.orden, v_q.de)
    || jsonb_build_object(
      'participantes', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', p.id, 'nombre', p.nombre,
          'voto', exists (select 1 from public.votos v where v.pregunta_id = v_q.id and v.participante_id = p.id)
        ) order by p.unido), '[]'::jsonb)
        from public.participantes p where p.sala_id = s.id and p.activo),
      'preguntas', (
        select coalesce(jsonb_agg(jsonb_build_object('texto', texto, 'tipo', tipo, 'opciones', opciones) order by orden), '[]'::jsonb)
        from public.preguntas where sala_id = s.id and de is null));

  if s.estado = 'votando' then
    r := r || jsonb_build_object(
      'pregunta', jsonb_build_object('id', v_q.id, 'texto', v_q.texto, 'tipo', v_q.tipo),
      'votos', (select count(*) from public.votos v join public.participantes p on p.id = v.participante_id
                where v.pregunta_id = v_q.id and p.activo));
    if s.fase in ('sobre', 'revelado') then
      v_res := public._resultados(v_q.id);
      r := r || jsonb_build_object('resultados', v_res, 'ganadores', public._ganadores(v_res));
    end if;
  elsif s.estado = 'terminada' then
    -- por cada pregunta original, el resultado de su última ronda (el desempate, si lo hubo)
    r := r || jsonb_build_object('historial', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'numero', x.n, 'texto', x.texto, 'desempate', x.final_id <> x.id,
        'ganadores', public._ganadores(public._resultados(x.final_id)),
        'resultados', public._resultados(x.final_id)) order by x.n), '[]'::jsonb)
      from (
        select q.id, q.texto, row_number() over (order by q.orden) as n,
          (select f.id from public.preguntas f where f.sala_id = s.id and (f.id = q.id or f.de = q.id)
           order by f.orden desc limit 1) as final_id
        from public.preguntas q where q.sala_id = s.id and q.de is null
      ) x));
  end if;
  return r;
end $$;

-- Vuelve a votar la pregunta actual solo entre los empatados, con las mismas personas.
-- Se inserta como una pregunta nueva justo después (marcada con "de" = la pregunta original).
create or replace function public.desempatar(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas; v_q public.preguntas; v_g jsonb;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  if s.estado <> 'votando' or s.fase = 'votando' then raise exception 'Primero hay que abrir el sobre'; end if;
  select * into v_q from public.preguntas where sala_id = s.id and orden = s.pregunta_actual;
  v_g := public._ganadores(public._resultados(v_q.id));
  if jsonb_array_length(v_g) < 2 then raise exception 'En esta pregunta no hubo empate'; end if;
  -- hacer espacio: correr una posición las preguntas que siguen (en dos pasos por el unique de orden)
  update public.preguntas set orden = orden + 100000 where sala_id = s.id and orden > s.pregunta_actual;
  update public.preguntas set orden = orden - 99999 where sala_id = s.id and orden > 100000;
  insert into public.preguntas (sala_id, orden, texto, tipo, opciones, de)
  values (s.id, s.pregunta_actual + 1, v_q.texto, 'opciones', v_g, coalesce(v_q.de, v_q.id));
  update public.salas set pregunta_actual = pregunta_actual + 1, fase = 'votando', actualizada = now() where id = s.id;
  perform public._avisar(s.codigo);
end $$;

grant execute on function public.desempatar(text, text) to anon, authenticated;

create or replace function public.sacar(p_codigo text, p_token text, p_participante uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  update public.participantes set activo = false where id = p_participante and sala_id = s.id;
  if s.estado = 'votando' and s.fase = 'votando' then
    delete from public.votos v using public.preguntas q
    where v.pregunta_id = q.id and q.sala_id = s.id and q.orden = s.pregunta_actual and v.participante_id = p_participante;
    perform public._revisar_cierre(s.id);
  end if;
  perform public._avisar(s.codigo);
end $$;

create or replace function public.iniciar(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  if s.estado <> 'lobby' then raise exception 'La votación ya había empezado'; end if;
  if not exists (select 1 from public.participantes where sala_id = s.id and activo) then
    raise exception 'Todavía no hay nadie en la sala';
  end if;
  update public.salas set estado = 'votando', pregunta_actual = 0, fase = 'votando', actualizada = now() where id = s.id;
  perform public._avisar(s.codigo);
end $$;

create or replace function public.cerrar_votacion(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  if s.estado = 'votando' and s.fase = 'votando' then
    update public.salas set fase = 'sobre', actualizada = now() where id = s.id;
    perform public._avisar(s.codigo);
  end if;
end $$;

create or replace function public.abrir_sobre(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  if s.estado = 'votando' and s.fase = 'sobre' then
    update public.salas set fase = 'revelado', actualizada = now() where id = s.id;
    perform public._avisar(s.codigo);
  end if;
end $$;

create or replace function public.siguiente(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas; v_total int;
begin
  s := public._sala_anfitrion(p_codigo, p_token);
  if s.estado <> 'votando' or s.fase = 'votando' then raise exception 'Primero hay que cerrar esta pregunta'; end if;
  select count(*) into v_total from public.preguntas where sala_id = s.id;
  if s.pregunta_actual + 1 >= v_total then
    update public.salas set estado = 'terminada', actualizada = now() where id = s.id;
  else
    update public.salas set pregunta_actual = pregunta_actual + 1, fase = 'votando', actualizada = now() where id = s.id;
  end if;
  perform public._avisar(s.codigo);
end $$;

-- ───────── participante ─────────

create or replace function public.unirse(p_codigo text, p_nombre text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.salas; v_nombre text := left(trim(coalesce(p_nombre, '')), 30); v_token text; v_id uuid;
begin
  select * into s from public.salas where codigo = upper(trim(p_codigo)) for update;
  if not found then raise exception 'No existe una sala con ese código'; end if;
  if s.estado <> 'lobby' then raise exception 'La votación ya empezó, ya no se puede entrar'; end if;
  if v_nombre = '' then raise exception 'Escribe tu nombre'; end if;
  if exists (select 1 from public.participantes where sala_id = s.id and activo and lower(nombre) = lower(v_nombre)) then
    raise exception 'Ya hay alguien con ese nombre en la sala';
  end if;
  if (select count(*) from public.participantes where sala_id = s.id) >= 300 then
    raise exception 'La sala está llena';
  end if;
  v_token := public._token();
  insert into public.participantes (sala_id, nombre, token) values (s.id, v_nombre, v_token) returning id into v_id;
  perform public._avisar(s.codigo);
  return jsonb_build_object('id', v_id, 'token', v_token, 'codigo', s.codigo, 'nombre', v_nombre);
end $$;

create or replace function public.estado_participante(p_codigo text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.salas; p public.participantes; v_q public.preguntas; v_mi text; r jsonb;
begin
  select * into s from public.salas where codigo = upper(trim(p_codigo));
  if not found then return jsonb_build_object('error', 'sala'); end if;
  select * into p from public.participantes where sala_id = s.id and token = p_token;
  if not found then return jsonb_build_object('error', 'participante'); end if;
  select * into v_q from public.preguntas where sala_id = s.id and orden = s.pregunta_actual;

  r := jsonb_build_object(
    'codigo', s.codigo, 'titulo', s.titulo, 'estado', s.estado, 'fase', s.fase, 'nombre', p.nombre, 'activo', p.activo)
    || public._posicion(s.id, v_q.orden, v_q.de);

  if s.estado = 'lobby' then
    r := r || jsonb_build_object('personas', (
      select coalesce(jsonb_agg(nombre order by unido), '[]'::jsonb)
      from public.participantes where sala_id = s.id and activo));
  elsif s.estado = 'votando' and p.activo then
    select opcion into v_mi from public.votos where pregunta_id = v_q.id and participante_id = p.id;
    r := r || jsonb_build_object(
      'ya_vote', v_mi is not null,
      -- solo su propio voto; nunca el de los demás
      'mi_voto', case when v_mi is null then null
                      when v_q.tipo = 'opciones' then v_q.opciones ->> (v_mi::int)
                      else (select nombre from public.participantes where id::text = v_mi) end,
      -- quién ya votó (no por qué votó)
      'gente', (select coalesce(jsonb_agg(jsonb_build_object(
                  'nombre', x.nombre, 'yo', x.id = p.id,
                  'voto', exists (select 1 from public.votos v where v.pregunta_id = v_q.id and v.participante_id = x.id)
                ) order by x.unido), '[]'::jsonb)
                from public.participantes x where x.sala_id = s.id and x.activo),
      'pregunta', jsonb_build_object(
        'id', v_q.id, 'texto', v_q.texto, 'tipo', v_q.tipo,
        'opciones', case when s.fase = 'votando' and v_mi is null then public._opciones(v_q.id) else '[]'::jsonb end));
  end if;
  return r;
end $$;

create or replace function public.votar(p_codigo text, p_token text, p_opcion text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas; p public.participantes; v_q public.preguntas;
begin
  select * into s from public.salas where codigo = upper(trim(p_codigo)) for update;
  if not found then raise exception 'No existe la sala'; end if;
  select * into p from public.participantes where sala_id = s.id and token = p_token;
  if not found or not p.activo then raise exception 'Ya no estás en esta sala'; end if;
  if s.estado <> 'votando' or s.fase <> 'votando' then raise exception 'Esta pregunta ya se cerró'; end if;
  select * into v_q from public.preguntas where sala_id = s.id and orden = s.pregunta_actual;
  if not exists (select 1 from jsonb_array_elements(public._opciones(v_q.id)) o where o ->> 'clave' = p_opcion) then
    raise exception 'Esa opción no existe';
  end if;
  insert into public.votos (pregunta_id, participante_id, opcion) values (v_q.id, p.id, p_opcion)
  on conflict (pregunta_id, participante_id) do nothing;
  perform public._revisar_cierre(s.id);
  perform public._avisar(s.codigo);
end $$;

create or replace function public.salir(p_codigo text, p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.salas; p public.participantes;
begin
  select * into s from public.salas where codigo = upper(trim(p_codigo)) for update;
  if not found then return; end if;
  select * into p from public.participantes where sala_id = s.id and token = p_token;
  if not found or not p.activo then return; end if;
  update public.participantes set activo = false where id = p.id;
  if s.estado = 'votando' and s.fase = 'votando' then
    delete from public.votos v using public.preguntas q
    where v.pregunta_id = q.id and q.sala_id = s.id and q.orden = s.pregunta_actual and v.participante_id = p.id;
    perform public._revisar_cierre(s.id);
  end if;
  perform public._avisar(s.codigo);
end $$;

-- Para el workflow que evita que Supabase pause el proyecto por inactividad
create or replace function public.ping() returns int language sql stable set search_path = public as $$ select 1 $$;

grant execute on function public.crear_sala(text, jsonb, text), public.estado_anfitrion(text, text),
  public.sacar(text, text, uuid), public.iniciar(text, text), public.cerrar_votacion(text, text),
  public.abrir_sobre(text, text), public.siguiente(text, text), public.unirse(text, text),
  public.estado_participante(text, text), public.votar(text, text, text), public.salir(text, text), public.ping()
  to anon, authenticated;

-- ───────── encuestas guardadas (v1.1.0) ─────────
-- El anfitrión guarda sus preguntas con un código de 8 letras y vuelve a ellas desde cualquier dispositivo.
-- Solo el código las protege: quien lo tenga puede abrirlas, editarlas, publicarlas o borrarlas.

create table if not exists public.encuestas (
  id uuid primary key default gen_random_uuid(),
  codigo text unique not null,
  titulo text not null default '',
  preguntas jsonb not null default '[]'::jsonb,
  creada timestamptz not null default now(),
  actualizada timestamptz not null default now()
);
alter table public.encuestas enable row level security;
revoke all on public.encuestas from anon, authenticated;

-- Deja solo los campos esperados y corta los textos largos (el borrador puede estar incompleto)
create or replace function public._limpiar_preguntas(p jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'texto', left(coalesce(q.val ->> 'texto', ''), 200),
    'tipo', case when q.val ->> 'tipo' = 'participantes' then 'participantes' else 'opciones' end,
    'opciones', coalesce((
      select jsonb_agg(left(o.val #>> '{}', 80) order by o.idx)
      from jsonb_array_elements(case when jsonb_typeof(q.val -> 'opciones') = 'array' then q.val -> 'opciones' else '[]'::jsonb end)
        with ordinality as o(val, idx)
      where o.idx <= 30 and jsonb_typeof(o.val) = 'string'), '[]'::jsonb)
  ) order by q.idx), '[]'::jsonb)
  from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end) with ordinality as q(val, idx)
  where q.idx <= 100 and jsonb_typeof(q.val) = 'object';
$$;

create or replace function public._codigo_encuesta(p text) returns text
language sql immutable set search_path = public as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

revoke execute on function public._limpiar_preguntas(jsonb), public._codigo_encuesta(text) from public, anon, authenticated;

-- Sin código: crea una encuesta nueva. Con código: la actualiza.
create or replace function public.guardar_encuesta(p_codigo text, p_titulo text, p_preguntas jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  letras constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_codigo text := public._codigo_encuesta(p_codigo);
  v_preg jsonb := public._limpiar_preguntas(p_preguntas);
  v_titulo text := left(coalesce(p_titulo, ''), 80);
begin
  if v_codigo <> '' then
    update public.encuestas set titulo = v_titulo, preguntas = v_preg, actualizada = now() where codigo = v_codigo;
    if not found then raise exception 'No existe una encuesta con ese código'; end if;
  else
    delete from public.encuestas where actualizada < now() - interval '1 year';
    loop
      v_codigo := '';
      for k in 1..8 loop
        v_codigo := v_codigo || substr(letras, 1 + floor(random() * length(letras))::int, 1);
      end loop;
      exit when not exists (select 1 from public.encuestas where codigo = v_codigo);
    end loop;
    insert into public.encuestas (codigo, titulo, preguntas) values (v_codigo, v_titulo, v_preg);
  end if;
  return jsonb_build_object('codigo', v_codigo);
end $$;

create or replace function public.abrir_encuesta(p_codigo text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.encuestas;
begin
  select * into e from public.encuestas where codigo = public._codigo_encuesta(p_codigo);
  if not found then raise exception 'No existe una encuesta con ese código'; end if;
  return jsonb_build_object('codigo', e.codigo, 'titulo', e.titulo, 'preguntas', e.preguntas, 'actualizada', e.actualizada);
end $$;

create or replace function public.borrar_encuesta(p_codigo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.encuestas where codigo = public._codigo_encuesta(p_codigo);
end $$;

grant execute on function public.guardar_encuesta(text, text, jsonb), public.abrir_encuesta(text), public.borrar_encuesta(text)
  to anon, authenticated;

-- ───────── quién votó por qué (v1.10.0) ─────────
-- Solo desde la encuesta, y solo de salas terminadas que todavía existen (las salas se borran a los 7 días).
-- En la votación en vivo y en el resumen los votos siguen sin mostrarse.

create index if not exists salas_encuesta on public.salas(encuesta);

-- Por opción: votos y nombres de quienes votaron por ella
create or replace function public._detalle(p_pregunta uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  with q as (select * from public.preguntas where id = p_pregunta),
  opts as (
    select (o.idx - 1)::text as clave, o.val #>> '{}' as label, o.idx::int as pos
    from q, jsonb_array_elements(q.opciones) with ordinality as o(val, idx)
    where q.tipo = 'opciones'
    union all
    select p.id::text, p.nombre, 0
    from q join public.participantes p on p.sala_id = q.sala_id
    where q.tipo = 'participantes'
      and (p.activo or exists (select 1 from public.votos v where v.pregunta_id = q.id and v.opcion = p.id::text))
  ),
  det as (
    select o.label, o.pos, count(v.id)::int as votos,
      coalesce(jsonb_agg(pv.nombre order by pv.unido) filter (where pv.id is not null), '[]'::jsonb) as votantes
    from opts o
    left join public.votos v on v.pregunta_id = p_pregunta and v.opcion = o.clave
    left join public.participantes pv on pv.id = v.participante_id
    group by o.clave, o.label, o.pos
  )
  select coalesce(jsonb_agg(jsonb_build_object('label', label, 'votos', votos, 'votantes', votantes) order by votos desc, pos, label), '[]'::jsonb)
  from det;
$$;
revoke execute on function public._detalle(uuid) from public, anon, authenticated;

create or replace function public.resultados_encuesta(p_codigo text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_cod text := public._codigo_encuesta(p_codigo);
begin
  if not exists (select 1 from public.encuestas where codigo = v_cod) then
    raise exception 'No existe una encuesta con ese código';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'codigo', s.codigo, 'creada', s.creada, 'estado', s.estado,
      'personas', (select count(*) from public.participantes p where p.sala_id = s.id and p.activo),
      'preguntas', case when s.estado = 'terminada' then (
        select coalesce(jsonb_agg(
          jsonb_build_object(
            'texto', q.texto,
            'ganadores', public._ganadores(public._resultados(q.id)),
            'opciones', public._detalle(q.id),
            'sin_voto', (select coalesce(jsonb_agg(p.nombre order by p.unido), '[]'::jsonb)
                         from public.participantes p
                         where p.sala_id = s.id and p.activo
                           and not exists (select 1 from public.votos v where v.pregunta_id = q.id and v.participante_id = p.id)))
          || public._posicion(s.id, q.orden, q.de)
          order by q.orden), '[]'::jsonb)
        from public.preguntas q where q.sala_id = s.id)
      end
    ) order by s.creada desc)
    from public.salas s where s.encuesta = v_cod), '[]'::jsonb);
end $$;

grant execute on function public.resultados_encuesta(text) to anon, authenticated;
