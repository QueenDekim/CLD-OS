FROM debian:12-slim

ARG CLD_VERSION
LABEL org.opencontainers.image.title="CLD/OS" \
      org.opencontainers.image.source="https://github.com/QueenDekim/CLD-OS" \
      org.opencontainers.image.version="${CLD_VERSION}"

COPY cld-os.deb /tmp/cld-os.deb
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates tini /tmp/cld-os.deb \
    && rm -f /tmp/cld-os.deb \
    && rm -rf /var/lib/apt/lists/*

COPY entrypoint.sh /usr/local/sbin/cld-os-entrypoint
COPY healthcheck.py /usr/local/lib/cld-os/healthcheck.py
RUN chmod 0755 /usr/local/sbin/cld-os-entrypoint \
    && install -d -m 0700 /run/secrets

ENV CLD_BIND=0.0.0.0 \
    CLD_PORT=18443 \
    CLD_ORIGIN=https://localhost:18443 \
    CLD_USERNAME=desktop \
    CLD_PASSWORD_FILE=/run/secrets/cld-os-password

EXPOSE 18443/tcp
HEALTHCHECK --interval=20s --timeout=4s --start-period=10s \
    CMD ["/usr/bin/python3", "-E", "/usr/local/lib/cld-os/healthcheck.py"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/sbin/cld-os-entrypoint"]
