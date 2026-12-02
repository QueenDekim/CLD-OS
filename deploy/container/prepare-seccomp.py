#!/usr/bin/env python3
"""Extend the Docker Engine seccomp profile for Chromium's namespace sandbox."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.error import HTTPError, URLError
from urllib.request import urlopen


GITHUB = "https://raw.githubusercontent.com"
NAMESPACE_FLAGS = 0x7E020080
USER, PID, NETWORK = 0x10000000, 0x20000000, 0x40000000


def docker(*args):
    return subprocess.check_output(("docker", *args), text=True).strip()


def download(url):
    with urlopen(url, timeout=15) as response:
        return response.read().decode()


def stock_profile(engine):
    revision = engine["GitCommit"]
    if not re.fullmatch(r"[a-f0-9]{7,40}", revision):
        raise ValueError(f"Unrecognized Docker Engine revision {revision!r}. Supply --base-profile.")
    source = f"{GITHUB}/moby/moby/{revision}"
    sources = [f"{source}/profiles/seccomp/default.json", f"{source}/vendor/github.com/moby/profiles/seccomp/default.json"]
    try:
        modules = download(f"{source}/go.mod")
    except HTTPError as error:
        if error.code != 404:
            raise
    else:
        module = re.search(r"^\s*github\.com/moby/profiles/seccomp\s+(v[\w.+-]+)", modules, flags=re.MULTILINE)
        if module:
            version = module[1]
            pseudo = re.search(r"\d{14}-([a-f0-9]{12})(?:\+incompatible)?$", version)
            ref = pseudo[1] if pseudo else f"refs/tags/seccomp/{version.removesuffix('+incompatible')}"
            sources.insert(0, f"{GITHUB}/moby/profiles/{ref}/seccomp/default.json")
    for url in sources:
        try:
            return json.loads(download(url))
        except HTTPError as error:
            if error.code != 404:
                raise
    raise ValueError(f"Could not find the default profile for Docker Engine {engine['Version']}. Supply --base-profile.")


def add_namespace_rules(profile):
    if profile.get("defaultAction") != "SCMP_ACT_ERRNO" or not isinstance(profile.get("syscalls"), list):
        raise ValueError("Expected a Docker seccomp profile with an errno default and a list of rules.")
    rules = profile["syscalls"]
    for flags in (USER, PID, USER | PID, USER | NETWORK, USER | PID | NETWORK):
        rule = {"index": 0, "value": NAMESPACE_FLAGS, "valueTwo": flags, "op": "SCMP_CMP_MASKED_EQ"}
        rules.append({"names": ["clone"], "action": "SCMP_ACT_ALLOW", "args": [rule]})
    for flags in (USER, PID, NETWORK):
        rule = {"index": 0, "value": flags, "op": "SCMP_CMP_EQ"}
        rules.append({"names": ["unshare"], "action": "SCMP_ACT_ALLOW", "args": [rule]})
    return profile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--base-profile", type=Path, default=os.environ.get("CLD_BASE_SECCOMP"),
                        help="Docker daemon's current base profile when using a custom policy")
    args = parser.parse_args()
    try:
        engine = json.loads(docker("version", "--format", "{{json .Server}}"))
        if engine["Os"] != "linux" or engine["Arch"] != "amd64":
            raise ValueError("CLD/OS container images require a Linux amd64 Docker Engine.")
        if args.base_profile:
            profile = json.loads(args.base_profile.read_text())
        else:
            options = json.loads(docker("info", "--format", "{{json .SecurityOptions}}"))
            if "name=seccomp,profile=builtin" not in options:
                raise ValueError("Docker is not using its built-in seccomp profile. Supply --base-profile.")
            profile = stock_profile(engine)
        content = json.dumps(add_namespace_rules(profile), indent=2) + "\n"
        fd, scratch = tempfile.mkstemp(dir=args.output.parent, prefix=".cld-seccomp-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as file:
                file.write(content)
            os.replace(scratch, args.output)
        finally:
            Path(scratch).unlink(missing_ok=True)
    except (OSError, KeyError, TypeError, ValueError, URLError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Could not prepare the CLD/OS Docker profile: {error}\n")


if __name__ == "__main__":
    main()
