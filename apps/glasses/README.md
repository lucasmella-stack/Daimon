# @daimon/glasses

**Todavía no hay código acá**: son las notas de un prototipo, Daimon Hårband, una app de Android sin pantalla que va en una
diadema con cámaras.

## Hardware target

- Moto X Play XT1562 (placa desnuda)
- SoC Snapdragon 615, 2GB RAM, Android 5.1
- Cámara lateral 5MP vía ribbon FFC 20cm
- Cámara lateral USB OTG en sien contraria
- Audio salida: transductor conducción ósea
- Micrófono: interno o externo
- LED de estado
- Sin pantalla, sin UI

## Stack previsto

- Android nativo (Kotlin) compatible con API 22 (Lollipop)
- CameraX / Camera2 para cámara lateral
- UVCCamera para USB OTG
- SpeechRecognizer / Whisper para STT
- Modelo local de visión o backend remoto como fallback
- TextToSpeech nativo → transductor
- Comunicación WiFi/WebRTC con `@daimon/shell` del usuario

## Pendientes hardware

- Confirmar boot completo vía ADB
- Extensor FFC tipo B 32pin 0.5mm 20cm
- Módulo cámara USB tiny + adaptador OTG
- Diseño 3D cajita nuca + arco
