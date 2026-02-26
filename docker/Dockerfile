FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:99
ENV RESOLUTION=3840x2160x24

# Install dependencies
RUN apt-get update && apt-get install -y \
    # Virtual display
    xvfb \
    # Window manager (lightweight)
    fluxbox \
    # Chrome dependencies
    wget \
    gnupg \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    # Recording
    ffmpeg \
    # WebRTC/streaming
    pulseaudio \
    # Utils
    supervisor \
    x11vnc \
    websockify \
    && rm -rf /var/lib/apt/lists/*

# Install Chrome
RUN wget -q -O - https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
    && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update \
    && apt-get install -y google-chrome-stable \
    && rm -rf /var/lib/apt/lists/*

# Create app user
RUN useradd -m -s /bin/bash recorder
WORKDIR /home/recorder

# Supervisor config
COPY supervisord.conf /etc/supervisor/conf.d/supervisord.conf

# Recording scripts
COPY scripts/ /opt/scripts/
RUN chmod +x /opt/scripts/*

# Volumes
VOLUME ["/recordings", "/home/recorder/Downloads"]

# Ports
# 5900: VNC
# 6080: noVNC (WebSocket)
# 9222: Chrome DevTools Protocol
EXPOSE 5900 6080 9222

USER recorder

CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor/conf.d/supervisord.conf"]
