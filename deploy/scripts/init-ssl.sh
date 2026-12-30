#!/bin/bash
set -euo pipefail

cd /opt/payments-app
if [ ! -f .env ]; then
    echo "❌ .env no encontrado"
    exit 1
fi
set -a; source .env; set +a

if [ -z "${DOMAIN:-}" ] || [ -z "${ADMIN_EMAIL:-}" ]; then
    echo "❌ DOMAIN y ADMIN_EMAIL requeridos"
    exit 1
fi

echo "🌐 Generando SSL para: $DOMAIN"
echo "📧 Email: $ADMIN_EMAIL"

mkdir -p ./certbot/conf ./certbot/www

SERVER_IP=$(curl -s ifconfig.me)
DOMAIN_IP=$(dig +short "$DOMAIN" | head -n1)

if [ -z "$DOMAIN_IP" ]; then
    echo "❌ $DOMAIN no resuelve"
    exit 1
fi

if [ "$SERVER_IP" != "$DOMAIN_IP" ]; then
    echo "⚠️  $DOMAIN ($DOMAIN_IP) != servidor ($SERVER_IP)"
    read -p "¿Continuar? (y/N): " -n 1 -r; echo
    [[ ! $REPLY =~ ^[Yy]$ ]] && exit 1
fi

# Detener cualquier cosa en puerto 80
docker compose down 2>/dev/null || true
fuser -k 80/tcp 2>/dev/null || true
sleep 2

# STANDALONE - certbot levanta su propio server en puerto 80
docker run --rm --name certbot-tmp \
    -p 80:80 \
    -v "$(pwd)/certbot/conf:/etc/letsencrypt" \
    -v "$(pwd)/certbot/www:/var/www/certbot" \
    certbot/certbot certonly \
    --standalone \
    --preferred-challenges http \
    --email "$ADMIN_EMAIL" \
    --agree-tos \
    --no-eff-email \
    -d "$DOMAIN"

echo ""
echo "✅ Certificado generado correctamente"
echo "📂 Ubicación: ./certbot/conf/live/$DOMAIN/"
