# PostgreSQL 18 + PostGIS + pgmq + btree_gist (contrib). Used by `make dev`, the
# integration tests and, from CS-013, production.
#
# pgmq is installed from its source tarball, pinned by commit and checksum. It is a
# SQL-only extension: `make install` renames one file and copies the scripts, so doing the
# same here avoids a compiler toolchain in the image.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f AS pgmq
# Tag v1.13.2.
ARG PGMQ_VERSION=1.13.2
ARG PGMQ_COMMIT=51468f6ba2afeb4a4a9a67e9a532f37b590a0929
ARG PGMQ_SHA256=ba8bd2cc4023bfab8a5f02859aaddf7670fad0d3fbb3c39dbb21f8dc275753ff
WORKDIR /src
RUN wget -q -O pgmq.tar.gz "https://github.com/pgmq/pgmq/archive/${PGMQ_COMMIT}.tar.gz" \
    && echo "${PGMQ_SHA256}  pgmq.tar.gz" | sha256sum -c - \
    && tar -xzf pgmq.tar.gz --strip-components=2 "pgmq-${PGMQ_COMMIT}/pgmq-extension" \
    && grep -qx "default_version = '${PGMQ_VERSION}'" pgmq.control \
    && mkdir /out \
    && cp pgmq.control sql/pgmq--*.sql /out/ \
    && cp sql/pgmq.sql "/out/pgmq--${PGMQ_VERSION}.sql"

FROM postgis/postgis:18-3.7@sha256:5444531ee802df86c55f9c9b36f95b1c56b99768278c48105e9e927fe8359a7a
COPY --from=pgmq /out/ /usr/share/postgresql/18/extension/
# The base image's script creates a template database and postgis_topology; we use neither.
RUN rm /docker-entrypoint-initdb.d/10_postgis.sh
COPY initdb/ /docker-entrypoint-initdb.d/
