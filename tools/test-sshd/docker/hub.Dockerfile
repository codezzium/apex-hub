FROM oven/bun:1.4.5
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-client iproute2 procps \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /work
