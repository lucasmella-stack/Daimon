"""Cliente del ayudante de portal: protocolo JSON por línea con un ayudante falso."""

from __future__ import annotations

import asyncio
import base64
import json
import sys

from daimon_host.hablationx.capture import PortalStream


def jpeg_b64(width: int = 100, height: int = 50) -> str:
    sof = b"\xff\xc0\x00\x11\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03" + b"\x00" * 9
    return base64.b64encode(b"\xff\xd8" + sof + b"\xff\xd9").decode()


FAKE_HELPER = r"""
import base64, json, sys
log = open(LOGFILE, 'a', encoding='utf-8')
for line in sys.stdin:
    msg = json.loads(line)
    log.write(json.dumps(msg) + '\n'); log.flush()
    op = msg.get('op'); mid = msg.get('id')
    if op == 'start':
        print(json.dumps({'ev': 'ready', 'id': mid, 'streams': [{'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100}]}), flush=True)
        print(json.dumps({'ev': 'frame', 'stream': 0, 'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100, 'image_w': 100, 'image_h': 50, 'jpeg_b64': JPEG}), flush=True)
    elif op == 'config':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
    elif op == 'motion':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
    elif op == 'button':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
    elif op == 'keysym':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
    elif op == 'scroll':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
    elif op == 'stop':
        print(json.dumps({'ev': 'ok', 'id': mid}), flush=True)
        break
"""


def test_captura_continua_y_manos_por_el_mismo_pipe(tmp_path):
    log = tmp_path / "orders.jsonl"
    helper = tmp_path / "fake_portal.py"
    helper.write_text(
        f"LOGFILE = {str(log)!r}\nJPEG = {jpeg_b64()!r}\n" + FAKE_HELPER,
        encoding="utf-8",
    )
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=5)
        frame = await stream.capture(max_width=1280, quality=82, fps=12.0)
        assert frame.primary is not None
        assert (frame.primary.image_w, frame.primary.image_h) == (100, 50)
        assert frame.primary.jpeg_b64
        await stream.click(50, 25)  # desktop 200x100 -> stream relativo 50,25
        await stream.close()

    asyncio.run(scenario())
    orders = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    ops = [order["op"] for order in orders]
    assert ops[0] == "start" and ops[-1] == "stop"
    assert "motion" in ops and ops.count("button") == 2
    motion = next(order for order in orders if order["op"] == "motion")
    assert motion["stream"] == 7 and motion["x"] == 50.0 and motion["y"] == 25.0


def test_error_del_ayudante_se_propaga(tmp_path):
    helper_code = "\n".join(
        [
            "import json, sys",
            "for line in sys.stdin:",
            "    msg = json.loads(line)",
            "    print(json.dumps({'ev': 'error', 'id': msg.get('id'), 'reason': 'el sistema dijo que no'}), flush=True)",
            "    break",
        ]
    )
    helper = tmp_path / "fake_portal_error.py"
    helper.write_text(helper_code, encoding="utf-8")
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        try:
            await stream.connect(timeout=2)
        except RuntimeError as exc:
            return str(exc)
        finally:
            await stream.close()
        return ""

    assert "el sistema dijo que no" in asyncio.run(scenario())


def test_capture_espera_sin_cuadros_y_falla_con_mensaje(tmp_path, monkeypatch):
    from daimon_host.hablationx import capture as capture_module

    monkeypatch.setattr(capture_module, "CAPTURE_WAIT_S", 0.2)
    helper_code = "\n".join(
        [
            "import json, sys",
            "for line in sys.stdin:",
            "    msg = json.loads(line)",
            "    if msg.get('op') == 'start':",
            "        print(json.dumps({'ev': 'ready', 'id': msg.get('id'), 'streams': []}), flush=True)",
        ]
    )
    helper = tmp_path / "fake_portal_noframe.py"
    helper.write_text(helper_code, encoding="utf-8")
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=2)
        try:
            await stream.capture(max_width=1280, quality=82, fps=12.0)
        except RuntimeError as exc:
            return str(exc)
        finally:
            await stream.close()
        return ""

    assert "a tiempo" in asyncio.run(scenario())


def test_scroll_con_dy_cero_no_manda_nada(tmp_path):
    log = tmp_path / "orders.jsonl"
    helper = tmp_path / "fake_portal_scroll.py"
    helper.write_text(
        f"LOGFILE = {str(log)!r}\nJPEG = {jpeg_b64()!r}\n" + FAKE_HELPER,
        encoding="utf-8",
    )
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=5)
        await stream.scroll(50, 25, 0)
        await stream.close()

    asyncio.run(scenario())
    orders = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert "scroll" not in [order["op"] for order in orders]


def test_frames_entrega_cada_cuadro_nuevo(tmp_path):
    log = tmp_path / "orders.jsonl"
    helper_code = f"""import json, sys, time
LOGFILE = {str(log)!r}
JPEG = {jpeg_b64()!r}
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get('op') == 'start':
        print(json.dumps({{'ev': 'ready', 'id': msg.get('id'), 'streams': [{{'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100}}]}}), flush=True)
        print(json.dumps({{'ev': 'frame', 'stream': 0, 'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100, 'image_w': 100, 'image_h': 50, 'jpeg_b64': JPEG}}), flush=True)
        time.sleep(0.05)
        print(json.dumps({{'ev': 'frame', 'stream': 0, 'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100, 'image_w': 100, 'image_h': 50, 'jpeg_b64': JPEG}}), flush=True)
    elif msg.get('op') == 'stop':
        print(json.dumps({{'ev': 'ok', 'id': msg.get('id')}}), flush=True)
        break
"""
    helper = tmp_path / "fake_portal_frames.py"
    helper.write_text(helper_code, encoding="utf-8")
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        received: list = []

        async def consume():
            async for frame in stream.frames():
                received.append(frame.digest)
                if len(received) >= 2:
                    break

        task = asyncio.create_task(consume())
        await asyncio.sleep(0)
        await stream.connect(timeout=5)
        await asyncio.wait_for(task, timeout=2)
        await stream.close()
        return received

    received = asyncio.run(scenario())
    assert len(received) == 2


def test_scroll_positivo_baja_en_linux(tmp_path):
    log = tmp_path / "orders.jsonl"
    helper = tmp_path / "fake_portal_scroll.py"
    helper.write_text(
        f"LOGFILE = {str(log)!r}\nJPEG = {jpeg_b64()!r}\n" + FAKE_HELPER,
        encoding="utf-8",
    )
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=5)
        await stream.scroll(50, 25, 120)
        await stream.close()

    asyncio.run(scenario())
    orders = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    scroll = next(order for order in orders if order["op"] == "scroll")
    assert scroll["steps"] == 1


def test_linea_grande_del_ayudante_no_rompe_el_lector(tmp_path):
    big = "A" * 200_000
    helper_code = f"""import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get('op') == 'start':
        print(json.dumps({{'ev': 'ready', 'id': msg.get('id'), 'streams': [{{'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100}}]}}), flush=True)
        print(json.dumps({{'ev': 'frame', 'stream': 0, 'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100, 'image_w': 100, 'image_h': 50, 'jpeg_b64': {big!r}}}), flush=True)
    elif msg.get('op') == 'stop':
        print(json.dumps({{'ev': 'ok', 'id': msg.get('id')}}), flush=True)
        break
"""
    helper = tmp_path / "fake_portal_big.py"
    helper.write_text(helper_code, encoding="utf-8")
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=5)
        frame = await stream.capture(max_width=1280, quality=82, fps=12.0)
        await stream.close()
        return frame

    frame = asyncio.run(scenario())
    assert frame.primary is not None and len(frame.primary.jpeg_b64) == len(big)


def test_ayudante_caido_se_reporta_en_capture(tmp_path):
    helper_code = """import json, sys
for line in sys.stdin:
    msg = json.loads(line)
    if msg.get('op') == 'start':
        print(json.dumps({'ev': 'ready', 'id': msg.get('id'), 'streams': [{'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100}]}), flush=True)
        print(json.dumps({'ev': 'frame', 'stream': 0, 'node': 7, 'x': 0, 'y': 0, 'w': 200, 'h': 100, 'image_w': 100, 'image_h': 50, 'jpeg_b64': 'QUJD'}), flush=True)
        break
"""
    helper = tmp_path / "fake_portal_dies.py"
    helper.write_text(helper_code, encoding="utf-8")
    stream = PortalStream(command=[sys.executable, "-I", str(helper)])

    async def scenario():
        await stream.connect(timeout=5)
        for _ in range(200):
            if stream._dead_reason:
                break
            await asyncio.sleep(0.01)
        try:
            await stream.capture(max_width=1280, quality=82, fps=12.0)
        except RuntimeError as exc:
            return str(exc)
        finally:
            await stream.close()
        return ""

    assert "cerró" in asyncio.run(scenario())
