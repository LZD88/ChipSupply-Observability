"""Run from the observability checkout on the Linux VM. Only up creates resources."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PROFILES = ("daily", "evaluation", "full")


def environment(profile, current):
    if profile not in PROFILES:
        raise ValueError("unknown stack profile")
    full = profile == "full"
    return dict(current, COMPOSE_PROFILES=profile,
                MANAGEMENT_TRACING_ENABLED="true" if full else "false",
                CHIP_TRACE_SAMPLING="1.0" if full else "0.0",
                OTEL_EXPORTER_OTLP_ENDPOINT="http://otel-collector:4317" if full else "")


def inspect_services(profile, services):
    for name, service in services.items():
        missing = set(service.get("depends_on", {})) - services.keys()
        if missing:
            raise ValueError(f"{name} requires {sorted(missing)}")
    base = {"mysql", "erp", "redis", "rabbitmq", "agent-api", "frontend", "mcp"}
    offline = {"evaluation-mysql", "evaluation-api", "evaluation-worker", "release-api",
               "evaluation-db-bootstrap", "evaluation-source-bootstrap", "prometheus", "observability"}
    full = {"tempo", "otel-collector", "grafana"}
    required = base | (offline if profile != "daily" else set()) | (full if profile == "full" else set())
    forbidden = (offline if profile == "daily" else set()) | (full if profile != "full" else set())
    if required - services.keys() or forbidden.intersection(services):
        raise ValueError(f"service selection does not match {profile}")
    if profile != "daily":
        required_env = {
            "evaluation-mysql": ["MYSQL_ROOT_PASSWORD"],
            "evaluation-source-bootstrap": ["RELEASE_SOURCE_PASSWORD", "EVALUATION_SOURCE_PASSWORD"],
            "evaluation-db-bootstrap": ["EVALUATION_DB_PASSWORD", "EVALUATION_API_DB_PASSWORD",
                                        "EVALUATION_RELEASE_DB_PASSWORD"],
        }
        if profile == "full":
            required_env["grafana"] = ["GF_SECURITY_ADMIN_PASSWORD"]
        for name, keys in required_env.items():
            for key in keys:
                if not services[name]["environment"].get(key):
                    raise ValueError(f"missing {key} for {name}")
    init = {s for s in services if s.endswith(("-bootstrap", "-init"))}
    caps = {k: int(v["mem_limit"]) // (1024 * 1024) for k, v in services.items() if v.get("mem_limit")}
    return {"profile": profile, "services": sorted(services), "oneShot": sorted(init),
            "longRunning": len(services) - len(init), "limitsMiB": caps}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=PROFILES)
    parser.add_argument("action", choices=("plan", "dry-run", "up", "status"), default="plan", nargs="?")
    args = parser.parse_args()
    if not sys.platform.startswith("linux") or os.environ.get("DOCKER_HOST", "").startswith(("tcp:", "ssh:")):
        parser.error("Run this on the Linux VM using its local Docker Engine")
    env = environment(args.profile, os.environ)
    cmd = ["docker", "compose", "-f", str(ROOT / "docker-compose.yml"), "--profile", args.profile]

    def compose(*options, capture=False):
        return subprocess.run([*cmd, *options], cwd=ROOT, env=env, check=True, text=True,
                              stdout=subprocess.PIPE if capture else None)

    try:
        services = json.loads(compose("config", "--format", "json", capture=True).stdout)["services"]
        report = inspect_services(args.profile, services)
        print(json.dumps(report, indent=2), flush=True)
        if args.action == "dry-run":
            # A simulated one-shot initializer never exits, so Compose cannot wait for its exit.
            compose("--dry-run", "create", "--no-build", "--pull", "never")
        elif args.action == "up":
            compose("up", "-d", "--build", "--wait", "--wait-timeout", "240")
        elif args.action == "status":
            compose("ps", "-a")
            compose("stats", "--no-stream", "--format", "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}")
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
