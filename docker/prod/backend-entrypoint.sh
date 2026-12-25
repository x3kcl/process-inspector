#!/bin/sh
# Entrypoint of the backend in docker-compose.prod.yml: trust one extra certificate authority.
#
# PI_TLS_CA (docker/prod/env.example) is mounted at /certificates/pi-ca.crt. When it holds a
# certificate, it is added to a copy of the JVM truststore, so the backend can reach an identity
# provider whose certificate a private CA signed (the Keycloak example behind the proxy with your
# own certificate). Empty (the default mount is /dev/null): the JVM's own truststore, unchanged.
set -eu
CA="${PI_CA_FILE:-/certificates/pi-ca.crt}"
if [ -s "$CA" ]; then
  STORE="${TMPDIR:-/tmp}/pi-truststore.p12"
  cp "$JAVA_HOME/lib/security/cacerts" "$STORE"
  keytool -importcert -noprompt -trustcacerts -alias pi-tls-ca -file "$CA" \
    -keystore "$STORE" -storepass changeit >/dev/null
  export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Djavax.net.ssl.trustStore=$STORE -Djavax.net.ssl.trustStorePassword=changeit"
  echo "backend-entrypoint: trusting the certificate authority in PI_TLS_CA"
fi
exec java -jar app.jar
