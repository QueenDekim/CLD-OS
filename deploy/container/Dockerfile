FROM debian:12-slim AS base

ARG CLD_VERSION
LABEL org.opencontainers.image.title="CLD/OS" \
      org.opencontainers.image.source="https://github.com/QueenDekim/CLD-OS" \
      org.opencontainers.image.version="${CLD_VERSION}"

COPY cld-os.deb /tmp/cld-os.deb
RUN dpkg --add-architecture i386 \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates sudo tini wine wine64 wine32:i386 xvfb xauth /tmp/cld-os.deb \
    && rm -f /tmp/cld-os.deb \
    && rm -rf /var/lib/apt/lists/*

COPY entrypoint.sh /usr/local/sbin/cld-os-entrypoint
COPY healthcheck.py /usr/local/lib/cld-os/healthcheck.py
COPY container-runtime.py /usr/local/lib/cld-os/container-runtime.py
RUN chmod 0755 /usr/local/sbin/cld-os-entrypoint \
    && install -d -m 0700 /run/secrets

ENV CLD_CONTAINER=1 \
    CLD_PORT=18443 \
    CLD_PASSWORD_FILE=/run/secrets/cld-os-password

EXPOSE 18443/tcp
HEALTHCHECK --interval=20s --timeout=4s --start-period=10s \
    CMD ["/usr/bin/python3", "-E", "/usr/local/lib/cld-os/healthcheck.py"]
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/sbin/cld-os-entrypoint"]

FROM base AS desktop
COPY x11-launchers.sh /tmp/x11-launchers.sh
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends x11-apps xfonts-base \
    && sh /tmp/x11-launchers.sh \
    && rm /tmp/x11-launchers.sh \
    && rm -rf /var/lib/apt/lists/*

FROM desktop AS chrome
RUN install -d -m 0755 /etc/apt/keyrings \
    && python3 -c 'import urllib.request; urllib.request.urlretrieve("https://dl.google.com/linux/linux_signing_key.pub", "/etc/apt/keyrings/google-chrome.asc")' \
    && printf '%s\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.asc] https://dl.google.com/linux/chrome/deb/ stable main' \
        > /etc/apt/sources.list.d/cld-google-chrome.list \
    && printf '%s\n' 'repo_add_once="false"' 'repo_reenable_on_distupgrade="false"' > /etc/default/google-chrome \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends google-chrome-stable fonts-liberation \
    && rm -f /etc/apt/sources.list.d/google-chrome.list \
    && rm -rf /var/lib/apt/lists/*
