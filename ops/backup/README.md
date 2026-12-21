# Respaldo privado de Silo en el servidor (`ops/backup`)

Respaldo integral, cifrado y **local** de Silo: PostgreSQL completo (incluidos los módulos
**compras** y **finanzas** y la cola `pgboss`), los adjuntos de `data/uploads`, y la configuración del
stack. Incluye rotación, restauración de prueba en una base aislada y monitoreo.

Nada de esto saca datos del servidor ni toca producción más allá de **leer**: `pg_dump` dentro de
`silo-db-1` y lectura de `/opt/stacks/silo/data/uploads`.

> Estado (Fase 0, 2026-12-21): scripts escritos y ensayados en el servidor en un directorio temporal privado;
> **todavía no hay nada instalado** (ni cron, ni timers, ni la clave definitiva).

---

## Qué hay

| Archivo | Qué hace |
|---|---|
| `bin/silo-backup-keygen.sh` | Crea la clave simétrica (una vez). Nunca la imprime. |
| `bin/silo-backup.sh` | Respaldo completo → `archives/silo-<UTC>.tar.zst.gpg` + `.sha256`, y rotación. |
| `bin/silo-backup-verify.sh` | Restauración de prueba en un Postgres desechable **sin red** y comparación exacta. |
| `bin/silo-backup-extract.sh` | Descifra un respaldo en un directorio privado y valida todas las sumas (para restaurar a mano). |
| `bin/silo-backup-prune.sh` | Rotación manual (`--dry-run` para ver qué borraría). |
| `bin/silo-backup-check.sh` | Monitoreo: una línea de estado, sale 0/1/2, y opcionalmente avisa a Uptime Kuma. |
| `lib/common.sh`, `lib/prune.sh` | Funciones compartidas. |
| `silo-backup.conf.example` | Configuración (todo opcional; los valores por defecto sirven para el servidor). |
| `systemd/*.service, *.timer` | Unidades de usuario para programarlo (no instaladas). |
| `crontab.example` | Alternativa con cron (no instalada). |
| `tests/selftest.sh` | Autoprueba offline: cifrado, manipulación, clave errónea, rotación, monitoreo. |

Requisitos en el host: `bash` 5, `docker`, `gpg` 2.2, `zstd`, `jq`, `flock`, `openssl`, `curl`
(este último sólo para Uptime Kuma). Todos ya están en el servidor.

## Qué contiene cada respaldo

Un único archivo `silo-YYYYMMDDTHHMMSSZ.tar.zst.gpg` (tar → zstd → gpg AES-256), y al lado su
`.sha256` (suma del archivo cifrado; no revela nada). Adentro:

```
manifest.json          versión de formato, origen (imagen, versión de Postgres, rol, base),
                       conteo exacto de filas por tabla, adjuntos, si incluye .env
SHA256SUMS             suma de cada archivo de abajo, incluido cada adjunto
db/silo.dump           pg_dump -Fc de TODA la base (public, compras, finanzas, pgboss, extensiones)
db/globals.sql         roles (pg_dumpall --globals-only --no-role-passwords)
db/table-counts.tsv    "esquema.tabla<TAB>filas", tomados en la MISMA instantánea que el dump
db/attachment-paths.txt  rutas de public.attachments.storage_path
stack/docker-compose.yml
stack/silo.env         el .env del stack (si SILO_BACKUP_INCLUDE_ENV=1, por defecto sí)
uploads/…              copia de /opt/stacks/silo/data/uploads
```

**Consistencia.** El script abre una sesión `REPEATABLE READ READ ONLY`, exporta su instantánea
(`pg_export_snapshot()`), cuenta las filas de cada tabla y lista los adjuntos en esa sesión, y corre
`pg_dump --snapshot=…` sobre la misma instantánea. Por eso la verificación puede exigir igualdad exacta
fila por fila aunque Silo siga escribiendo durante el respaldo. Se cuentan tablas comunes y particiones
hoja; los padres particionados de `pgboss` (`job`, `queue_stats`) no tienen datos propios.

**Comprobaciones al respaldar:** el TOC del dump se lee y trae datos para todas las tablas contadas y
para las tablas centinela (`public.raw_captures`, `items`, `attachments`, `compras.tickets`,
`compras.ticket_lines`, `finanzas.transactions`, `finanzas.accounts`); se avisa si algún adjunto
referenciado no está en disco; y antes de dar el archivo por bueno se descifra y se lista completo.

## Instalación (pendiente, cuando se decida)

Correr los scripts desde una copia propia en `~/silo-backup`, no desde el checkout del stack, para que un
`git pull`/despliegue no cambie lo que corre el cron a mitad de camino.

```bash
# 1. Copiar (desde un checkout del repo que tenga ops/backup)
install -d -m 700 ~/silo-backup
cp -r ops/backup/bin ops/backup/lib ~/silo-backup/
chmod 700 ~/silo-backup/bin/*.sh

# 2. Configuración (opcional; sin archivo se usan los valores por defecto)
install -d -m 700 ~/.config/silo-backup
install -m 600 ops/backup/silo-backup.conf.example ~/.config/silo-backup/silo-backup.conf

# 3. Clave (una sola vez) y copia fuera del servidor — ver «Clave de cifrado»
~/silo-backup/bin/silo-backup-keygen.sh

# 4. Primer respaldo, prueba de restauración y chequeo, a mano
~/silo-backup/bin/silo-backup.sh
~/silo-backup/bin/silo-backup-verify.sh
~/silo-backup/bin/silo-backup-check.sh        # → "silo-backup OK - …", exit 0
```

**Programarlo** (elegir uno):

*systemd de usuario* — necesita *linger* para correr sin sesión abierta:

```bash
sudo loginctl enable-linger "$USER"
install -d ~/.config/systemd/user
cp ops/backup/systemd/* ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now silo-backup.timer silo-backup-verify.timer silo-backup-check.timer
systemctl --user list-timers 'silo-backup*'
journalctl --user -u silo-backup.service -n 50
```

*cron* — copiar las líneas de `crontab.example` con `crontab -e` (crear antes
`~/.local/state/silo-backup`, que es donde van los logs).

Horarios propuestos (servidor en UTC): respaldo diario 06:40 UTC (03:40 AR), 25 minutos después del
`backup-silo.sh` existente para no competir por disco/RAM; restauración de prueba los domingos 07:30 UTC;
chequeo cada hora.

## Clave de cifrado

- Cifrado: `gpg --symmetric --cipher-algo AES256`, S2K SHA-512 iterado (65 M), paquete con MDC
  (integridad: cualquier byte alterado hace fallar el descifrado). Se usa un `GNUPGHOME` temporal por
  corrida, así que no se toca el llavero del usuario ni queda la clave en el agente.
- La clave es un archivo: `~/.config/silo-backup/passphrase`, modo 600, 64 caracteres aleatorios
  (`openssl rand -base64 48`). Los scripts se niegan a correr si no es del usuario, si tiene otro modo o
  si es corta. Ningún script la imprime; el keygen sólo muestra una huella corta (12 hex de su SHA-256)
  para reconocerla.
- **Copia fuera del servidor, hecha a mano por vos:** sin la clave, los respaldos son ilegibles. Guardala en
  tu gestor de contraseñas, por ejemplo abriendo el archivo por SSH en una terminal tuya
  (`ssh <servidor> cat ~/.config/silo-backup/passphrase`) y pegándola ahí. No la mandes por chat, mail, ni la
  pongas en el repo.
- **Descifrar sin los scripts** (si algún día no están):
  ```bash
  gpg --batch --pinentry-mode loopback --passphrase-file CLAVE --decrypt silo-….tar.zst.gpg | zstd -d | tar -x -C DESTINO
  cd DESTINO && sha256sum -c SHA256SUMS
  ```
- **Rotar la clave:** mover la actual a `passphrase.AAAAMMDD` (modo 600), correr el keygen y el respaldo.
  Los archivos viejos siguen necesitando la clave vieja: conservarla hasta que la rotación los haya
  borrado todos (hasta 12 meses con la configuración por defecto), o recifrarlos
  (`gpg --decrypt` con la vieja | `gpg --symmetric` con la nueva). Para usar una vieja con los scripts:
  `SILO_BACKUP_KEY_FILE=~/.config/silo-backup/passphrase.AAAAMMDD silo-backup-extract.sh …`.

## Rotación

Después de cada respaldo exitoso (nunca si falla) se conserva, del más nuevo al más viejo:
el más nuevo de cada uno de los últimos **7 días**, de las últimas **5 semanas ISO** y de los últimos
**12 meses**, más siempre el más nuevo de todos. Con un respaldo diario son ≈ 22 archivos (≈ 2 MB cada uno
hoy, ≈ 45 MB en total). Si se corre más de una vez el mismo día, queda sólo el último de ese día.
`silo-backup-prune.sh --dry-run` muestra qué se conserva y qué se borraría. También se limpian directorios
de trabajo `.work*` de corridas interrumpidas con más de un día.

## Restaurar

### 1. Prueba aislada (no toca nada)

```bash
~/silo-backup/bin/silo-backup-verify.sh                       # el más nuevo
~/silo-backup/bin/silo-backup-verify.sh silo-20261221T014301Z.tar.zst.gpg
~/silo-backup/bin/silo-backup-verify.sh --keep                # deja el contenedor para mirarlo
```

Levanta `pgvector/pgvector:pg16` (la misma imagen que producción; no la descarga sola) con
`--network none`, volumen anónimo y 256 MB de RAM, aplica `globals.sql`, corre
`pg_restore --exit-on-error`, compara el conteo de **cada tabla** con el manifiesto (tiene que ser
idéntico), comprueba esquemas `public`/`compras`/`finanzas`, extensiones `vector`/`pgcrypto`, consultas
con join en compras, finanzas e items, y que cada `attachments.storage_path` exista entre los adjuntos
restaurados. Al terminar borra contenedor, volumen y archivos descifrados. Con `--keep` imprime cómo
entrar (`docker exec -it … psql`) y cómo borrarlo (`docker rm -f -v …`).

### 2. Restaurar producción (procedimiento manual)

Los pasos (b) y (d) se ensayaron contra el contenedor aislado de `--keep`; nunca contra `silo-db-1`.

Sólo ante una pérdida real. Pasos en el servidor, desde `/opt/stacks/silo`:

```bash
# a) Respaldo de lo que haya ahora, aunque esté roto
~/silo-backup/bin/silo-backup.sh --no-prune || true

# b) Descifrar y verificar el respaldo elegido (crea un directorio 700 nuevo)
~/silo-backup/bin/silo-backup-extract.sh silo-AAAAMMDDTHHMMSSZ.tar.zst.gpg ~/silo-restore
R=~/silo-restore

# c) Parar la app (la base queda arriba)
docker compose stop silo

# d) Recrear la base y restaurar (credenciales del propio contenedor; no pasan por el host)
docker compose exec -T db sh -c 'dropdb -U "$POSTGRES_USER" --if-exists --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose exec -T db sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error' < "$R/db/silo.dump"

# e) Adjuntos (agrega/repone; no borra archivos nuevos que no estén en el respaldo)
cp -a "$R/uploads/." data/uploads/

# f) Sólo si se perdió el .env: comparar y reponer a mano
#    diff <(sed 's/=.*//' .env) <(sed 's/=.*//' "$R/stack/silo.env")   # compara nombres, no valores
#    install -m 600 "$R/stack/silo.env" .env

# g) Levantar y comprobar
docker compose up -d silo
docker compose logs --tail 50 silo

# h) Borrar los datos en claro
rm -rf "$R"
```

Notas: el dump trae el estado de `pgboss`, así que pueden re-ejecutarse trabajos programados que
estaban pendientes en ese momento. Los tokens de Google guardados en la base están cifrados con
`GOOGLE_VAULT_KEY` del `.env`: restaurar la base con un `.env` distinto los deja ilegibles (por eso el
`.env` va dentro del respaldo). Si el servidor fuese nuevo, primero levantar el stack con el
`docker-compose.yml` y el `.env` del respaldo, sólo `db` (`docker compose up -d db`), y seguir desde (c).

## Monitoreo

`silo-backup-check.sh` imprime una línea y sale con **0 OK / 1 AVISO / 2 CRÍTICO**:

- CRÍTICO: nunca hubo respaldo exitoso; el último exitoso tiene más de 26 h; falta su archivo; el último
  intento falló; la última restauración de prueba falló; no existe la clave.
- AVISO: todavía no hubo restauración de prueba o tiene más de 8 días; falta el `.sha256`; hay adjuntos
  referenciados que no estaban en disco al respaldar; queda menos de 2 GB libres.

Estado en `~/.local/state/silo-backup/`: `last-backup.json` (último intento), `last-backup-ok.json`
(último exitoso), `last-verify.json` (última prueba). No contienen datos de la base, sólo conteos.

**Uptime Kuma** (ya corre en el servidor, `127.0.0.1:3001`): crear un monitor tipo *Push* con intervalo de
heartbeat 3600 s y algunos reintentos, copiar su URL a `~/.config/silo-backup/kuma-push-url` (modo 600).
El chequeo horario envía `up` (OK/AVISO, con el texto en el mensaje) o `down` (CRÍTICO); si deja de
llegar, Kuma también alerta. La URL lleva un token y nunca se imprime ni se registra.

## Límites (leer)

- **Mismo disco que producción.** Protege contra borrados, migraciones fallidas, corrupción lógica y
  errores humanos; **no** contra la pérdida del disco o de la máquina, robo o un atacante con acceso a
  del usuario que corre Silo. Para eso hace falta una copia fuera del servidor, que en esta fase quedó fuera de alcance a
  propósito.
- **La clave vive en el servidor**, al lado de los respaldos. El cifrado protege copias que se filtren o se
  lleven a otro lado, no frente a quien ya controla el servidor.
- **Punto de recuperación ≈ 24 h** (lógico, `pg_dump`); no hay WAL/PITR. Se pierde lo escrito desde el
  último respaldo.
- Los adjuntos se copian del disco, no de la instantánea: un adjunto subido durante los ~2 s del respaldo
  puede quedar desfasado. Se detecta como «adjunto faltante» en el chequeo.
- No incluye `data/ollama` (modelos descargables), ni los JSON de `data/backups` (export diario de la app,
  derivable de la base), ni las imágenes Docker. Restaurar requiere `pgvector/pgvector:pg16` (o una pg16
  con pgvector compatible).
- El `.env` va dentro del archivo cifrado (configurable con `SILO_BACKUP_INCLUDE_ENV=0`); quien tenga la
  clave tiene también los secretos del stack.
- RAM del servidor justa (≈ 400 MB libres): la prueba de restauración usa un contenedor con tope de 256 MB y
  dura ≈ 15 s con la base actual (23 MB); conviene no programarla junto a otros trabajos pesados.
- Relación con lo existente: el cron `~/servidor/stacks/backups/backup-silo.sh` (06:15 UTC) **sigue
  intacto**; ese guarda 2 dumps sin cifrar en `~/datos/backups/silo` y sube copias cifradas con rclone a
  Google Drive. Este respaldo es independiente, no sale del servidor y agrega verificación por restauración y
  monitoreo. Decidir si conviven queda para otra fase.

## Validación hecha (2026-12-21, en el servidor)

En un directorio temporal privado (`~/silo-backup-lab.*`, modo 700, borrado al terminar), con una clave
de ensayo descartada:

- `shellcheck -x -S style` sin hallazgos en todos los scripts; `bash -n` ok.
- `tests/selftest.sh`: **26/26 ok** (clave 600 y no impresa, no pisa clave/destino, contenido no legible
  en claro, clave equivocada y archivo alterado fallan con y sin `.sha256`, sin restos al fallar; rotación
  sobre 400 días simulados; estados del monitoreo 0/1/2).
- Respaldo real de producción (sólo lectura): 2,0 MB cifrado, 41 tablas, 13 276 filas, 3 adjuntos, ≈ 2,5 s.
  Incluye compras (11 tablas, p. ej. 3 tickets / 117 líneas / 188 productos) y finanzas (8 tablas,
  262 transacciones).
- Restauración aislada: `pg_restore` ok, **41/41 tablas con conteo idéntico**, 3/3 adjuntos presentes,
  ≈ 14 s en total; sin contenedores ni volúmenes sobrantes.
- Procedimiento manual de restauración, pasos (b) y (d) (`dropdb --force`/`createdb`/`pg_restore`),
  ensayado sobre el contenedor aislado (`--network none`): conteos de `compras.tickets` y
  `finanzas.transactions` iguales al manifiesto.
- Clave equivocada en la verificación → `last-verify.json` en `fail` y el chequeo pasa a CRÍTICO (exit 2).
- Encontrado y corregido durante el ensayo: los padres particionados de `pgboss` inflaban el conteo; y
  `docker exec -i` consumía el stdin del llamador (ahora sólo se usa `-i` cuando hay entrada).
