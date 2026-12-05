"""Render the Judgefight ingress configuration for a TLS-only origin."""

import argparse
from pathlib import Path
import re


LISTENER = re.compile(r"^( +listen )8080( default_server)?;$", re.MULTILINE)
TLS_SETTINGS = """ssl_certificate /run/judgefight-origin-tls/cert.pem;
ssl_certificate_key /run/judgefight-origin-tls/key.pem;
ssl_protocols TLSv1.2 TLSv1.3;

"""


def render_origin_tls(source: str) -> str:
    listeners = re.findall(r"^\s*listen\b[^;]+;", source, flags=re.MULTILINE)
    expected = ["listen 8080 default_server;", "listen 8080;"]
    if sorted(directive.strip() for directive in listeners) != sorted(expected):
        raise ValueError("Expected only the two Judgefight port 8080 listeners")

    candidate, count = LISTENER.subn(r"\g<1>8444 ssl\2;", source)
    if count != len(expected):
        raise ValueError("Could not replace both Judgefight HTTP listeners")
    return TLS_SETTINGS + candidate


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Source and output must be separate files")
    args.output.write_text(render_origin_tls(args.source.read_text(encoding="utf-8")), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
