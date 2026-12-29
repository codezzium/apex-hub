FROM debian:trixie-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    openssh-server openssh-client procps coreutils util-linux python3 git curl ca-certificates \
    xvfb x11-utils x11-xkb-utils xkb-data xdotool openbox xclip chromium firefox-esr fonts-dejavu-core fonts-noto-color-emoji \
    ncurses-bin ncurses-term htop mc vim nano less man-db whiptail dialog tmux screen fzf emacs-nox fish zsh nodejs npm \
 && rm -f /etc/ssh/ssh_host_* && mkdir -p /run/sshd \
 && useradd -m -s /bin/bash dev && usermod -p '*' dev && install -d -m 700 -o dev -g dev /home/dev/.ssh
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 755 /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
