# 🚀 NestJS API - Production Deploy Stack

Stack completo de producción para desplegar una API de NestJS con PostgreSQL en un VPS Ubuntu, usando Docker, Nginx y CI/CD con GitHub Actions.

## 📋 Stack

| Componente | Función | Puerto público |
|------------|---------|----------------|
| **Nginx** | Reverse proxy + SSL termination | 80, 443 |
| **NestJS API** | Aplicación backend | 3000 (interno) |
| **PostgreSQL** | Base de datos | 5432 (interno) |
| **Certbot** | SSL automático Let's Encrypt | - |
| **pgAdmin** | Admin DB (SSH tunnel) | 5050 (solo localhost) |

## 🏗️ Arquitectura

```
Internet
   │
   │ HTTPS (443)
   ▼
┌──────────┐
│  Nginx   │ ◄── reverse proxy + SSL
└────┬─────┘
     │
     │ http://api:3000
     ▼
┌──────────┐
│  NestJS  │
└────┬─────┘
     │
     │ postgresql://postgres:5432
     ▼
┌──────────┐
│PostgreSQL│
└──────────┘

pgAdmin ↗ (solo 127.0.0.1:5050 en VPS → acceso vía SSH tunnel)
```

## 🚀 Setup inicial (una sola vez)

### 1. Preparar el VPS

```bash
# Conectarse al VPS
ssh root@TU_VPS_IP

# Ejecutar hardening
sudo ./scripts/setup-vps.sh
```

Esto instala: Docker, UFW firewall, fail2ban, configura SSH seguro, etc.

### 2. Configurar DNS

Apunta tu dominio (ej: `api.tudominio.com`) a la IP del VPS con un registro A.

Espera 5-10 minutos a que propague.

### 3. Clonar el repo en el VPS

```bash
# Como usuario con sudo (no root)
sudo mkdir -p /opt/myapi && sudo chown $USER:$USER /opt/myapi
cd /opt/myapi
git clone https://github.com/TU_USUARIO/TU_REPO.git .

# Configurar variables de entorno
cp .env.example .env
nano .env
# ⚠️ Cambiar TODOS los passwords y secrets
```

### 4. Generar certificados SSL

```bash
cd /opt/myapi
./scripts/init-ssl.sh
```

### 5. Levantar el stack

```bash
# Modo simple (docker compose)
docker compose up -d

# O modo Swarm (más robusto, recomendado para producción)
docker swarm init
docker stack deploy -c compose.yaml myapi
```

### 6. Verificar

```bash
# Ver estado
docker compose ps  # o: docker stack services myapi

# Ver logs
docker compose logs -f api

# Probar
curl https://api.tudominio.com/health
```

## 🔧 Comandos útiles

```bash
# Ver logs en tiempo real
docker compose logs -f api

# Reiniciar un servicio
docker compose restart api

# Ejecutar migraciones (ejemplo con TypeORM)
docker compose exec api npm run typeorm:migration:run

# Acceder a la shell del container
docker compose exec api sh

# Backup de la DB
./scripts/backup.sh

# Ver uso de recursos
docker stats
```

## 🗄️ Acceder a pgAdmin (vía SSH tunnel)

Desde tu **máquina local**:

```bash
ssh -L 5050:127.0.0.1:5050 usuario@TU_VPS_IP
```

Luego abre en tu navegador: http://localhost:5050

> 🔒 pgAdmin **NO está expuesto al público**. Solo accesible desde tu PC vía SSH.

### Otras variantes del tunnel

```bash
# Con un puerto SSH no estándar
ssh -p 2222 -L 5050:127.0.0.1:5050 usuario@TU_VPS_IP

# Con clave SSH específica
ssh -i ~/.ssh/mi_clave -L 5050:127.0.0.1:5050 usuario@TU_VPS_IP

# Mantener el tunnel vivo (auto-reconexión)
ssh -o ServerAliveInterval=60 -o ServerAliveCountMax=3 -L 5050:127.0.0.1:5050 usuario@TU_VPS_IP
```

## 🔄 CI/CD con GitHub Actions

### Secrets requeridos

Configura en tu repo de GitHub (`Settings > Secrets and variables > Actions`):

| Secret | Descripción | Ejemplo |
|--------|-------------|---------|
| `VPS_HOST` | IP o dominio del VPS | `203.0.113.10` |
| `VPS_USER` | Usuario SSH | `deploy` |
| `VPS_SSH_KEY` | Clave privada SSH | `-----BEGIN OPENSSH...` |
| `DOMAIN` | Dominio de la API | `api.tudominio.com` |

### Flujo automático

1. **Push a `main`** → CI (lint, test, build) → Build & push de imagen → Deploy al VPS
2. **Pull Request** → Solo CI (lint + test + build)
3. **Manual** → `workflow_dispatch` desde GitHub

### Generar SSH key para deploy

```bash
# En tu máquina local
ssh-keygen -t ed25519 -C "github-deploy" -f ~/.ssh/github_deploy

# Copiar la pública al VPS
ssh-copy-id -i ~/.ssh/github_deploy.pub usuario@TU_VPS_IP

# La clave PRIVADA va a GitHub Secrets como VPS_SSH_KEY
cat ~/.ssh/github_deploy
```

## 🐝 Modo Swarm (recomendado para producción)

Single-node Swarm te da:
- ✅ Rolling updates automáticos
- ✅ Auto-restart de contenedores unhealthy
- ✅ Secrets como objetos de primera clase
- ✅ Camino fácil a multi-nodo en el futuro

```bash
# Inicializar
docker swarm init

# Deploy
docker stack deploy -c compose.yaml myapi

# Ver servicios
docker stack services myapi

# Ver logs
docker service logs -f myapi_api

# Actualizar tras cambiar compose.yaml
docker stack deploy -c compose.yaml myapi

# Escalar la API
docker service scale myapi_api=2
```

## 📦 Estructura del proyecto

```
.
├── api/                       # Código NestJS (de tu repo)
│   ├── Dockerfile
│   ├── .dockerignore
│   └── src/
├── nginx/
│   ├── nginx.conf
│   └── conf.d/
│       └── default.conf
├── pgadmin/
│   └── servers.json
├── scripts/
│   ├── setup-vps.sh          # Hardening inicial del VPS
│   ├── init-ssl.sh           # Generar SSL primera vez
│   ├── deploy.sh             # Deploy (lo llama GitHub Actions)
│   └── backup.sh             # Backup de PostgreSQL
├── certbot/                   # Certificados SSL (gitignored)
├── compose.yaml              # Stack definition
├── .env.example              # Template de variables
└── .github/
    └── workflows/
        └── deploy.yml        # GitHub Actions
```

## 🔐 Seguridad

✅ **Lo que está protegido:**
- API expuesta solo vía HTTPS
- PostgreSQL sin acceso público (solo red Docker interna)
- pgAdmin sin acceso público (solo SSH tunnel)
- Firewall UFW restrictivo
- Fail2ban contra brute force SSH
- SSH solo con clave pública (password auth deshabilitado)
- Root login deshabilitado
- Security headers en Nginx
- Rate limiting en Nginx

## 💾 Backups

### Automático (cron)

```bash
# Editar crontab
crontab -e

# Agregar: backup diario a las 3am
0 3 * * * cd /opt/myapi && ./scripts/backup.sh >> /var/log/myapi-backup.log 2>&1
```

### Manual

```bash
./scripts/backup.sh
```

Los backups se guardan en `./backups/` y se eliminan automáticamente los mayores a 7 días.

### Restaurar

```bash
# Listar backups disponibles
ls -lh backups/

# Restaurar
gunzip -c backups/postgres_20260101_030000.sql.gz | \
  docker exec -i $(docker compose ps -q postgres) \
  psql -U $POSTGRES_USER -d $POSTGRES_DB
```

## 🆘 Troubleshooting

### La API no arranca

```bash
docker compose logs api
docker compose exec api sh  # entrar al container
```

### Nginx da 502 Bad Gateway

La API no está healthy. Verifica:
```bash
docker compose ps  # ver estado
docker compose logs api
curl http://localhost:3000/health  # desde dentro del VPS
```

### Certificado SSL no se genera

1. Verificar DNS: `dig +short api.tudominio.com` debe apuntar a tu IP
2. Puerto 80 debe estar abierto y libre temporalmente
3. Verificar email en `.env` (ADMIN_EMAIL)

### pgAdmin no carga después del SSH tunnel

```bash
# Verificar que pgAdmin está corriendo
docker compose --profile tools ps

# Levantar pgAdmin si no está
docker compose --profile tools up -d pgadmin

# Ver logs
docker compose logs pgadmin
```

## 📚 Referencias

- [Docker Compose V2 docs](https://docs.docker.com/compose/)
- [NestJS Docker best practices](https://docs.nestjs.com/first-steps)
- [Let's Encrypt con Certbot](https://certbot.eff.org/)
- [Nginx config generator](https://www.digitalocean.com/community/tools/nginx)
- [Bret Fisher - Docker Swarm vs Compose](https://github.com/BretFisher/ama/discussions/146)
