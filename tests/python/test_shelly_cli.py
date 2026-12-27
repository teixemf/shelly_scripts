import io
import json
import os
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from scripts.shelly_cli import (
    AssistedTestAbort,
    ShellyCliError,
    ShellyRpcClient,
    build_assisted_cases,
    configure_and_start_script,
    deploy,
    deploy_production,
    derive_production_remote_name,
    encode_rpc_query_params,
    fetch_eval_snapshot,
    normalize_case_answer,
    parse_args,
    render_script,
    replace_named_script,
    resolve_zigbee_integration,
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


class ScriptLifecycleClient:
    def __init__(self, running=True):
        self.deleted = []
        self.created = []
        self.started = []
        self.set_configs = []
        self.scripts = [{"id": 3, "name": "ha_watchdog"}]
        self.running = running

    def rpc(self, method, params=None):
        if method == "Script.List":
            return {"scripts": list(self.scripts)}
        if method == "Script.GetStatus":
            return {"running": self.running}
        if method == "Script.Stop":
            self.running = False
            return {}
        if method == "Script.Delete":
            self.deleted.append(params["id"])
            self.scripts = [script for script in self.scripts if script["id"] != params["id"]]
            return {}
        if method == "Script.Create":
            script = {"id": 4, "name": params["name"]}
            self.created.append(script)
            self.scripts.append(script)
            return {"id": script["id"]}
        if method == "Script.SetConfig":
            self.set_configs.append(params)
            return {}
        if method == "Script.Start":
            self.started.append(params["id"])
            self.running = True
            return {}
        raise AssertionError(f"RPC inesperada: {method} {params}")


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
        self.assertIn('const zigbee_integration = "zigbee2mqtt";', rendered)
        self.assertIn('const ha_scheme = "http";', rendered)

    def test_render_script_injects_zha_integration(self):
        with mock.patch(
            "scripts.shelly_cli.load_script_source",
            return_value='print("ok")\n',
        ):
            rendered = render_script(
                "ignored",
                "ha.local",
                "8123",
                "token",
                zigbee_integration="zha",
            )

        self.assertIn('const zigbee_integration = "zha";', rendered)

    def test_https_config_from_env_and_options_reaches_both_uploads(self):
        with TemporaryDirectory() as directory:
            env_file = Path(directory) / ".env"
            env_file.write_text(
                "SHELLY_HOST=shelly.local\nHA_DOMAIN=ha.local\nHA_PORT=443\n"
                "HA_TOKEN=token-de-teste\nHA_SCHEME=https\nHA_TLS_CA=user_ca.pem\n",
                encoding="utf-8",
            )
            cases = [
                ("deploy", deploy, [], 'const ha_tls_ca = "user_ca.pem";'),
                ("deploy-prod", deploy_production, ["--ha-tls-ca", "builtin"], 'const ha_tls_ca = "builtin";'),
            ]
            for command, run, options, expected_ca in cases:
                with self.subTest(command=command), mock.patch.dict(os.environ, {}, clear=True):
                    args = parse_args([command, "--env-file", str(env_file), *options])
                    with (
                        mock.patch("scripts.shelly_cli.ShellyRpcClient"),
                        mock.patch("scripts.shelly_cli.get_device_snapshot"),
                        mock.patch("scripts.shelly_cli.print_device_banner"),
                        mock.patch("scripts.shelly_cli.recreate_named_script", return_value={"id": 4}),
                        mock.patch("scripts.shelly_cli.replace_named_script", return_value={"id": 4}),
                        mock.patch("scripts.shelly_cli.upload_script_code") as upload,
                        mock.patch(
                            "scripts.shelly_cli.configure_and_start_script",
                            return_value={"running": True, "mem_used": 8000, "mem_peak": 9000},
                        ),
                        redirect_stdout(io.StringIO()) as output,
                    ):
                        self.assertEqual(run(args), 0)
                    rendered = upload.call_args.args[2]
                    self.assertIn('const ha_scheme = "https";', rendered)
                    self.assertIn(expected_ca, rendered)
                    self.assertIn("const ha_port = 443;", rendered)
                    self.assertIn(f"const log_verbosity = {3 if command == 'deploy' else 1};", rendered)
                    self.assertEqual("// Shelly Smart Switch Fallback" in rendered, command == "deploy")
                    self.assertIn("mem_used=8000 B, mem_peak=9000 B", output.getvalue())
                    self.assertNotIn("mem_free=", output.getvalue())

    def test_log_verbosity_can_be_overridden_by_cli_or_env(self):
        options = ["deploy-prod", "--env-file", ""]
        with mock.patch.dict(os.environ, {"HA_LOG_VERBOSITY": "2"}, clear=True):
            self.assertEqual(parse_args(options).log_verbosity, 2)
            self.assertEqual(parse_args([*options, "--log-verbosity", "0"]).log_verbosity, 0)

    def test_invalid_transport_config_is_rejected_before_contacting_the_shelly(self):
        required_options = ["--ha-domain", "ha.local", "--ha-port", "443", "--ha-token", "token-de-teste"]
        cases = [
            (["--ha-scheme", "ftp"], "HA_SCHEME inválido"),
            (["--ha-scheme", "https", "--ha-tls-ca", "*"], "HA_TLS_CA inválida"),
            (["--ha-scheme", "http", "--ha-tls-ca", "user_ca.pem"], "requer HA_SCHEME=https"),
        ]
        with mock.patch.dict(os.environ, {}, clear=True):
            for command, run in [("deploy", deploy), ("deploy-prod", deploy_production)]:
                for options, message in cases:
                    with self.subTest(command=command, options=options):
                        args = parse_args([command, "--env-file", "", *required_options, *options])
                        with mock.patch("scripts.shelly_cli.ShellyRpcClient") as client:
                            with self.assertRaisesRegex(ShellyCliError, message):
                                run(args)
                            client.assert_not_called()

    def test_rejects_unknown_zigbee_integration(self):
        with self.assertRaisesRegex(ShellyCliError, "ZIGBEE_INTEGRATION invalida"):
            resolve_zigbee_integration("deconz")

    def test_production_remote_name_defaults_to_script_stem(self):
        self.assertEqual(
            derive_production_remote_name("shelly_scripts/ha_watchdog.js", None),
            "ha_watchdog",
        )
        self.assertEqual(
            derive_production_remote_name("ignored.js", "luz_sala"),
            "luz_sala",
        )

    def test_configure_and_start_can_enable_script_on_boot(self):
        client = ScriptLifecycleClient(running=False)

        status = configure_and_start_script(client, 4, enable_on_boot=True)

        self.assertEqual(status, {"running": True})
        self.assertEqual(client.set_configs, [{"id": 4, "config": {"enable": True}}])
        self.assertEqual(client.started, [4])

    def test_replace_running_script_asks_before_deleting(self):
        client = ScriptLifecycleClient(running=True)

        with redirect_stdout(io.StringIO()), mock.patch("builtins.input", return_value="s"):
            script = replace_named_script(client, "ha_watchdog")

        self.assertEqual(script, {"id": 4, "name": "ha_watchdog"})
        self.assertEqual(client.deleted, [3])
        self.assertEqual(client.created, [{"id": 4, "name": "ha_watchdog"}])

    def test_replace_running_script_can_be_cancelled(self):
        client = ScriptLifecycleClient(running=True)

        with redirect_stdout(io.StringIO()), mock.patch("builtins.input", return_value=""):
            with self.assertRaises(ShellyCliError):
                replace_named_script(client, "ha_watchdog")

        self.assertEqual(client.deleted, [])
        self.assertEqual(client.created, [])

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
