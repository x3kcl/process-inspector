# The demo seed for the release compose's `demo` profile (docker/docker-compose.release.yml):
# a one-shot container that deploys the demo processes to the profile's engines and starts one
# instance per status arc, over the Flowable REST API only. Build context is `docker/`:
#   docker build -f docker/seed/Dockerfile -t process-inspector-seed docker
#
# The stage is named `runtime` like the other shipping images: scripts/check-base-image-currency.sh
# finds it by that name, and the publish workflows rebuild it uncached (no-cache-filters: runtime)
# so the `apk upgrade` below is never served from a warm layer.
FROM alpine:3.25 AS runtime
RUN apk upgrade --no-cache && apk add --no-cache bash curl python3
WORKDIR /seed
COPY seed.sh /seed/seed.sh
COPY processes /seed/processes
COPY seed/entrypoint.sh /seed/entrypoint.sh
USER nobody
ENTRYPOINT ["bash", "/seed/entrypoint.sh"]
