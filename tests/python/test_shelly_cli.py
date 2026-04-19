import io
import json
import unittest
from contextlib import contextmanager
from unittest import mock

from scripts.shelly_cli import (
    AssistedTestAbort,
    ShellyCliError,
    ShellyRpcClient,
    build_assisted_cases,
    encode_rpc_query_params,
    fetch_eval_snapshot,
    render_script,
    normalize_case_answer,
    verify_uploaded_code,
    split_code_chunks,
    upload_script_code,
)


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def read(self):
        return json.dumps(self.payload).encode("utf-8")

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class RecordingOpener:
    def __init__(self, payload):
        self.payload = payload
        self.requests = []

    def open(self, request, timeout=None):
        self.requests.append((request, timeout))
        return FakeResponse(self.payload)


class UploadRecordingClient:
    def __init__(self):
        self.remote_code = ""
        self.get_attempts = []

    def rpc(self, method, params=None):
        if method == "Script.GetCode":
            offset = params["offset"]
            data = self.remote_code[offset:offset + 4096]
            left = max(len(self.remote_code) - offset - len(data), 0)
            return {"data": data, "left": left}
        raise AssertionError(f"RPC inesperada: {method} {params}")

    def get(self, method, params=None):
        self.get_attempts.append((method, params))
        if method != "Script.PutCode":
            raise AssertionError(f"GET inesperado: {method} {params}")

        if params["append"]:
            self.remote_code += params["code"]
        else:
            self.remote_code = params["code"]
        return {"len": len(self.remote_code)}


class EvalClient:
    def rpc(self, method, params=None):
        if method != "Script.Eval":
            raise AssertionError(f"RPC inesperada: {method}")
        return {"result": '{"online_status":1,"current_mode":"online"}'}


class ByteOffsetCodeClient:
    def __init__(self, code):
        self.code = code

    def rpc(self, method, params=None):
        if method != "Script.GetCode":
            raise AssertionError(f"RPC inesperada: {method}")
        offset = params["offset"]
        data = self.code.encode("utf-8")[offset:offset + 4096].decode("utf-8")
        left = len(self.code.encode("utf-8")) - offset - len(data.encode("utf-8"))
        return {"data": data, "left": max(left, 0)}


class ShellyCliTests(unittest.TestCase):
    def test_get_serializes_query_params_in_rpc_style(self):
        opener = RecordingOpener({"result": {"ok": True}})
        client = ShellyRpcClient("shelly.local", None, None, 3)
        client.opener = opener

        result = client.get(
            "Script.PutCode",
            {
                "id": 6,
                "code": 'print("ok")',
                "append": True,
            },
        )

        self.assertEqual(result, {"ok": True})
        request, timeout = opener.requests[0]
        self.assertEqual(timeout, 3)
        self.assertIn("/rpc/Script.PutCode?", request.full_url)
        self.assertIn("id=6", request.full_url)
        self.assertIn("append=true", request.full_url)
        self.assertIn("code=print%28%22ok%22%29", request.full_url)

    def test_encode_rpc_query_params_keeps_code_raw_but_boolean_lowercase(self):
        encoded = encode_rpc_query_params(
            {
                "id": 6,
                "code": 'const ha_token = "abc";\nprint("ok");',
                "append": True,
            }
        )

        self.assertEqual(encoded["id"], "6")
        self.assertEqual(encoded["append"], "true")
        self.assertEqual(encoded["code"], 'const ha_token = "abc";\nprint("ok");')

    def test_upload_script_code_uses_get_and_preserves_full_code(self):
        client = UploadRecordingClient()
        source = 'print("olá")\n' * 150

        upload_script_code(client, 6, source)

        self.assertEqual(client.remote_code, source)
        self.assertTrue(client.get_attempts[0][1]["append"] is False)
        self.assertTrue(all(call[1]["append"] is True for call in client.get_attempts[1:]))

    def test_split_code_chunks_respects_utf8_limit(self):
        source = "á" * 10 + "b" * 10
        chunks = split_code_chunks(source, 9)

        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(chunk.encode("utf-8")) <= 9 for chunk in chunks))
        self.assertEqual("".join(chunks), source)

    def test_render_script_preserves_unicode(self):
        with mock.patch(
            "scripts.shelly_cli.load_script_source",
            return_value='print("🚀 ação útil")\n// FUNÇÃO\n',
        ):
            rendered = render_script("ignored", "ha.local", "8123", "token")

        self.assertIn('print("🚀 ação útil")', rendered)
        self.assertIn("// FUNÇÃO", rendered)

    def test_verify_uploaded_code_uses_byte_offsets(self):
        code = 'print("😀 ação")\n// FUNÇÃO\n'
        client = ByteOffsetCodeClient(code)

        verify_uploaded_code(client, 6, code)

    def test_fetch_eval_snapshot_accepts_result_string(self):
        snapshot = fetch_eval_snapshot(EvalClient(), 6)
        self.assertEqual(snapshot["online_status"], 1)
        self.assertEqual(snapshot["current_mode"], "online")

    def test_normalize_case_answer_accepts_abort(self):
        with self.assertRaises(AssistedTestAbort):
            normalize_case_answer("abort")

    def test_build_assisted_cases_matches_manual_suite_shape(self):
        cases = build_assisted_cases()
        case_ids = [case_id for case_id, _, _ in cases]
        by_id = {case_id: instructions for case_id, _, instructions in cases}

        self.assertEqual(
            case_ids,
            ["MAN-01", "MAN-02", "MAN-05A", "MAN-05B", "MAN-06", "MAN-07A", "MAN-07B", "MAN-08"],
        )
        self.assertEqual(len(cases), 8)
        self.assertIn("Verificacao de conectividade concluida: ONLINE", by_id["MAN-01"])
        self.assertIn("A aplicar modo fisico ONLINE", by_id["MAN-01"])
        self.assertIn("Verificacao de conectividade concluida: OFFLINE", by_id["MAN-02"])
        self.assertIn("0.3s a 0.7s", by_id["MAN-05A"])
        self.assertIn("Comando em espera", by_id["MAN-05A"])
        self.assertIn("PASS se", by_id["MAN-05A"])
        self.assertIn("regresso a online", by_id["MAN-05B"])
        self.assertIn("Verificacao de conectividade concluida: ONLINE", by_id["MAN-05B"])
        self.assertIn("2 a 3 segundos", by_id["MAN-07A"])
        self.assertIn("nao deve aparecer repetidamente", by_id["MAN-07A"])
        self.assertIn("2 a 3 segundos", by_id["MAN-07B"])
        self.assertIn("OFFLINE", by_id["MAN-07B"])
        self.assertIn("sem retry", by_id["MAN-08"])
        self.assertIn("Nao deve aparecer", by_id["MAN-08"])
        self.assertIn("SKIP", by_id["MAN-08"])
        self.assertIn("Confirma de imediato que esse primeiro clique desliga a luz.", by_id["MAN-02"])
        self.assertIn("A aplicar modo fisico OFFLINE", by_id["MAN-02"])
        self.assertNotIn("se necessario", by_id["MAN-02"].lower())


if __name__ == "__main__":
    unittest.main()
