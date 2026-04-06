import io
import json
import unittest
from contextlib import contextmanager

from scripts.shelly_cli import (
    AssistedTestAbort,
    ShellyCliError,
    ShellyRpcClient,
    encode_rpc_query_params,
    fetch_eval_snapshot,
    make_transport_safe,
    normalize_case_answer,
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
        self.put_attempts = []
        self.get_attempts = []

    def rpc(self, method, params=None):
        if method == "Script.PutCode":
            self.put_attempts.append((method, params))
            raise ShellyCliError("RPC Script.PutCode falhou (-103): Missing or bad argument 'code'!")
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

    def test_upload_script_code_falls_back_to_get_and_preserves_full_code(self):
        client = UploadRecordingClient()
        source = 'print("olá")\n' * 150

        upload_script_code(client, 6, source)

        self.assertEqual(client.remote_code, source)
        self.assertGreater(len(client.put_attempts), 0)
        self.assertEqual(len(client.put_attempts), len(client.get_attempts))
        self.assertTrue(client.get_attempts[0][1]["append"] is False)
        self.assertTrue(all(call[1]["append"] is True for call in client.get_attempts[1:]))

    def test_split_code_chunks_respects_utf8_limit(self):
        source = "á" * 10 + "b" * 10
        chunks = split_code_chunks(source, 9)

        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(chunk.encode("utf-8")) <= 9 for chunk in chunks))
        self.assertEqual("".join(chunks), source)

    def test_make_transport_safe_converts_script_to_ascii(self):
        source = 'print("🚀 ação útil")\n// FUNÇÃO\n'

        sanitized = make_transport_safe(source)

        self.assertEqual(sanitized, 'print(" acao util")\n// FUNCAO\n')
        self.assertTrue(sanitized.isascii())

    def test_fetch_eval_snapshot_accepts_result_string(self):
        snapshot = fetch_eval_snapshot(EvalClient(), 6)
        self.assertEqual(snapshot["online_status"], 1)
        self.assertEqual(snapshot["current_mode"], "online")

    def test_normalize_case_answer_accepts_abort(self):
        with self.assertRaises(AssistedTestAbort):
            normalize_case_answer("abort")


if __name__ == "__main__":
    unittest.main()
