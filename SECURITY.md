# Seguridad

**No abras un issue público por un problema de seguridad.** Usá
[«Report a vulnerability»](https://github.com/lucasmella-stack/Daimon/security/advisories/new) o escribí a
`privacidad@daimon.soy`. Contá qué encontraste y cómo reproducirlo. Te respondemos dentro de los siete días.

Durante la beta se corrige sólo la última versión.

## Qué se cuida

Daimon ejecuta comandos, lee archivos y guarda claves en la máquina de quien lo usa. Interesa sobre todo:

- que algo de afuera (una página, un correo, un documento, otra app de la red) consiga que Daimon actúe sin permiso;
- que se pueda usar el host sin la clave, desde la red o desde otra página del navegador;
- que una clave, una charla o un archivo salga de la máquina sin que la persona lo haya elegido;
- que el relevo del móvil, o quien lo controle, pueda leer o fabricar un pedido.

Los servicios escuchan sólo en la propia máquina (`127.0.0.1`). El teléfono entra por un relevo que sólo ve
datos cifrados, y sólo si está vinculado. Abrirlos a una red es una decisión de quien los configura.
