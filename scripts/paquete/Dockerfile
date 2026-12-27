# Donde se arma el .deb: Ubuntu 24.04, para que ande de ahí en adelante.
FROM ubuntu:24.04
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    build-essential ca-certificates cmake curl git libayatana-appindicator3-dev libgtk-3-dev librsvg2-dev \
    libssl-dev libwebkit2gtk-4.1-dev pkg-config python3 xz-utils zstd > /dev/null
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - > /dev/null \
    && apt-get install -y -qq nodejs > /dev/null && npm install -g pnpm@10 > /dev/null
RUN useradd -m armar && install -d -o armar /trabajo /cache /salida
USER armar
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal > /dev/null 2>&1 \
    && curl -fsSL https://astral.sh/uv/install.sh | sh > /dev/null 2>&1
ENV PATH=/home/armar/.cargo/bin:/home/armar/.local/bin:/usr/local/bin:/usr/bin:/bin CI=true
WORKDIR /trabajo
