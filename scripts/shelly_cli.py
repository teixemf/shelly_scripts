#!/usr/bin/env python3
"""Helper interno para deploy e testes assistidos em Shelly Gen2+."""

from __future__ import annotations

import argparse
import json
import os
import sys
import textwrap
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DEFAULT_SCRIPT_PATH = Path("shelly_scripts/ha_watchdog.js")
DEFAULT_TIMEOUT = 10
DEFAULT_ZIGBEE_INTEGRATION = "zigbee2mqtt"
SUPPORTED_ZIGBEE_INTEGRATIONS = ("zigbee2mqtt", "zha")
PUT_CODE_CHUNK_SIZE = 900
REQUIRED_METHODS = (
    "Script.List",
    "Script.Create",
    "Script.Delete",
    "Script.PutCode",
    "Script.GetCode",
    "Script.SetConfig",
    "Script.GetStatus",
    "Script.Start",
    "Script.Stop",
    "Switch.GetConfig",
    "Switch.GetStatus",
    "Input.GetStatus",
)


class ShellyCliError(RuntimeError):
    """Erro previsivel do fluxo de CLI."""


class AssistedTestAbort(RuntimeError):
    """Aborta a sessao de testes assistidos por pedido do developer."""


@dataclass
class CaseResult:
    case_id: str
    mode: str
    title: str
    status: str
    notes: str = ""


class ShellyRpcClient:
    def __init__(
        self,
        host: str,
        user: str | None,
        password: str | None,
        timeout: int = DEFAULT_TIMEOUT,
    ):
        self.host = host
        self.user = user
        self.password = password
        self.timeout = timeout
        self.base_url = f"http://{host}"
        self.rpc_url = f"{self.base_url}/rpc"

        handlers = []
        if user is not None or password is not None:
            password_mgr = urllib.request.HTTPPasswordMgrWithDefaultRealm()
            password_mgr.add_password(None, self.base_url, user or "", password or "")
            password_mgr.add_password(None, self.rpc_url, user or "", password or "")
            handlers.append(urllib.request.HTTPDigestAuthHandler(password_mgr))
        self.opener = urllib.request.build_opener(*handlers)

    def rpc(self, method: str, params: dict[str, Any] | None = None) -> Any:
        payload: dict[str, Any] = {
            "id": int(time.time() * 1000) % 1000000,
            "src": "codex-cli",
            "method": method,
        }
        if params is not None:
            payload["params"] = params

        request = urllib.request.Request(
            self.rpc_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                body = response.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            details = exc.read().decode("utf-8", errors="replace")
            raise ShellyCliError(f"RPC HTTP {exc.code} em {method}: {details}") from exc
        except urllib.error.URLError as exc:
            raise ShellyCliError(f"Falha de ligacao ao Shelly em {self.host}: {exc}") from exc

        try:
            data = json.loads(body)
        except json.JSONDecodeError as exc:
            raise ShellyCliError(f"Resposta JSON invalida em {method}: {body}") from exc

        if "error" in data:
            error = data["error"]
            code = error.get("code", "?")
            message = error.get("message", "erro RPC sem mensagem")
            raise ShellyCliError(f"RPC {method} falhou ({code}): {message}")

        if "result" in data:
            return data["result"]
        if "params" in data:
            return data["params"]
        return data

    def get(self, method: str, params: dict[str, Any] | None = None) -> Any:
        query = urllib.parse.urlencode(
            encode_rpc_query_params(params or {}),
            quote_via=urllib.parse.quote,
        )
        url = f"{self.base_url}/rpc/{method}"
        if query:
            url += f"?{query}"

        request = urllib.request.Request(url, method="GET")

        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                body = response.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            details = exc.read().decode("utf-8", errors="replace")
            raise ShellyCliError(f"RPC HTTP {exc.code} em {method}: {details}") from exc
        except urllib.error.URLError as exc:
            raise ShellyCliError(f"Falha de ligacao ao Shelly em {self.host}: {exc}") from exc

        try:
            data = json.loads(body)
        except json.JSONDecodeError as exc:
            raise ShellyCliError(f"Resposta JSON invalida em {method}: {body}") from exc

        if "error" in data:
            error = data["error"]
            code = error.get("code", "?")
            message = error.get("message", "erro RPC sem mensagem")
            raise ShellyCliError(f"RPC {method} falhou ({code}): {message}")

        if "result" in data:
            return data["result"]
        if "params" in data:
            return data["params"]
        return data


def encode_rpc_query_params(params: dict[str, Any]) -> dict[str, str]:
    return {key: encode_rpc_query_value(value) for key, value in params.items()}


def encode_rpc_query_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return value
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return str(value)


def parse_env_file(env_file: str | None) -> None:
    if not env_file:
        return

    path = Path(env_file)
    if not path.exists():
        return

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue

        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if not key or key in os.environ:
            continue
        if value and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        os.environ[key] = value


def bootstrap_env(argv: list[str]) -> None:
    bootstrap = argparse.ArgumentParser(add_help=False)
    bootstrap.add_argument("--env-file", default=os.getenv("ENV_FILE", ".env"))
    known_args, _ = bootstrap.parse_known_args(argv)
    parse_env_file(known_args.env_file)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    if argv is None:
        argv = sys.argv[1:]

    bootstrap_env(argv)

    parser = argparse.ArgumentParser(
        description="Deploy e testes assistidos para Shelly Gen2+."
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--env-file",
        default=os.getenv("ENV_FILE", ".env"),
        help="Ficheiro .env opcional com defaults para este comando",
    )
    common.add_argument("--host", default=os.getenv("SHELLY_HOST"), help="IP ou hostname do Shelly")
    common.add_argument("--user", default=os.getenv("SHELLY_USER"), help="Utilizador do Shelly")
    common.add_argument(
        "--password",
        default=os.getenv("SHELLY_PASSWORD"),
        help="Password do Shelly",
    )
    common.add_argument(
        "--script-path",
        default=os.getenv("SHELLY_SCRIPT_PATH", str(DEFAULT_SCRIPT_PATH)),
        help="Ficheiro JS a carregar/testar",
    )
    common.add_argument(
        "--script-name",
        default=os.getenv("SHELLY_SCRIPT_NAME"),
        help="Nome remoto do script. Default: depende do comando",
    )
    common.add_argument(
        "--timeout",
        type=int,
        default=int(os.getenv("SHELLY_TIMEOUT", str(DEFAULT_TIMEOUT))),
        help="Timeout HTTP em segundos",
    )

    ha_config = argparse.ArgumentParser(add_help=False)
    ha_config.add_argument("--ha-domain", default=os.getenv("HA_DOMAIN"), help="Domínio ou IP do Home Assistant")
    ha_config.add_argument("--ha-port", default=os.getenv("HA_PORT"), help="Porta do Home Assistant")
    ha_config.add_argument("--ha-token", default=os.getenv("HA_TOKEN"), help="Token do Home Assistant")
    ha_config.add_argument(
        "--ha-scheme",
        default=os.getenv("HA_SCHEME"),
        help="Protocolo do Home Assistant: http (por omissão) ou https",
    )
    ha_config.add_argument(
        "--ha-tls-ca",
        default=os.getenv("HA_TLS_CA"),
        help="CA para HTTPS: builtin (por omissão) ou user_ca.pem",
    )
    ha_config.add_argument(
        "--zigbee-integration",
        default=os.getenv("ZIGBEE_INTEGRATION", DEFAULT_ZIGBEE_INTEGRATION),
        help="Integracao Zigbee: zigbee2mqtt ou zha",
    )
    ha_config.add_argument(
        "--log-verbosity",
        type=int,
        choices=range(4),
        default=os.getenv("HA_LOG_VERBOSITY"),
        help="Logging: 0 desligado, 1 erros, 2 informação, 3 depuração",
    )

    subparsers.add_parser("deploy", parents=[common, ha_config], help="Faz deploy do script de teste")
    deploy_prod = subparsers.add_parser(
        "deploy-prod",
        parents=[common, ha_config],
        help="Faz deploy de producao do script",
    )
    deploy_prod.add_argument(
        "--no-enable-on-boot",
        action="store_false",
        dest="enable_on_boot",
        help="Carrega e arranca o script agora, mas nao o inicia no arranque do Shelly",
    )
    deploy_prod.add_argument(
        "--yes",
        action="store_true",
        help="Substitui scripts existentes sem pedir confirmacao",
    )
    deploy_prod.set_defaults(enable_on_boot=True)

    test = subparsers.add_parser("test", parents=[common], help="Corre testes assistidos em CLI")

    characterize = subparsers.add_parser(
        "characterize-relay-reset-window",
        parents=[common],
        help="Experiencia assistida para caracterizar o risco de factory reset",
    )

    return parser.parse_args(argv)


def normalize_optional(value: str | None) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    return normalized or None


def prefer_non_empty(value: str | None, env_name: str) -> str | None:
    normalized = normalize_optional(value)
    if normalized is not None:
        return normalized
    return normalize_optional(os.getenv(env_name))


def resolve_credentials(user: str | None, password: str | None) -> tuple[str | None, str | None]:
    normalized_user = prefer_non_empty(user, "SHELLY_USER")
    normalized_password = prefer_non_empty(password, "SHELLY_PASSWORD")

    if normalized_password and not normalized_user:
        normalized_user = "admin"

    return normalized_user, normalized_password


def resolve_required(value: str | None, env_name: str) -> str:
    resolved = prefer_non_empty(value, env_name)
    if resolved is None:
        raise ShellyCliError(f"Variavel obrigatoria em falta: {env_name}")
    return resolved


def resolve_zigbee_integration(value: str | None) -> str:
    resolved = normalize_optional(value) or DEFAULT_ZIGBEE_INTEGRATION
    if resolved not in SUPPORTED_ZIGBEE_INTEGRATIONS:
        raise ShellyCliError(
            "ZIGBEE_INTEGRATION invalida: " + resolved +
            ". Valores permitidos: " + ", ".join(SUPPORTED_ZIGBEE_INTEGRATIONS)
        )
    return resolved


def load_script_source(script_path: Path) -> str:
    if not script_path.exists():
        raise ShellyCliError(f"Ficheiro de script nao encontrado: {script_path}")
    return script_path.read_text(encoding="utf-8")


def derive_remote_name(script_path: Path, explicit_name: str | None) -> str:
    if explicit_name:
        return explicit_name
    return f"TEST-{script_path.stem}"


def derive_production_remote_name(script_path: Path, explicit_name: str | None) -> str:
    if explicit_name:
        return explicit_name
    return Path(script_path).stem


def render_script(
    script_path: Path,
    ha_domain: str,
    ha_port: str,
    ha_token: str,
    log_verbosity: int = 3,
    zigbee_integration: str = DEFAULT_ZIGBEE_INTEGRATION,
    ha_scheme: str | None = None,
    ha_tls_ca: str | None = None,
    omit_source_header: bool = False,
) -> str:
    port = parse_port(ha_port)
    integration = resolve_zigbee_integration(zigbee_integration)
    scheme = normalize_optional(ha_scheme) or "http"
    tls_ca = normalize_optional(ha_tls_ca) or "builtin"
    if scheme not in ("http", "https"):
        raise ShellyCliError("HA_SCHEME inválido. Valores permitidos: http, https.")
    if tls_ca not in ("builtin", "user_ca.pem"):
        raise ShellyCliError("HA_TLS_CA inválida. Valores permitidos: builtin, user_ca.pem.")
    if tls_ca == "user_ca.pem" and scheme != "https":
        raise ShellyCliError("HA_TLS_CA=user_ca.pem requer HA_SCHEME=https.")

    if log_verbosity not in range(4):
        raise ShellyCliError("HA_LOG_VERBOSITY inválida. Valores permitidos: 0 a 3.")
    source = load_script_source(script_path)
    if omit_source_header:
        lines = source.splitlines(keepends=True)
        first_code_line = next(
            (index for index, line in enumerate(lines) if line.strip() and not line.lstrip().startswith("//")),
            len(lines),
        )
        source = "".join(lines[first_code_line:])
    header = (
        "// Configuracao injectada pelo deploy assistido.\n"
        f"const ha_token = {json.dumps(ha_token)};\n"
        f"const ha_port = {port};\n"
        f"const ha_domain = {json.dumps(ha_domain)};\n"
        f"const ha_scheme = {json.dumps(scheme)};\n"
        f"const ha_tls_ca = {json.dumps(tls_ca)};\n\n"
        f"const zigbee_integration = {json.dumps(integration)};\n"
        f"const log_verbosity = {log_verbosity};\n\n"
    )
    return header + source


def parse_port(raw_port: str) -> int:
    try:
        port = int(raw_port)
    except (TypeError, ValueError) as exc:
        raise ShellyCliError(f"HA_PORT invalida: {raw_port}") from exc
    if port < 1 or port > 65535:
        raise ShellyCliError(f"HA_PORT fora de intervalo: {port}")
    return port


def ensure_required_methods(methods: list[str]) -> None:
    missing = [method for method in REQUIRED_METHODS if method not in methods]
    if missing:
        raise ShellyCliError(
            "Dispositivo sem RPCs necessarias para este fluxo: " + ", ".join(missing)
        )


def ensure_supported_device(config: dict[str, Any]) -> None:
    if "switch:0" not in config or "input:0" not in config:
        raise ShellyCliError(
            "Dispositivo incompativel com o perfil esperado (falta switch:0 ou input:0)."
        )


def get_device_snapshot(client: ShellyRpcClient) -> dict[str, Any]:
    device_info = client.rpc("Shelly.GetDeviceInfo")
    methods = client.rpc("Shelly.ListMethods")
    config = client.rpc("Shelly.GetConfig")
    method_list = methods["methods"] if isinstance(methods, dict) else methods
    ensure_required_methods(method_list)
    ensure_supported_device(config)
    return {
        "device_info": device_info,
        "methods": method_list,
        "config": config,
    }


def print_device_banner(snapshot: dict[str, Any], remote_name: str) -> None:
    info = snapshot["device_info"]
    print("=" * 72)
    print("Shelly alvo")
    print(f"- Nome remoto do script: {remote_name}")
    print(f"- Modelo: {info.get('model', 'desconhecido')}")
    print(f"- App: {info.get('app', 'desconhecida')}")
    print(f"- Firmware: {info.get('fw_id', 'desconhecido')}")
    print(f"- ID: {info.get('id', 'desconhecido')}")
    print("=" * 72)


def print_test_session_header(snapshot: dict[str, Any], remote_name: str) -> None:
    print("=" * 72)
    print("Testes assistidos em Shelly real")
    print(f"- Script remoto: {remote_name}")
    print("- Usa ABORT para terminar a sessao a qualquer momento.")
    print("=" * 72)


def print_test_preconditions() -> None:
    print("Condicoes iniciais antes de comecar:")
    print("- O script remoto indicado acima deve estar carregado e a correr no Shelly.")
    print("- O interruptor fisico deve estar ligado ao input:0.")
    print("- A lampada Zigbee deve estar ligada atraves do relay do Shelly.")
    print("- O log do Shelly deve estar aberto para observacao em tempo real.")
    print("- Para comecar a bateria, assume-se que a infraestrutura smart configurada esta acessivel.")
    print("- Durante os testes normais, evita sequencias repetidas de cortes do relay.")
    print("")


def list_scripts(client: ShellyRpcClient) -> list[dict[str, Any]]:
    result = client.rpc("Script.List")
    if isinstance(result, dict) and "scripts" in result:
        return result["scripts"]
    if isinstance(result, list):
        return result
    raise ShellyCliError(f"Formato inesperado de Script.List: {result}")


def get_or_create_script(client: ShellyRpcClient, remote_name: str) -> dict[str, Any]:
    for script in list_scripts(client):
        if script.get("name") == remote_name:
            return script

    created = client.rpc("Script.Create", {"name": remote_name})
    script_id = created.get("id")
    if script_id is None:
        raise ShellyCliError(f"Script.Create nao devolveu id: {created}")

    return {"id": script_id, "name": remote_name}


def stop_script_if_running(client: ShellyRpcClient, script_id: int) -> None:
    status = client.rpc("Script.GetStatus", {"id": script_id})
    if status.get("running"):
        client.rpc("Script.Stop", {"id": script_id})


def recreate_named_script(client: ShellyRpcClient, remote_name: str) -> dict[str, Any]:
    existing = None
    for script in list_scripts(client):
        if script.get("name") == remote_name:
            existing = script
            break

    if existing is not None:
        stop_script_if_running(client, existing["id"])
        client.rpc("Script.Delete", {"id": existing["id"]})

    return get_or_create_script(client, remote_name)


def upload_script_code(client: ShellyRpcClient, script_id: int, code: str) -> None:
    for index, chunk in enumerate(split_code_chunks(code, PUT_CODE_CHUNK_SIZE)):
        write_script_chunk(client, script_id, chunk, append=index != 0)

    verify_uploaded_code(client, script_id, code)


def write_script_chunk(
    client: ShellyRpcClient,
    script_id: int,
    chunk: str,
    append: bool,
) -> None:
    params = {
        "id": script_id,
        "code": chunk,
        "append": append,
    }
    result = client.get("Script.PutCode", params)
    if "len" not in result:
        raise ShellyCliError(f"Script.PutCode devolveu resposta inesperada: {result}")


def verify_uploaded_code(client: ShellyRpcClient, script_id: int, expected_code: str) -> None:
    chunks: list[str] = []
    offset = 0

    while True:
        result = client.rpc("Script.GetCode", {"id": script_id, "offset": offset})
        data = result.get("data")
        left = result.get("left")

        if data is None or left is None:
            raise ShellyCliError(f"Script.GetCode devolveu resposta inesperada: {result}")

        chunks.append(data)
        offset += len(data.encode("utf-8"))

        if left == 0:
            break

    remote_code = "".join(chunks)
    if remote_code != expected_code:
        expected_bytes = len(expected_code.encode("utf-8"))
        remote_bytes = len(remote_code.encode("utf-8"))
        mismatch_at = first_mismatch_index(expected_code, remote_code)
        expected_excerpt = expected_code[mismatch_at:mismatch_at + 80]
        remote_excerpt = remote_code[mismatch_at:mismatch_at + 80]
        raise ShellyCliError(
            "O codigo remoto verificado com Script.GetCode nao coincide com o render local. "
            f"expected_chars={len(expected_code)}, remote_chars={len(remote_code)}, "
            f"expected_bytes={expected_bytes}, remote_bytes={remote_bytes}, "
            f"mismatch_at={mismatch_at}, "
            f"expected_excerpt={expected_excerpt!r}, remote_excerpt={remote_excerpt!r}"
        )


def first_mismatch_index(expected_code: str, remote_code: str) -> int:
    limit = min(len(expected_code), len(remote_code))
    for index in range(limit):
        if expected_code[index] != remote_code[index]:
            return index
    return limit


def split_code_chunks(code: str, max_bytes: int) -> list[str]:
    chunks: list[str] = []
    current_chars: list[str] = []
    current_size = 0

    for char in code:
        encoded = char.encode("utf-8")
        encoded_size = len(encoded)

        if encoded_size > max_bytes:
            raise ShellyCliError(
                "Encontrado um caractere maior do que o limite de chunk UTF-8."
            )

        if current_chars and current_size + encoded_size > max_bytes:
            chunks.append("".join(current_chars))
            current_chars = [char]
            current_size = encoded_size
            continue

        current_chars.append(char)
        current_size += encoded_size

    if current_chars:
        chunks.append("".join(current_chars))

    if not chunks:
        raise ShellyCliError("O script ficou vazio apos o render do deploy.")

    return chunks


def configure_and_start_script(
    client: ShellyRpcClient,
    script_id: int,
    enable_on_boot: bool = False,
) -> dict[str, Any]:
    client.rpc("Script.SetConfig", {"id": script_id, "config": {"enable": enable_on_boot}})
    client.rpc("Script.Start", {"id": script_id})
    for _ in range(5):
        status = client.rpc("Script.GetStatus", {"id": script_id})
        if status.get("running"):
            return status
        time.sleep(0.2)
    raise ShellyCliError(f"O script nao arrancou corretamente: {status}")


def find_script_by_name(
    client: ShellyRpcClient,
    remote_name: str,
) -> dict[str, Any] | None:
    for script in list_scripts(client):
        if script.get("name") == remote_name:
            return script
    return None


def confirm_replace_running_script(
    client: ShellyRpcClient,
    script: dict[str, Any],
    remote_name: str,
    assume_yes: bool,
) -> None:
    status = client.rpc("Script.GetStatus", {"id": script["id"]})
    if not status.get("running") or assume_yes:
        return

    print(
        f"Ja existe um script remoto chamado '{remote_name}' a correr "
        f"no slot {script['id']}."
    )
    while True:
        try:
            answer = input("Queres substituir este script? [s/N]: ").strip().lower()
        except EOFError as exc:
            raise ShellyCliError(
                "Substituicao cancelada: nao foi possivel ler confirmacao."
            ) from exc

        if answer in {"s", "sim", "y", "yes"}:
            return
        if answer in {"", "n", "nao", "não", "no"}:
            raise ShellyCliError("Deploy cancelado pelo utilizador.")

        print("Resposta invalida. Usa 's' para substituir ou ENTER para cancelar.")


def replace_named_script(
    client: ShellyRpcClient,
    remote_name: str,
    assume_yes: bool = False,
) -> dict[str, Any]:
    existing = find_script_by_name(client, remote_name)
    if existing is not None:
        confirm_replace_running_script(client, existing, remote_name, assume_yes)
        stop_script_if_running(client, existing["id"])
        client.rpc("Script.Delete", {"id": existing["id"]})

    return get_or_create_script(client, remote_name)


def render_deploy_script(args: argparse.Namespace, script_path: Path, production: bool = False) -> str:
    verbosity = args.log_verbosity if args.log_verbosity is not None else (1 if production else 3)
    return render_script(
        script_path,
        resolve_required(args.ha_domain, "HA_DOMAIN"),
        resolve_required(args.ha_port, "HA_PORT"),
        resolve_required(args.ha_token, "HA_TOKEN"),
        log_verbosity=verbosity,
        zigbee_integration=args.zigbee_integration,
        ha_scheme=args.ha_scheme,
        ha_tls_ca=args.ha_tls_ca,
        omit_source_header=production and script_path.name == "ha_watchdog.js",
    )


def print_script_memory(status: dict[str, Any]) -> None:
    metrics = [f"{key}={status[key]} B" for key in ("mem_used", "mem_peak", "mem_free") if key in status]
    if metrics:
        print(f"- Memória no arranque ({', '.join(metrics)})")


def deploy(args: argparse.Namespace) -> int:
    script_path = Path(args.script_path)
    remote_name = derive_remote_name(script_path, args.script_name)
    rendered = render_deploy_script(args, script_path)
    auth_user, auth_password = resolve_credentials(args.user, args.password)
    client = ShellyRpcClient(
        resolve_required(args.host, "SHELLY_HOST"),
        auth_user,
        auth_password,
        args.timeout,
    )
    snapshot = get_device_snapshot(client)
    print_device_banner(snapshot, remote_name)

    script = recreate_named_script(client, remote_name)
    script_id = script["id"]
    print(f"A preparar deploy para o slot {script_id} ({remote_name})...")
    upload_script_code(client, script_id, rendered)
    status = configure_and_start_script(client, script_id)

    print("Deploy concluido com sucesso.")
    print(f"- Slot: {script_id}")
    print(f"- Nome remoto: {remote_name}")
    print(f"- Running: {status.get('running')}")
    print_script_memory(status)
    return 0


def deploy_production(args: argparse.Namespace) -> int:
    script_path = Path(args.script_path)
    remote_name = derive_production_remote_name(script_path, args.script_name)
    rendered = render_deploy_script(args, script_path, production=True)
    auth_user, auth_password = resolve_credentials(args.user, args.password)
    client = ShellyRpcClient(
        resolve_required(args.host, "SHELLY_HOST"),
        auth_user,
        auth_password,
        args.timeout,
    )
    snapshot = get_device_snapshot(client)
    print_device_banner(snapshot, remote_name)

    script = replace_named_script(client, remote_name, args.yes)
    script_id = script["id"]
    print(f"A preparar deploy de producao para o slot {script_id} ({remote_name})...")
    upload_script_code(client, script_id, rendered)
    status = configure_and_start_script(client, script_id, args.enable_on_boot)

    print("Deploy de producao concluido com sucesso.")
    print(f"- Slot: {script_id}")
    print(f"- Nome remoto: {remote_name}")
    print(f"- Running: {status.get('running')}")
    print_script_memory(status)
    print(f"- Arranque no boot: {args.enable_on_boot}")
    return 0


def rpc_case(case_id: str, title: str, fn) -> CaseResult:
    try:
        notes = fn()
    except ShellyCliError as exc:
        return CaseResult(case_id, "AUTO", title, "FAIL", str(exc))
    except Exception as exc:  # pragma: no cover - fallback defensivo
        return CaseResult(case_id, "AUTO", title, "FAIL", f"Erro inesperado: {exc}")

    return CaseResult(case_id, "AUTO", title, "PASS", notes or "")


def normalize_case_answer(answer: str) -> str:
    normalized = answer.strip().upper()
    if normalized in {"ABORT", "A", "Q", "QUIT", "EXIT"}:
        raise AssistedTestAbort("Sessao de testes abortada pelo developer.")
    if normalized in {"PASS", "FAIL", "SKIP"}:
        return normalized
    raise ValueError("Valor invalido.")


def prompt_case_result(case_id: str, title: str, instructions: str) -> CaseResult:
    print("-" * 72)
    print(f"[ASSISTIDO] {case_id} - {title}")
    print(textwrap.dedent(instructions).strip())
    print("Escreve PASS, FAIL, SKIP ou ABORT.")

    while True:
        try:
            raw_answer = input("Resultado [PASS/FAIL/SKIP/ABORT]: ")
        except EOFError as exc:
            raise AssistedTestAbort("Sessao de testes abortada por fim de input.") from exc
        try:
            answer = normalize_case_answer(raw_answer)
            break
        except AssistedTestAbort:
            raise
        except ValueError:
            print("Valor invalido. Usa PASS, FAIL, SKIP ou ABORT.")

    notes = input("Notas curtas (opcional): ").strip()
    return CaseResult(case_id, "ASSISTIDO", title, answer, notes)


def get_named_script(client: ShellyRpcClient, remote_name: str) -> dict[str, Any]:
    for script in list_scripts(client):
        if script.get("name") == remote_name:
            return script
    raise ShellyCliError(f"Script remoto nao encontrado: {remote_name}")


def fetch_eval_snapshot(client: ShellyRpcClient, script_id: int) -> dict[str, Any]:
    result = client.rpc(
        "Script.Eval",
        {
            "id": script_id,
            "code": (
                "JSON.stringify({"
                "online_status:typeof online_status==='undefined' ? null : online_status,"
                "current_mode:typeof current_mode==='undefined' ? null : current_mode,"
                "is_processing:typeof is_processing==='undefined' ? null : is_processing,"
                "pending_state:typeof pending_state==='undefined' ? null : pending_state,"
                "last_processed_state:typeof last_processed_state==='undefined' ? null : last_processed_state,"
                "zigbee_initializing:typeof zigbee_initializing==='undefined' ? null : zigbee_initializing"
                "})"
            ),
        },
    )

    value = None
    if isinstance(result, dict):
        value = result.get("value", result.get("result"))
    else:
        value = result
    if value in (None, ""):
        raise ShellyCliError(f"Script.Eval sem resultado util: {result}")

    try:
        return json.loads(value)
    except json.JSONDecodeError as exc:
        raise ShellyCliError(f"Script.Eval devolveu JSON invalido: {value}") from exc


def collect_runtime_snapshot(client: ShellyRpcClient, script_id: int) -> dict[str, Any]:
    switch_cfg = client.rpc("Switch.GetConfig", {"id": 0})
    switch_status = client.rpc("Switch.GetStatus", {"id": 0})
    input_status = client.rpc("Input.GetStatus", {"id": 0})
    script_status = client.rpc("Script.GetStatus", {"id": script_id})
    snapshot = {
        "switch_in_mode": switch_cfg.get("in_mode"),
        "switch_output": switch_status.get("output"),
        "input_state": input_status.get("state"),
        "script_running": script_status.get("running"),
    }
    try:
        snapshot["runtime"] = fetch_eval_snapshot(client, script_id)
    except ShellyCliError as exc:
        snapshot["runtime_error"] = str(exc)
    return snapshot


def print_runtime_snapshot(client: ShellyRpcClient, script_id: int) -> None:
    snapshot = collect_runtime_snapshot(client, script_id)
    print("- Estado RPC atual")
    print(f"  switch.in_mode: {snapshot['switch_in_mode']}")
    print(f"  switch.output: {snapshot['switch_output']}")
    print(f"  input.state: {snapshot['input_state']}")
    print(f"  script.running: {snapshot['script_running']}")
    if "runtime" in snapshot:
        print(f"  runtime: {json.dumps(snapshot['runtime'], ensure_ascii=True)}")
    else:
        print(f"  runtime: indisponivel ({snapshot['runtime_error']})")


def print_summary(results: list[CaseResult]) -> None:
    print("\n" + "=" * 72)
    print("Resumo final")
    for result in results:
        note_suffix = f" | {result.notes}" if result.notes else ""
        print(
            f"- [{result.mode}] {result.case_id} {result.status}: "
            f"{result.title}{note_suffix}"
        )
    print("=" * 72)


def exit_code_from_results(results: list[CaseResult]) -> int:
    if any(result.status == "FAIL" for result in results):
        return 1
    return 0


def build_assisted_cases() -> list[tuple[str, str, str]]:
    return [
        (
            "MAN-01",
            "Modo online mantem controlo no HA (detached)",
            """
            Estado inicial a observar: luz ligada e alimentada fisicamente.
            1. Garante que a infraestrutura smart configurada esta online.
            2. Confirma visualmente que a luz comeca ligada.
            3. Clica uma vez no interruptor fisico.
            4. Confirma que a lampada nao perde alimentacao fisica.
            5. Observa no log do Shelly se o sistema ficou em online/detached.
            No log, espera ver: "Verificacao de conectividade concluida: ONLINE".
            Se houver transicao real para online, espera ver tambem: "A aplicar modo fisico ONLINE: detached".
            Em online ja estavel, nao precisas de voltar a ver reconfiguracao em todos os cliques.
            """,
        ),
        (
            "MAN-02",
            "Queda da infraestrutura smart ativa fallback local (flip)",
            """
            Estado inicial a observar: luz ligada antes da queda.
            1. Confirma visualmente que a luz comeca ligada.
            2. Desliga HA ou simula indisponibilidade do endpoint.
            3. Clica no interruptor para forcar uma verificacao.
            4. Confirma de imediato que esse primeiro clique desliga a luz.
            5. Observa a transicao para offline e a configuracao para flip.
            6. Faz um clique seguinte para confirmar que o controlo local continua funcional.
            No log, espera ver uma falha como "Falha em HTTP.Request".
            Espera ver tambem: "Verificacao de conectividade concluida: OFFLINE" e "A aplicar modo fisico OFFLINE: flip".
            Se for a primeira entrada em offline, podem surgir: "Primeira vez em modo offline - bloqueando 3s por seguranca" e "Bloqueio de seguranca terminado".
            """,
        ),
        (
            "MAN-05A",
            "Cliques rapidos na transicao para offline",
            """
            Estado inicial a observar: luz ligada e sistema online, pronto para uma transicao real para offline.
            1. Prepara a transicao desligando a infraestrutura validada pelo script ou simulando indisponibilidade do endpoint.
            2. Faz um primeiro clique para desencadear a verificacao.
            3. Faz o segundo clique 0.3s a 0.7s depois do primeiro, antes de aparecer "COMANDO CONCLUIDO - Sistema pronto".
            4. Aguarda cerca de 4s para o ciclo de verificacao fechar e observa o estado final da carga e os logs.
            No log, procura "Novo comando do interruptor recebido" e "Comando em espera".
            Se ambos os cliques chegarem em detached, o efeito acumulado é aplicado ao entrar em flip.
            O ciclo deve acabar com "Verificacao de conectividade concluida: OFFLINE" e "COMANDO CONCLUIDO - Sistema pronto".
            PASS se o sistema nao ficar preso e o estado final observado for coerente com o segundo clique durante a ida para offline.
            FAIL se o Shelly ficar bloqueado, ignorar ambos os cliques ou acabar num estado final incoerente com a sequencia.
            """,
        ),
        (
            "MAN-05B",
            "Cliques rapidos na transicao para online",
            """
            Estado inicial a observar: fallback ativo, luz ligada e sistema pronto para um regresso real a online.
            1. Prepara a transicao restabelecendo a infraestrutura validada pelo script.
            2. Faz um primeiro clique para desencadear a verificacao.
            3. Faz o segundo clique 0.3s a 0.7s depois do primeiro, antes de aparecer "COMANDO CONCLUIDO - Sistema pronto".
            4. Aguarda cerca de 4s para o ciclo de verificacao fechar e observa o estado final da carga e os logs.
            No log, espera ver: "Novo comando do interruptor recebido", "Comando em espera" e depois "Processando comando pendente".
            O ciclo deve acabar com "Verificacao de conectividade concluida: ONLINE" e "COMANDO CONCLUIDO - Sistema pronto".
            PASS se o sistema nao ficar preso e o estado final observado for coerente com o segundo clique durante o regresso a online.
            FAIL se o Shelly ficar bloqueado, ignorar ambos os cliques ou acabar num estado final incoerente com a sequencia.
            """,
        ),
        (
            "MAN-06",
            "Regresso a online apos fallback",
            """
            Estado inicial a observar: fallback ja ativo e luz ligada.
            1. Coloca o sistema em offline com fallback ativo.
            2. Confirma visualmente que a luz comeca ligada nesse estado.
            3. Restabelece a infraestrutura validada pelo script.
            4. Faz um clique que desligue a luz, ou aguarda o proximo ciclo e usa esse clique para desencadear o regresso a online.
            5. Confirma regresso a detached sem a carga voltar a ligar sozinha.
            No log, espera ver uma mensagem de disponibilidade adequada ao modo configurado e "Verificacao de conectividade concluida: ONLINE".
            Se houver mudanca de modo, espera ver tambem: "A aplicar modo fisico ONLINE: detached".
            """,
        ),
        (
            "MAN-07A",
            "Sem reconfiguracoes detached desnecessarias em online estavel",
            """
            Estado inicial a observar: luz ligada, HA online e sistema ja estabilizado em detached.
            1. Confirma visualmente que a luz comeca ligada.
            2. Faz 3 a 5 cliques com 2 a 3 segundos entre cada clique, mantendo o sistema em online estavel.
            3. Observa se surgem reconfiguracoes detached repetidas sem transicao real.
            No log, podes ver "Novo comando do interruptor recebido", "Verificacao de conectividade concluida: ONLINE" e "COMANDO CONCLUIDO - Sistema pronto".
            O que nao deve aparecer repetidamente sem transicao real e: "A aplicar modo fisico ONLINE: detached".
            """,
        ),
        (
            "MAN-07B",
            "Sem reconfiguracoes flip desnecessarias em offline estavel",
            """
            Estado inicial a observar: luz ligada, infraestrutura smart indisponivel e sistema ja estabilizado em flip.
            1. Confirma visualmente que a luz comeca ligada.
            2. Faz 3 a 5 cliques com 2 a 3 segundos entre cada clique, mantendo o sistema em offline estavel.
            3. Observa se surgem reconfiguracoes flip repetidas sem transicao real.
            No log, podes ver "Novo comando do interruptor recebido", "Verificacao de conectividade concluida: OFFLINE" e "COMANDO CONCLUIDO - Sistema pronto".
            O que nao deve aparecer repetidamente sem transicao real e: "A aplicar modo fisico OFFLINE: flip".
            """,
        ),
        (
            "MAN-08",
            "Clique durante falha imediata e transicao para offline",
            """
            Estado inicial a observar: luz ligada e falha temporaria preparada para forcar transicao imediata para offline.
            1. Comeca online.
            2. Introduz uma falha temporaria na verificacao de conectividade.
            3. Faz um clique para iniciar a verificacao.
            4. Confirma que a primeira falha faz o sistema assumir offline sem retry.
            5. Se quiseres exercitar novo input, faz um segundo clique 0.5s a 1.5s depois da transicao para offline.
            6. Aguarda o fecho do ciclo e observa logs, estado final da carga e tempo de recuperacao.
            No log, espera ver uma falha como "Falha em HTTP.Request".
            Espera ver tambem: "Verificacao de conectividade concluida: OFFLINE" e "A aplicar modo fisico OFFLINE: flip".
            Se o clique chegar enquanto existe retry pendente de um check de fundo, esse retry deve ser promovido a fast-fail e fechar sem nova espera.
            Nao deve aparecer: "Verificacao inconclusiva, nova tentativa dentro de 2s".
            PASS se o sistema assumir offline a primeira falha, sem ficar preso, sem logs contraditorios e com um estado final coerente com o ultimo clique relevante.
            FAIL se aparecer retry, se o sistema bloquear, entrar em estados contraditorios ou acabar num estado final incoerente.
            SKIP se nao conseguires reproduzir de forma controlada a falha temporaria.
            """,
        ),
    ]


def run_assisted_tests(args: argparse.Namespace) -> int:
    script_path = Path(args.script_path)
    remote_name = derive_remote_name(script_path, args.script_name)
    auth_user, auth_password = resolve_credentials(args.user, args.password)
    client = ShellyRpcClient(
        resolve_required(args.host, "SHELLY_HOST"),
        auth_user,
        auth_password,
        args.timeout,
    )

    snapshot = get_device_snapshot(client)
    print_test_session_header(snapshot, remote_name)
    print_test_preconditions()
    script = get_named_script(client, remote_name)
    script_id = script["id"]

    results: list[CaseResult] = []

    def auto_running() -> str:
        status = client.rpc("Script.GetStatus", {"id": script_id})
        if not status.get("running"):
            raise ShellyCliError(f"Script remoto parado: {status}")
        return f"slot={script_id}, running={status.get('running')}"

    def auto_components() -> str:
        switch_cfg = client.rpc("Switch.GetConfig", {"id": 0})
        switch_status = client.rpc("Switch.GetStatus", {"id": 0})
        input_status = client.rpc("Input.GetStatus", {"id": 0})
        return (
            f"in_mode={switch_cfg.get('in_mode')}, "
            f"output={switch_status.get('output')}, "
            f"input_state={input_status.get('state')}"
        )

    def auto_eval_snapshot() -> str:
        runtime = fetch_eval_snapshot(client, script_id)
        return json.dumps(runtime, ensure_ascii=True)

    results.append(rpc_case("AUTO-CLI-01", "Script remoto ativo", auto_running))
    results.append(rpc_case("AUTO-CLI-02", "Estado observavel de switch/input", auto_components))
    results.append(rpc_case("AUTO-CLI-03", "Snapshot por Script.Eval", auto_eval_snapshot))

    print_runtime_snapshot(client, script_id)

    try:
        for case_id, title, instructions in build_assisted_cases():
            results.append(prompt_case_result(case_id, title, instructions))
    except AssistedTestAbort as exc:
        print("")
        print(str(exc))
        print_summary(results)
        return 130

    print_summary(results)
    return exit_code_from_results(results)


def run_characterization(args: argparse.Namespace) -> int:
    resolve_required(args.host, "SHELLY_HOST")
    resolve_credentials(args.user, args.password)

    if os.getenv("ALLOW_RELAY_CHARACTERIZATION") != "YES":
        raise ShellyCliError(
            "Caracterizacao bloqueada. Define ALLOW_RELAY_CHARACTERIZATION=YES "
            "e usa apenas uma lampada de teste dedicada."
        )

    print("=" * 72)
    print("Caracterizacao assistida do risco de factory reset")
    print("Este fluxo NAO faz cortes automaticos do relay.")
    print("Usa apenas uma lampada de teste dedicada.")
    print("=" * 72)

    confirmation = input("Confirmas que estas a usar uma lampada de teste? [yes/no]: ").strip().lower()
    if confirmation != "yes":
        raise ShellyCliError("Caracterizacao cancelada pelo utilizador.")

    rounds: list[dict[str, str]] = []
    while True:
        cycles = input("Numero de ciclos testado nesta ronda (ou ENTER para terminar): ").strip()
        if not cycles:
            break
        interval = input("Intervalo entre ciclos em segundos: ").strip()
        print(
            "Executa agora manualmente os ciclos no hardware. "
            "Nao uses o setup principal."
        )
        outcome = input("Resultado observado [OK/RESET/RISCO/STOP]: ").strip().upper()
        notes = input("Notas curtas (opcional): ").strip()
        rounds.append(
            {
                "cycles": cycles,
                "interval": interval,
                "outcome": outcome,
                "notes": notes,
            }
        )
        if outcome in {"RESET", "STOP"}:
            break

    print("\nResumo da caracterizacao")
    for index, round_info in enumerate(rounds, start=1):
        note_suffix = f" | {round_info['notes']}" if round_info["notes"] else ""
        print(
            f"- Ronda {index}: ciclos={round_info['cycles']}, "
            f"intervalo={round_info['interval']}s, "
            f"resultado={round_info['outcome']}{note_suffix}"
        )
    if not rounds:
        print("- Nenhuma ronda registada.")
    return 0


def main() -> int:
    args = parse_args()
    try:
        if args.command == "deploy":
            return deploy(args)
        if args.command == "deploy-prod":
            return deploy_production(args)
        if args.command == "test":
            return run_assisted_tests(args)
        if args.command == "characterize-relay-reset-window":
            return run_characterization(args)
        raise ShellyCliError(f"Comando desconhecido: {args.command}")
    except ShellyCliError as exc:
        print(f"Erro: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
