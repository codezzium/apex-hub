FROM debian:trixie-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server openssh-sftp-server procps coreutils python3 \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && mkdir -p /run/sshd \
 && useradd -m -s /bin/bash dev \
 && usermod -p '*' dev \
 && install -d -m 700 -o dev -g dev /home/dev/.ssh
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
COPY machine-entrypoint.sh /usr/local/bin/machine-entrypoint.sh
RUN chmod 755 /usr/local/bin/machine-entrypoint.sh
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/machine-entrypoint.sh"]
