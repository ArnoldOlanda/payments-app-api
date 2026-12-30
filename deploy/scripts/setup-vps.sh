#!/bin/bash
# =============================================================================
# VPS Hardening - Ejecutar UNA vez al configurar el servidor
# =============================================================================
# Uso: sudo ./scripts/setup-vps.sh
# =============================================================================
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
    echo "❌ Ejecutar como root: sudo $0"
    exit 1
fi

echo "🔒 Iniciando hardening del VPS..."

# -----------------------------------------------------------------------------
# 1. Actualizar sistema
# -----------------------------------------------------------------------------
echo "📦 Actualizando paquetes..."
apt update && apt upgrade -y

# -----------------------------------------------------------------------------
# 2. Instalar paquetes esenciales
# -----------------------------------------------------------------------------
echo "📦 Instalando herramientas base..."
apt install -y \
    curl \
    wget \
    git \
    vim \
    ufw \
    fail2ban \
    unattended-upgrades \
    apt-transport-https \
    ca-certificates \
    gnupg \
    lsb-release \
    dnsutils

# -----------------------------------------------------------------------------
# 3. Instalar Docker
# -----------------------------------------------------------------------------
echo "🐳 Instalando Docker..."
if ! command -v docker &> /dev/null; then
    curl -fsSL https://get.docker.com -o get-docker.sh
    sh get-docker.sh
    rm get-docker.sh

    # Agregar usuario actual al grupo docker
    if [ -n "${SUDO_USER:-}" ]; then
        usermod -aG docker "$SUDO_USER"
        echo "✅ Usuario $SUDO_USER agregado al grupo docker"
    fi
else
    echo "✅ Docker ya instalado"
fi

# -----------------------------------------------------------------------------
# 4. Configurar Firewall (UFW)
# -----------------------------------------------------------------------------
echo "🔥 Configurando firewall..."
ufw default deny incoming
ufw default allow outgoing
ufw allow ssh
ufw allow 80/tcp    # HTTP
ufw allow 443/tcp   # HTTPS
# NO abrimos 5050 (pgAdmin) - solo accesible vía SSH tunnel
# NO abrimos 5432 (Postgres) - solo red interna de Docker

# Desactivar UFW IPv6 si no lo necesitas
sed -i 's/IPV6=yes/IPV6=no/' /etc/ufw/ufw.conf

ufw --force enable
ufw status verbose

# -----------------------------------------------------------------------------
# 5. Configurar Fail2ban
# -----------------------------------------------------------------------------
echo "🛡️  Configurando fail2ban..."
cat > /etc/fail2ban/jail.local <<EOF
[DEFAULT]
bantime = 1h
findtime = 10m
maxretry = 5

[sshd]
enabled = true
port = ssh
filter = sshd
logpath = /var/log/auth.log
maxretry = 3
bantime = 24h
EOF

systemctl enable fail2ban
systemctl restart fail2ban

# -----------------------------------------------------------------------------
# 6. Configurar actualizaciones automáticas
# -----------------------------------------------------------------------------
echo "🔄 Configurando unattended-upgrades..."
dpkg-reconfigure -plow unattended-upgrades

# -----------------------------------------------------------------------------
# 7. Endurecer SSH
# -----------------------------------------------------------------------------
echo "🔐 Endureciendo SSH..."
SSHD_CONFIG="/etc/ssh/sshd_config"
cp "$SSHD_CONFIG" "${SSHD_CONFIG}.bak"

# Configuraciones seguras
sed -i 's/#*PermitRootLogin.*/PermitRootLogin no/' "$SSHD_CONFIG"
sed -i 's/#*PasswordAuthentication.*/PasswordAuthentication no/' "$SSHD_CONFIG"
sed -i 's/#*PubkeyAuthentication.*/PubkeyAuthentication yes/' "$SSHD_CONFIG"
sed -i 's/#*Port.*/Port 22/' "$SSHD_CONFIG"  # Cambiar a otro puerto si quieres obscurity
sed -i 's/#*X11Forwarding.*/X11Forwarding no/' "$SSHD_CONFIG"
sed -i 's/#*MaxAuthTries.*/MaxAuthTries 3/' "$SSHD_CONFIG"
sed -i 's/#*ClientAliveInterval.*/ClientAliveInterval 300/' "$SSHD_CONFIG"

echo ""
echo "⚠️  IMPORTANTE: Antes de reiniciar SSH, asegúrate de:"
echo "   1. Tener tu clave pública en ~/.ssh/authorized_keys"
echo "   2. Probar el acceso en otra terminal"
echo ""
read -p "¿Continuar con el reinicio de SSH? (y/N): " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
    systemctl restart sshd
    echo "✅ SSH reiniciado"
else
    echo "⚠️  SSH no reiniciado. Ejecuta: sudo systemctl restart sshd"
fi

echo ""
echo "✅ Hardening completado"
echo ""
echo "📋 Resumen de puertos abiertos:"
ss -tlnp | grep LISTEN
echo ""
echo "📋 Próximos pasos:"
echo "   1. Clonar tu repo: git clone <repo> /opt/myapi"
echo "   2. Configurar .env: cp .env.example .env && nano .env"
echo "   3. Generar SSL: ./scripts/init-ssl.sh"
echo "   4. Levantar stack: docker compose up -d"
