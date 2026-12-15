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


def membership_ingress(source: str) -> str:
    """Replace only the shared invite gate. Keep the operator locations intact."""
    start = source.index("    location = /enter {")
    end = source.index("    location ~* ", start)
    protected = source[end:]
    old = """        auth_request /_judge_invite_validate;
        auth_request_set $invite_location $upstream_http_location;
        error_page 401 =303 $invite_location;"""
    if protected.count(old) != 1 or "location ^~ /api/v2/moderation/" not in source[:start]:
        raise ValueError("Unexpected Judgefight ingress layout")
    new = """    location = /enter { return 303 /; }

    location = /membership-ready {
        internal;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Cookie "";
        proxy_set_header Authorization "";
        include /etc/nginx/judgefight-app.conf;
    }

    location ^~ /api/v2/ {
        # Authorization codes, state and account searches stay out of access logs.
        access_log off;
        error_log /dev/stderr crit;
        auth_request /membership-ready;
        include /etc/nginx/judgefight-app.conf;
        proxy_set_header Authorization "";
    }

"""
    return source[:start] + new + protected.replace(old, "        auth_request /membership-ready;")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--membership", action="store_true", help="Require the membership-enabled web service")
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Source and output must be separate files")
    config = args.source.read_text(encoding="utf-8")
    if args.membership:
        config = membership_ingress(config)
    args.output.write_text(render_origin_tls(config), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
