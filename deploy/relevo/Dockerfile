# El servidor del relevo (spec 2026-12-20-daimon-sin-pc). El binario lo compila `build.sh` en un contenedor con
# tope de memoria (Debian trixie, la misma glibc que esta imagen); acá sólo se copia.
FROM debian:trixie-slim
RUN useradd --system --uid 10001 relevo
COPY daimon-relay-server /usr/local/bin/daimon-relay-server
USER relevo
ENV RELAY_BIND=0.0.0.0:8080
EXPOSE 8080
CMD ["daimon-relay-server"]
